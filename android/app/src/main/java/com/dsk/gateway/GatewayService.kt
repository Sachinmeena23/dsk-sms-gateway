package com.dsk.gateway

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.IBinder
import android.telephony.SmsManager
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

class GatewayService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile private var messageInFlight = false

    override fun onCreate() {
        super.onCreate()
        AppContext.initialize(this)
        messageInFlight = getSharedPreferences(PREFS, 0).getString("in_flight_id", null) != null
        startForeground(NOTIFICATION_ID, notification("Gateway is active"))
        scope.launch { pollLoop() }
    }

    private suspend fun pollLoop() {
        while (true) {
            drainPendingReports()
            if (!getSharedPreferences(PREFS, 0).getBoolean("enabled", false)) {
                val pending = getSharedPreferences(PREFS, 0).all.keys.any { it.startsWith("pending_result_") }
                if (!messageInFlight && !pending) {
                    stopSelf()
                    return
                }
                delay(1_000)
                continue
            }
            if (messageInFlight) {
                delay(1_000)
                continue
            }
            try {
                val base = SecureStore.get("server_url") ?: error("Server URL is not configured")
                val deviceId = SecureStore.get("device_id") ?: error("Pair this device before enabling the gateway")
                val response = request("$base/device/next", "GET", deviceId, SecureStore.get("device_secret"))
                val payload = JSONObject(response)
                if (!payload.isNull("message")) {
                    val message = payload.getJSONObject("message")
                    messageInFlight = true
                    getSharedPreferences(PREFS, 0).edit().putString("in_flight_id", message.getString("id")).apply()
                    sendWithSim(message.getString("id"), message.getString("to"), message.getString("message"))
                } else {
                    delay(5_000)
                }
                updateStatus("Connected · waiting for requests")
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                Log.e(TAG, "Polling or SMS submission failed", error)
                updateStatus(error.message ?: "Gateway error")
                delay(10_000)
            }
        }
    }

    private fun sendWithSim(messageId: String, destination: String, body: String) {
        if (checkSelfPermission(android.Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) {
            report(messageId, "failed", "SEND_SMS_PERMISSION_DENIED", "Android SEND_SMS permission is not granted")
            return
        }
        try {
            val subscriptionId = getSharedPreferences(PREFS, 0).getInt("subscription_id", -1)
            val smsManager = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val base = getSystemService(SmsManager::class.java)
                if (subscriptionId >= 0) base.createForSubscriptionId(subscriptionId) else base
            } else {
                @Suppress("DEPRECATION")
                if (subscriptionId >= 0) SmsManager.getSmsManagerForSubscriptionId(subscriptionId) else SmsManager.getDefault()
            }
            val parts = smsManager.divideMessage(body)
            val sent = ArrayList<PendingIntent>(parts.size)
            val delivered = ArrayList<PendingIntent>(parts.size)
            parts.indices.forEach { index ->
                val sentIntent = Intent(this, SmsResultReceiver::class.java).apply {
                    action = ACTION_SENT
                    putExtra("message_id", messageId)
                    putExtra("part", index)
                    putExtra("parts", parts.size)
                }
                val deliveredIntent = Intent(this, SmsResultReceiver::class.java).apply {
                    action = ACTION_DELIVERED
                    putExtra("message_id", messageId)
                    putExtra("part", index)
                    putExtra("parts", parts.size)
                }
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                    (if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0)
                sent += PendingIntent.getBroadcast(this, requestCode(messageId, index, 1), sentIntent, flags)
                delivered += PendingIntent.getBroadcast(this, requestCode(messageId, index, 2), deliveredIntent, flags)
            }
            if (parts.size == 1) {
                smsManager.sendTextMessage(destination, null, parts[0], sent[0], delivered[0])
            } else {
                smsManager.sendMultipartTextMessage(destination, null, parts, sent, delivered)
            }
            updateStatus("Android accepted the request; waiting for the SMS send-result callback")
        } catch (error: SecurityException) {
            report(messageId, "failed", "SEND_SMS_BLOCKED", error.message ?: "Android blocked SEND_SMS")
            updateStatus("SMS blocked by Android: ${error.message}")
        } catch (error: Exception) {
            report(messageId, "failed", "SMS_SUBMISSION_ERROR", error.message ?: "SMS submission failed")
            updateStatus("SMS submission failed: ${error.message}")
        }
    }

    internal fun report(messageId: String, result: String, errorCode: String? = null, errorMessage: String? = null) {
        val body = JSONObject().put("message_id", messageId).put("result", result)
        if (errorCode != null) body.put("error_code", errorCode)
        if (errorMessage != null) body.put("error_message", errorMessage)
        val key = "pending_result_${messageId}_$result"
        getSharedPreferences(PREFS, 0).edit().putString(key, body.toString()).apply()
        scope.launch {
            sendPendingReport(key)
        }
    }

    private fun drainPendingReports() {
        val prefs = getSharedPreferences(PREFS, 0)
        prefs.all.keys.filter { it.startsWith("pending_result_") }
            .sortedBy { key ->
                when (JSONObject(prefs.getString(key, "{}") ?: "{}").optString("result")) {
                    "submitted" -> 0
                    "failed" -> 1
                    else -> 2
                }
            }.forEach(::sendPendingReport)
    }

    private fun sendPendingReport(key: String) {
        val prefs = getSharedPreferences(PREFS, 0)
        val raw = prefs.getString(key, null) ?: return
        try {
            val base = SecureStore.get("server_url") ?: error("Server URL is not configured")
            request("$base/device/result", "POST", SecureStore.get("device_id"), SecureStore.get("device_secret"), JSONObject(raw))
            prefs.edit().remove(key).apply()
            val result = JSONObject(raw).getString("result")
            val messageId = JSONObject(raw).getString("message_id")
            if (result == "submitted" || result == "failed") {
                if (prefs.getString("in_flight_id", null) == messageId) {
                    prefs.edit().remove("in_flight_id").apply()
                    messageInFlight = false
                }
            }
        } catch (error: Exception) {
            Log.e(TAG, "Could not report SMS result; message will not be resent automatically", error)
            updateStatus("Result report pending; the SMS will not be sent again")
        }
    }

    private fun request(
        endpoint: String,
        method: String,
        deviceId: String?,
        secret: String?,
        body: JSONObject? = null,
    ): String {
        val connection = URL(endpoint).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.connectTimeout = 10_000
            connection.readTimeout = 10_000
            connection.setRequestProperty("Accept", "application/json")
            if (deviceId != null && secret != null) connection.setRequestProperty("Authorization", "Bearer $secret")
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val response = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            if (status !in 200..299) throw IllegalStateException("Backend HTTP $status: $response")
            return response
        } finally {
            connection.disconnect()
        }
    }

    private fun requestCode(id: String, part: Int, type: Int) = 31 * (31 * id.hashCode() + part) + type

    private fun notification(text: String): Notification {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "DSK SMS Gateway", NotificationManager.IMPORTANCE_LOW)
            )
        }
        return if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(this, CHANNEL_ID).setContentTitle("DSK SMS GATEWAY")
                .setContentText(text).setSmallIcon(android.R.drawable.stat_notify_chat)
                .setOngoing(true).build()
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this).setContentTitle("DSK SMS GATEWAY")
                .setContentText(text).setSmallIcon(android.R.drawable.stat_notify_chat)
                .setOngoing(true).build()
        }
    }

    private fun updateStatus(status: String) {
        getSharedPreferences(PREFS, 0).edit().putString("status", status).apply()
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.notify(NOTIFICATION_ID, notification(status))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == "com.dsk.gateway.REPORT_RESULT") {
            val id = intent.getStringExtra("message_id")
            val result = intent.getStringExtra("result")
            if (id != null && result != null) {
                report(id, result, intent.getStringExtra("error_code"), intent.getStringExtra("error_message"))
            }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val PREFS = "dsk_gateway"
        const val ACTION_SENT = "com.dsk.gateway.SMS_SENT"
        const val ACTION_DELIVERED = "com.dsk.gateway.SMS_DELIVERED"
        private const val TAG = "DskGateway"
        private const val CHANNEL_ID = "gateway_status"
        private const val NOTIFICATION_ID = 1001
    }
}
