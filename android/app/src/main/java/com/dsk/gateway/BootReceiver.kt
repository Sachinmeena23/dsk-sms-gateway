package com.dsk.gateway

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        AppContext.initialize(context)
        val enabled = context.getSharedPreferences(GatewayService.PREFS, 0).getBoolean("enabled", false)
        val paired = SecureStore.get("device_id") != null && SecureStore.get("device_secret") != null
        if (!enabled || !paired) return
        try {
            val service = Intent(context, GatewayService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(service)
            else context.startService(service)
        } catch (error: Exception) {
            Log.e("DskGateway", "Android did not allow gateway recovery after reboot", error)
        }
    }
}
