package com.dsk.gateway

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.telephony.SmsManager
import android.util.Log
import org.json.JSONObject

class SmsResultReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == "com.dsk.gateway.TEST_SENT") {
            val succeeded = resultCode == Activity.RESULT_OK
            val message = if (succeeded) "Android confirmed SMS submission to the carrier" else "Android SMS submission failed (result $resultCode)"
            context.getSharedPreferences(GatewayService.PREFS, 0).edit().putString("status", message).apply()
            android.widget.Toast.makeText(context, message, android.widget.Toast.LENGTH_LONG).show()
            return
        }
        val messageId = intent.getStringExtra("message_id") ?: return
        val part = intent.getIntExtra("part", -1)
        val parts = intent.getIntExtra("parts", 1)
        val prefs = context.getSharedPreferences(GatewayService.PREFS, 0)
        when (intent.action) {
            GatewayService.ACTION_SENT -> {
                if (resultCode != Activity.RESULT_OK) {
                    val code = when (resultCode) {
                        SmsManager.RESULT_ERROR_NO_SERVICE -> "NO_SERVICE"
                        SmsManager.RESULT_ERROR_RADIO_OFF -> "RADIO_OFF"
                        SmsManager.RESULT_ERROR_NULL_PDU -> "NULL_PDU"
                        SmsManager.RESULT_ERROR_GENERIC_FAILURE -> "GENERIC_FAILURE"
                        else -> "SMS_ERROR_$resultCode"
                    }
                    val detail = if (code == "GENERIC_FAILURE") "Operator rejected the SMS or sending failed (Android result $resultCode)" else code
                    Log.w("DskGateway", "SMS part failed: $code")
                    report(context, messageId, "failed", code, detail)
                    return
                }
                val key = "sent_$messageId"
                val succeeded = prefs.getInt(key, 0) + 1
                prefs.edit().putInt(key, succeeded).apply()
                if (succeeded == parts) {
                    prefs.edit().remove(key).apply()
                    report(context, messageId, "submitted")
                    prefs.edit().putInt("delivery_total_$messageId", parts).apply()
                }
            }
            GatewayService.ACTION_DELIVERED -> {
                if (resultCode != Activity.RESULT_OK) {
                    Log.i("DskGateway", "No successful delivery report for part $part")
                    return
                }
                val key = "delivered_$messageId"
                val confirmed = prefs.getInt(key, 0) + 1
                prefs.edit().putInt(key, confirmed).apply()
                if (confirmed == prefs.getInt("delivery_total_$messageId", parts)) {
                    prefs.edit().remove(key).remove("delivery_total_$messageId").apply()
                    report(context, messageId, "delivered")
                }
            }
        }
    }

    private fun report(context: Context, messageId: String, result: String, code: String? = null, detail: String? = null) {
        val intent = Intent(context, GatewayService::class.java).setAction("com.dsk.gateway.REPORT_RESULT")
            .putExtra("message_id", messageId).putExtra("result", result)
            .putExtra("error_code", code).putExtra("error_message", detail)
        context.startService(intent)
    }
}
