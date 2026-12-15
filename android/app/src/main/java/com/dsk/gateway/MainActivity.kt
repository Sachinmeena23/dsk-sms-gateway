package com.dsk.gateway

import android.Manifest
import android.app.Activity
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.telephony.SmsManager
import android.telephony.SubscriptionInfo
import android.telephony.SubscriptionManager
import android.telephony.TelephonyManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.horizontalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

private val Navy = Color(0xFF07101F)
private val Panel = Color(0xFF111E32)
private val Blue = Color(0xFF4F8CFF)
private val TextMuted = Color(0xFF9BAAC1)
private val Pages = listOf("Dashboard", "SIM Selection", "Permissions", "Gateway", "Send Test SMS", "History", "Device Connection", "Settings")

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        AppContext.initialize(this)
        setContent { DskApp() }
    }
}

@Composable
private fun DskApp() {
    val context = LocalContext.current
    val prefs = remember { context.getSharedPreferences(GatewayService.PREFS, 0) }
    val scope = rememberCoroutineScope()
    var page by remember { mutableStateOf("Splash") }
    var gatewayOn by remember { mutableStateOf(prefs.getBoolean("enabled", false)) }
    var showEnableConfirm by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf(prefs.getString("status", "Gateway is off") ?: "Gateway is off") }
    var summary by remember { mutableStateOf(JSONObject()) }
    var apiBase by remember { mutableStateOf(SecureStore.get("server_url") ?: "") }
    var pairingCode by remember { mutableStateOf("") }
    var deviceName by remember { mutableStateOf(Build.MODEL ?: "Android Gateway") }
    var testTo by remember { mutableStateOf("") }
    var testBody by remember { mutableStateOf("DSK SMS GATEWAY test message") }
    var selectedSim by remember { mutableStateOf(prefs.getInt("subscription_id", -1)) }
    var sims by remember { mutableStateOf<List<SubscriptionInfo>>(emptyList()) }
    val history = remember { mutableStateListOf<JSONObject>() }
    var enableAfterPermission by remember { mutableStateOf(false) }
    val requiredPermissions = remember {
        buildList {
            add(Manifest.permission.SEND_SMS)
            add(Manifest.permission.READ_PHONE_STATE)
            if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
        }.toTypedArray()
    }
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        val granted = result.values.all { it }
        if (granted && enableAfterPermission) {
            enableAfterPermission = false
            prefs.edit().putBoolean("enabled", true).apply()
            gatewayOn = true
            val intent = Intent(context, GatewayService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent) else context.startService(intent)
            status = "Gateway started"
        } else if (!granted) {
            status = "Required permission denied. Android will not send SMS until permission is granted."
            enableAfterPermission = false
        }
    }

    suspend fun refresh() {
        if (SecureStore.get("device_id") == null) return
        busy = true
        try {
            val response = withContext(Dispatchers.IO) {
                apiRequest("${SecureStore.get("server_url")}/device/summary", "GET", SecureStore.get("device_secret"))
            }
            summary = JSONObject(response)
            history.clear()
            val rows = summary.optJSONArray("messages")
            if (rows != null) for (index in 0 until rows.length()) history.add(rows.getJSONObject(index))
        } catch (error: Exception) {
            status = "Could not refresh: ${error.message}"
        } finally {
            busy = false
        }
    }

    LaunchedEffect(page) {
        if (page == "Splash") {
            kotlinx.coroutines.delay(850)
            page = "Dashboard"
            return@LaunchedEffect
        }
        if (page == "SIM Selection" && context.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED) {
            sims = runCatching {
                context.getSystemService(SubscriptionManager::class.java).activeSubscriptionInfoList.orEmpty()
            }.getOrDefault(emptyList())
        }
        if (page == "Dashboard" || page == "History" || page == "Send Test SMS") refresh()
    }

    MaterialTheme(colorScheme = darkColorScheme(
        primary = Blue, background = Navy, surface = Panel, onBackground = Color.White, onSurface = Color.White
    )) {
        Scaffold(containerColor = Navy) { padding ->
            Column(
                modifier = Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                if (page == "Splash") {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 100.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text("DSK", color = Blue, style = MaterialTheme.typography.displayMedium, fontWeight = FontWeight.Bold)
                        Text("SMS GATEWAY", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                        Text("PRIVATE · SIM-POWERED · OWNER CONTROLLED", color = TextMuted, style = MaterialTheme.typography.labelSmall)
                    }
                } else {
                Column {
                    Text("DSK SMS GATEWAY", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                    Text("Private SIM-powered messaging · owner controlled", color = TextMuted, style = MaterialTheme.typography.bodySmall)
                }
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Pages.forEach { label ->
                        if (page == label) Button(onClick = { page = label }) { Text(label) }
                        else OutlinedButton(onClick = { page = label }) { Text(label) }
                    }
                }
                when (page) {
                    "Dashboard" -> Dashboard(context, summary, gatewayOn, status, busy, selectedSim) { scope.launch { refresh() } }
                    "SIM Selection" -> SimPage(sims, selectedSim, onSelect = { sim ->
                        selectedSim = sim
                        prefs.edit().putInt("subscription_id", sim).apply()
                    }, onPermissions = { permissions.launch(requiredPermissions) })
                    "Permissions" -> PermissionPage(context, requiredPermissions) { permissions.launch(requiredPermissions) }
                    "Gateway" -> {
                        Card(colors = CardDefaults.cardColors(containerColor = Panel)) {
                            Row(Modifier.fillMaxWidth().padding(18.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                                Column(Modifier.weight(1f)) {
                                    Text("Automatic gateway", fontWeight = FontWeight.SemiBold)
                                    Text(if (gatewayOn) status else "Off · no background polling or automatic sending", color = TextMuted)
                                }
                                Switch(checked = gatewayOn, onCheckedChange = { enabled ->
                                    if (enabled) showEnableConfirm = true
                                    else {
                                        prefs.edit().putBoolean("enabled", false).apply()
                                        gatewayOn = false
                                        status = "Gateway is off"
                                    }
                                })
                            }
                        }
                        Text("Enabling starts a visible foreground service that can send queued SMS over the selected SIM. Android, battery policy, carrier rules, and network availability may stop it.", color = TextMuted)
                    }
                    "Send Test SMS" -> TestSmsPage(testTo, { testTo = it }, testBody, { testBody = it }) {
                        val id = "test-${System.currentTimeMillis()}"
                        try {
                            if (context.checkSelfPermission(Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) {
                                status = "SEND_SMS permission is required"
                                permissions.launch(requiredPermissions)
                            } else if ((summary.optJSONArray("allowlist")?.let { allowlist ->
                                    (0 until allowlist.length()).any { allowlist.optString(it) == testTo }
                                } != true)) {
                                status = "Test destination must first be added to the owner's destination allowlist"
                            } else if (!testTo.matches(Regex("^\\+[1-9][0-9]{7,14}$")) || testBody.isBlank()) {
                                status = "Enter an E.164 destination and a non-empty message"
                            } else {
                                val today = java.time.LocalDate.now().toString()
                                val storedDay = prefs.getString("test_day", null)
                                if (storedDay != today) prefs.edit().putString("test_day", today).putInt("test_count", 0).apply()
                                val testCount = prefs.getInt("test_count", 0)
                                val lastTest = prefs.getLong("test_last_at", 0L)
                                if (testCount >= 3) {
                                    status = "Daily manual test limit reached (3 per device day)"
                                    return@TestSmsPage
                                }
                                if (System.currentTimeMillis() - lastTest < 60_000) {
                                    status = "Wait one minute between manual test SMS attempts"
                                    return@TestSmsPage
                                }
                                prefs.edit().putInt("test_count", testCount + 1).putLong("test_last_at", System.currentTimeMillis()).apply()
                                val manager = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                                    val defaultManager = context.getSystemService(SmsManager::class.java)
                                    if (selectedSim >= 0) defaultManager.createForSubscriptionId(selectedSim) else defaultManager
                                } else {
                                    @Suppress("DEPRECATION")
                                    if (selectedSim >= 0) SmsManager.getSmsManagerForSubscriptionId(selectedSim) else SmsManager.getDefault()
                                }
                                val testIntent = Intent(context, SmsResultReceiver::class.java).setAction("com.dsk.gateway.TEST_SENT")
                                    .putExtra("message_id", id)
                                val pi = PendingIntent.getBroadcast(
                                    context, id.hashCode(), testIntent,
                                    PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0
                                )
                                val parts = manager.divideMessage(testBody)
                                if (parts.size == 1) manager.sendTextMessage(testTo, null, testBody, pi, null)
                                else {
                                    val intents = ArrayList<PendingIntent>()
                                    parts.indices.forEach { index ->
                                        val partIntent = Intent(context, SmsResultReceiver::class.java)
                                            .setAction("com.dsk.gateway.TEST_SENT").putExtra("message_id", id)
                                        intents += PendingIntent.getBroadcast(context, id.hashCode() + index, partIntent,
                                            PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0)
                                    }
                                    manager.sendMultipartTextMessage(testTo, null, parts, intents, null)
                                }
                                status = "Android accepted the test request; waiting for its send result"
                            }
                        } catch (error: SecurityException) {
                            status = "Android blocked SEND_SMS: ${error.message}"
                        } catch (error: Exception) {
                            status = "SMS submission failed: ${error.message}"
                        }
                    }
                    "History" -> {
                        SectionTitle("Message history")
                        OutlinedButton(onClick = { scope.launch { refresh() } }, enabled = !busy) { Text(if (busy) "Refreshing…" else "Refresh") }
                        history.forEach { MessageRow(it) }
                        if (history.isEmpty()) Text("No messages recorded for this device.", color = TextMuted)
                    }
                    "Device Connection" -> PairingPage(apiBase, { apiBase = it }, pairingCode, { pairingCode = it }, deviceName, { deviceName = it }, busy) {
                        scope.launch {
                            busy = true
                            try {
                                val base = apiBase.trim().trimEnd('/')
                                require(base.startsWith("https://")) { "Use an HTTPS backend URL" }
                                SecureStore.put("server_url", base)
                                val response = withContext(Dispatchers.IO) {
                                    apiRequest("$base/device/pair", "POST", body = JSONObject()
                                        .put("pairing_code", pairingCode.trim()).put("device_name", deviceName.trim()))
                                }
                                val paired = JSONObject(response)
                                SecureStore.put("device_id", paired.getString("device_id"))
                                SecureStore.put("device_secret", paired.getString("device_secret"))
                                pairingCode = ""
                                status = "Paired. The device credential is stored with Android Keystore encryption."
                                Toast.makeText(context, "Device paired", Toast.LENGTH_SHORT).show()
                            } catch (error: Exception) {
                                status = "Pairing failed: ${error.message}"
                            } finally { busy = false }
                        }
                    }
                    "Settings" -> SettingsPage(apiBase, { apiBase = it }, selectedSim) {
                        val base = apiBase.trim().trimEnd('/')
                        if (!base.startsWith("https://")) {
                            status = "Use an HTTPS backend URL"
                        } else {
                            SecureStore.put("server_url", base)
                            status = "Settings saved"
                        }
                    }
                }
                Text(status, color = TextMuted, modifier = Modifier.animateContentSize())
                Spacer(Modifier.height(10.dp))
                }
            }
        }
        if (showEnableConfirm) {
            AlertDialog(
                onDismissRequest = { showEnableConfirm = false },
                title = { Text("Enable automatic sending?") },
                text = { Text("The gateway will poll your private backend and send authorized queued messages using your SIM. A visible notification stays active. Continue only if you control this device and destinations.") },
                confirmButton = {
                    TextButton(onClick = {
                        showEnableConfirm = false
                        val base = SecureStore.get("server_url")
                        if (SecureStore.get("device_id") == null || SecureStore.get("device_secret") == null) {
                            status = "Pair this device before enabling automatic sending"
                        } else if (base?.startsWith("https://") != true) {
                            status = "Configure an HTTPS backend URL before enabling"
                        } else {
                            enableAfterPermission = true
                            permissions.launch(requiredPermissions)
                        }
                    }) { Text("Enable") }
                },
                dismissButton = { TextButton(onClick = { showEnableConfirm = false }) { Text("Cancel") } }
            )
        }
    }
}

@Composable
private fun Dashboard(context: android.content.Context, summary: JSONObject, gatewayOn: Boolean, status: String, busy: Boolean, selectedSim: Int, refresh: () -> Unit) {
    val totals = summary.optJSONObject("totals") ?: JSONObject()
    val device = summary.optJSONObject("device") ?: JSONObject()
    val totalCount = listOf("queued", "processing", "submitted", "delivered", "failed").sumOf { totals.optInt(it) }
    val successfulCount = totals.optInt("submitted") + totals.optInt("delivered")
    val operator = runCatching {
        context.getSystemService(SubscriptionManager::class.java).activeSubscriptionInfoList
            ?.firstOrNull { it.subscriptionId == selectedSim }?.carrierName?.toString()
            ?: context.getSystemService(TelephonyManager::class.java).networkOperatorName
    }.getOrNull()?.takeIf(String::isNotBlank) ?: "Unavailable"
    SectionTitle("Overview")
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        MetricCard("Gateway", if (gatewayOn) "ON" else "OFF", Modifier.weight(1f))
        MetricCard("Today's SMS", summary.optInt("today").toString(), Modifier.weight(1f))
    }
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        MetricCard("Total SMS", totalCount.toString(), Modifier.weight(1f))
        MetricCard("Successful", successfulCount.toString(), Modifier.weight(1f))
    }
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        MetricCard("Failed", totals.optInt("failed").toString(), Modifier.weight(1f))
        MetricCard("Pending", (totals.optInt("queued") + totals.optInt("processing")).toString(), Modifier.weight(1f))
    }
    Card(colors = CardDefaults.cardColors(containerColor = Panel)) {
        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("Connection", fontWeight = FontWeight.SemiBold)
            Text("Device: ${device.optString("name", "Not paired")}", color = TextMuted)
            Text("SIM operator: $operator", color = TextMuted)
            Text("SIM subscription: ${if (selectedSim >= 0) selectedSim else "Android default"}", color = TextMuted)
            Text("Last connection: ${device.optString("last_seen_at", "—")}", color = TextMuted)
            Text("Status: $status", color = TextMuted)
        }
    }
    OutlinedButton(onClick = refresh, enabled = !busy) { Text(if (busy) "Refreshing…" else "Refresh data") }
}

@Composable
private fun MetricCard(label: String, value: String, modifier: Modifier = Modifier) {
    Card(modifier = modifier, colors = CardDefaults.cardColors(containerColor = Panel)) {
        Column(Modifier.fillMaxWidth().padding(16.dp)) {
            Text(label, color = TextMuted)
            Text(value, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, color = Blue)
        }
    }
}

@Composable
private fun SectionTitle(value: String) {
    Text(value, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
}

@Composable
private fun SimPage(sims: List<SubscriptionInfo>, selected: Int, onSelect: (Int) -> Unit, onPermissions: () -> Unit) {
    SectionTitle("Choose the SIM used for SMS")
    if (sims.isEmpty()) {
        Text("No active SIM details are available. Grant phone-state permission or use the Android default SIM.", color = TextMuted)
        OutlinedButton(onClick = onPermissions) { Text("Grant permissions") }
    } else {
        sims.forEach { sim ->
            val operator = sim.carrierName?.toString()?.takeIf(String::isNotBlank) ?: "SIM ${sim.simSlotIndex + 1}"
            val title = "$operator · slot ${sim.simSlotIndex + 1}"
            if (selected == sim.subscriptionId) Button(onClick = { onSelect(sim.subscriptionId) }, modifier = Modifier.fillMaxWidth()) { Text("$title · selected") }
            else OutlinedButton(onClick = { onSelect(sim.subscriptionId) }, modifier = Modifier.fillMaxWidth()) { Text(title) }
        }
    }
}

@Composable
private fun PermissionPage(context: android.content.Context, permissions: Array<String>, request: () -> Unit) {
    SectionTitle("Android permission status")
    permissions.forEach { permission ->
        val granted = context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
        Text("${if (granted) "Granted" else "Not granted"} · ${permission.substringAfterLast('.')}", color = if (granted) Blue else TextMuted)
    }
    Text("SEND_SMS is used only when you enable the gateway or send a manual test. Android or the installer may restrict this permission; the app does not bypass those restrictions.", color = TextMuted)
    Button(onClick = request) { Text("Request permissions") }
}

@Composable
private fun TestSmsPage(to: String, onTo: (String) -> Unit, body: String, onBody: (String) -> Unit, send: () -> Unit) {
    SectionTitle("Send test SMS")
    Text("This sends a real SMS using the selected SIM. You are responsible for the destination and carrier charges.", color = TextMuted)
    OutlinedTextField(to, onTo, label = { Text("Destination (+E.164)") }, modifier = Modifier.fillMaxWidth())
    OutlinedTextField(body, onBody, label = { Text("Message") }, modifier = Modifier.fillMaxWidth(), minLines = 2)
    Button(onClick = send) { Text("Send test SMS") }
}

@Composable
private fun PairingPage(
    base: String, onBase: (String) -> Unit,
    code: String, onCode: (String) -> Unit,
    name: String, onName: (String) -> Unit,
    busy: Boolean, pair: () -> Unit,
) {
    SectionTitle("Connect this device")
    Text("Create a one-use pairing code from the owner dashboard, then enter it here. The device secret is shown once and encrypted with Android Keystore.", color = TextMuted)
    OutlinedTextField(base, onBase, label = { Text("Backend URL") }, modifier = Modifier.fillMaxWidth())
    OutlinedTextField(name, onName, label = { Text("Device name") }, modifier = Modifier.fillMaxWidth())
    OutlinedTextField(code, onCode, label = { Text("One-use pairing code") }, modifier = Modifier.fillMaxWidth())
    Button(onClick = pair, enabled = !busy && code.isNotBlank()) { Text(if (busy) "Connecting…" else "Pair device") }
}

@Composable
private fun SettingsPage(base: String, onBase: (String) -> Unit, selectedSim: Int, save: () -> Unit) {
    SectionTitle("Settings")
    OutlinedTextField(base, onBase, label = { Text("Backend URL") }, modifier = Modifier.fillMaxWidth())
    Text("Selected subscription ID: ${if (selectedSim >= 0) selectedSim else "Android default"}", color = TextMuted)
    Text("Device credentials are encrypted with an AES key stored in Android Keystore. Automatic sending remains off until explicitly enabled.", color = TextMuted)
    Button(onClick = save) { Text("Save settings") }
}

@Composable
private fun MessageRow(row: JSONObject) {
    Card(colors = CardDefaults.cardColors(containerColor = Panel)) {
        Column(Modifier.fillMaxWidth().padding(14.dp)) {
            Text("${row.optString("to")}  ·  ${row.optString("status").uppercase()}", fontWeight = FontWeight.SemiBold)
            Text(row.optString("created_at"), color = TextMuted, style = MaterialTheme.typography.bodySmall)
            if (!row.isNull("error_message")) Text(row.optString("error_message"), color = Color(0xFFFF8F8F))
        }
    }
}

private fun apiRequest(url: String, method: String, secret: String? = null, body: JSONObject? = null): String {
    val connection = URL(url).openConnection() as HttpURLConnection
    try {
        connection.requestMethod = method
        connection.connectTimeout = 12_000
        connection.readTimeout = 12_000
        connection.setRequestProperty("Accept", "application/json")
        if (secret != null) connection.setRequestProperty("Authorization", "Bearer $secret")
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
    } finally { connection.disconnect() }
}
