package com.deliverpin.app

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * Centralized Android notification helper for DeliverPin.
 * Manages notification channels, VISIBILITY_PRIVATE lock-screen redaction,
 * preference-aware sound/vibration settings, deduplication, and FCM token storage.
 */
object DeliverPinNotificationHelper {

    const val EXTRA_NOTIFICATION_PAYLOAD = "dp_notif_json"
    private const val PREFS_NAME = "deliverpin_notifications"
    private const val KEY_FCM_TOKEN = "fcm_token"
    private const val KEY_PREFS_JSON = "notif_prefs_json"
    private const val KEY_SEEN_KEYS = "seen_dedupe_keys"
    private const val MAX_SEEN_KEYS = 120

    const val CHANNEL_ORDERS = "dp_orders"
    const val CHANNEL_DELIVERY_ASSIGNMENTS = "dp_delivery_assignments"
    const val CHANNEL_DELIVERY_PROGRESS = "dp_delivery_progress"
    const val CHANNEL_ARRIVAL_ALERTS = "dp_arrival_alerts"
    const val CHANNEL_PAYMENTS = "dp_payments"
    const val CHANNEL_RECONCILIATION = "dp_reconciliation"
    const val CHANNEL_BUSINESS_ACTIVITY = "dp_business_activity"
    const val CHANNEL_LOW_STOCK = "dp_low_stock"

    private val phoneRegex = Regex("(\\+?254|0)\\s*[17]\\d{2}[\\s-]?\\d{3}[\\s-]?\\d{3}|\\+\\d{8,15}")
    private val currencyRegex = Regex("\\b(?:KES|KSH|Ksh)\\.?\\s*[\\d,]+(?:\\.\\d{1,2})?")
    private val coordsRegex = Regex("-?\\d{1,2}\\.\\d{3,}\\s*,\\s*-?\\d{1,3}\\.\\d{3,}")

    private data class ChannelSpec(
        val id: String,
        val name: String,
        val description: String,
        val importance: Int,
    )

    private val allChannels = listOf(
        ChannelSpec(
            CHANNEL_ORDERS,
            "New Orders",
            "Alerts when new orders are created or assigned.",
            NotificationManager.IMPORTANCE_HIGH,
        ),
        ChannelSpec(
            CHANNEL_DELIVERY_ASSIGNMENTS,
            "Delivery Assignments",
            "Dispatch requests, assignments, and reassignments.",
            NotificationManager.IMPORTANCE_HIGH,
        ),
        ChannelSpec(
            CHANNEL_DELIVERY_PROGRESS,
            "Delivery Progress",
            "Updates when riders accept, start, or finish deliveries.",
            NotificationManager.IMPORTANCE_DEFAULT,
        ),
        ChannelSpec(
            CHANNEL_ARRIVAL_ALERTS,
            "Arrival Alerts",
            "Local alerts when approaching a delivery destination.",
            NotificationManager.IMPORTANCE_HIGH,
        ),
        ChannelSpec(
            CHANNEL_PAYMENTS,
            "Payment Updates",
            "Updates when payments or refunds are recorded.",
            NotificationManager.IMPORTANCE_DEFAULT,
        ),
        ChannelSpec(
            CHANNEL_RECONCILIATION,
            "Reconciliation Updates",
            "Alerts when deliveries convert to sales or need attention.",
            NotificationManager.IMPORTANCE_HIGH,
        ),
        ChannelSpec(
            CHANNEL_BUSINESS_ACTIVITY,
            "Business Activity",
            "Invitations, cancellations, expired dispatches, and general updates.",
            NotificationManager.IMPORTANCE_DEFAULT,
        ),
        ChannelSpec(
            CHANNEL_LOW_STOCK,
            "Low Stock Alerts",
            "Alerts when tracked items reach their reorder threshold.",
            NotificationManager.IMPORTANCE_DEFAULT,
        ),
    )

    fun createChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: return
        allChannels.forEach { spec ->
            val channel = NotificationChannel(spec.id, spec.name, spec.importance).apply {
                description = spec.description
                lockscreenVisibility = NotificationCompat.VISIBILITY_PRIVATE
                enableVibration(true)
            }
            manager.createNotificationChannel(channel)
        }
    }

    fun getPermissionState(context: Context): String {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            when {
                granted && NotificationManagerCompat.from(context).areNotificationsEnabled() -> "granted"
                !NotificationManagerCompat.from(context).areNotificationsEnabled() -> "denied"
                else -> "prompt"
            }
        } else {
            if (NotificationManagerCompat.from(context).areNotificationsEnabled()) "granted" else "denied"
        }
    }

    fun openAppNotificationSettings(context: Context): Boolean {
        return try {
            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                }
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", context.packageName, null)
                }
            }.apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    fun saveFcmToken(context: Context, token: String?) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (token.isNullOrBlank()) {
            prefs.edit().remove(KEY_FCM_TOKEN).apply()
        } else {
            prefs.edit().putString(KEY_FCM_TOKEN, token.trim()).apply()
        }
    }

    fun getSavedFcmToken(context: Context): String {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_FCM_TOKEN, "") ?: ""
    }

    fun savePreferencesJson(context: Context, json: String) {
        try {
            // Validate JSON before saving
            JSONObject(json)
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_PREFS_JSON, json)
                .apply()
        } catch (_: Exception) {
            // Ignore malformed preferences JSON
        }
    }

    private fun readPreferences(context: Context): JSONObject {
        return try {
            val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getString(KEY_PREFS_JSON, null)
            if (raw.isNullOrBlank()) JSONObject() else JSONObject(raw)
        } catch (_: Exception) {
            JSONObject()
        }
    }

    private fun isDuplicate(context: Context, dedupeKey: String): Boolean {
        if (dedupeKey.isBlank()) return false
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return try {
            val arr = JSONArray(prefs.getString(KEY_SEEN_KEYS, "[]") ?: "[]")
            for (i in 0 until arr.length()) {
                if (arr.optString(i) == dedupeKey) return true
            }
            false
        } catch (_: Exception) {
            false
        }
    }

    private fun markSeen(context: Context, dedupeKey: String) {
        if (dedupeKey.isBlank()) return
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        try {
            val arr = JSONArray(prefs.getString(KEY_SEEN_KEYS, "[]") ?: "[]")
            val next = JSONArray()
            val start = maxOf(0, arr.length() - (MAX_SEEN_KEYS - 1))
            for (i in start until arr.length()) {
                val value = arr.optString(i)
                if (value.isNotBlank() && value != dedupeKey) next.put(value)
            }
            next.put(dedupeKey)
            prefs.edit().putString(KEY_SEEN_KEYS, next.toString()).apply()
        } catch (_: Exception) {
            // Ignore storage issues
        }
    }

    fun sanitizeLockScreenText(raw: String): String {
        if (raw.isBlank()) return "Open DeliverPin to view details."
        var out = raw.replace(phoneRegex, "[phone hidden]")
        out = out.replace(currencyRegex, "an amount")
        out = out.replace(coordsRegex, "[location hidden]")
        return out.trim().take(140)
    }

    fun resolveValidChannelId(raw: String?): String {
        val valid = allChannels.map { it.id }.toSet()
        return if (raw != null && raw in valid) raw else CHANNEL_BUSINESS_ACTIVITY
    }

    fun showNotification(
        context: Context,
        channelId: String,
        title: String,
        body: String,
        publicTitle: String = "DeliverPin Update",
        publicBody: String = "Open DeliverPin to view details.",
        dedupeKey: String = "",
        payloadJson: String = "",
        soundEnabledOverride: Boolean? = null,
        vibrationEnabledOverride: Boolean? = null,
    ): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) return false
        }
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
        if (dedupeKey.isNotBlank() && isDuplicate(context, dedupeKey)) return false

        createChannels(context)
        val prefs = readPreferences(context)
        val soundOn = soundEnabledOverride ?: prefs.optBoolean("soundEnabled", true)
        val vibrateOn = vibrationEnabledOverride ?: prefs.optBoolean("vibrationEnabled", true)
        val safeChannel = resolveValidChannelId(channelId)

        val tapIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            if (payloadJson.isNotBlank()) {
                putExtra(EXTRA_NOTIFICATION_PAYLOAD, payloadJson)
            }
        }
        val notifId = if (dedupeKey.isNotBlank()) dedupeKey.hashCode() else (System.currentTimeMillis() and 0x7fffffff).toInt()
        val pendingIntent = PendingIntent.getActivity(
            context,
            notifId,
            tapIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        // VISIBILITY_PRIVATE ensures lock screen shows only the redacted public notification
        val publicNotification = NotificationCompat.Builder(context, safeChannel)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(publicTitle.take(60))
            .setContentText(publicBody.take(120))
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setAutoCancel(true)
            .build()

        val builder = NotificationCompat.Builder(context, safeChannel)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(sanitizeLockScreenText(title).take(70))
            .setContentText(sanitizeLockScreenText(body))
            .setStyle(NotificationCompat.BigTextStyle().bigText(sanitizeLockScreenText(body)))
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicNotification)
            .setContentIntent(pendingIntent)
            .setAutoCancel(true)
            .setPriority(
                if (safeChannel == CHANNEL_ARRIVAL_ALERTS ||
                    safeChannel == CHANNEL_DELIVERY_ASSIGNMENTS ||
                    safeChannel == CHANNEL_ORDERS ||
                    safeChannel == CHANNEL_RECONCILIATION
                ) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT
            )

        if (!soundOn && !vibrateOn) {
            builder.setSilent(true)
        } else {
            var defaults = 0
            if (soundOn) defaults = defaults or NotificationCompat.DEFAULT_SOUND
            if (vibrateOn) defaults = defaults or NotificationCompat.DEFAULT_VIBRATE
            builder.setDefaults(defaults)
        }

        return try {
            NotificationManagerCompat.from(context).notify(notifId, builder.build())
            if (dedupeKey.isNotBlank()) markSeen(context, dedupeKey)
            true
        } catch (_: SecurityException) {
            false
        } catch (_: Exception) {
            false
        }
    }
}
