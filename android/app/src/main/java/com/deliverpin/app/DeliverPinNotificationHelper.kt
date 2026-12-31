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
import com.google.firebase.FirebaseApp
import org.json.JSONArray
import org.json.JSONObject

/**
 * Centralized Android notification helper for DeliverPin.
 * Manages notification channels, VISIBILITY_PRIVATE lock-screen redaction,
 * preference-aware sound/vibration settings, deduplication, safe diagnostics,
 * and FCM token storage without ever exposing raw tokens in UI or logs.
 */
object DeliverPinNotificationHelper {

    const val EXTRA_NOTIFICATION_PAYLOAD = "dp_notif_json"
    private const val PREFS_NAME = "deliverpin_notifications"
    private const val KEY_FCM_TOKEN = "fcm_token"
    private const val KEY_FCM_TOKEN_SAVED_AT = "fcm_token_saved_at"
    private const val KEY_FCM_TOKEN_ERROR = "fcm_token_error"
    private const val KEY_PERMISSION_REQUESTED = "notif_permission_requested"
    private const val KEY_LAST_RECEIVED_AT = "notif_last_received_at"
    private const val KEY_LAST_DISPLAYED_AT = "notif_last_displayed_at"
    private const val KEY_LAST_DISPLAY_FAILURE = "notif_last_display_failure"
    private const val KEY_LAST_OPENED_AT = "notif_last_opened_at"
    private const val KEY_LAST_EVENT_TYPE = "notif_last_event_type"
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
            "New Deliveries",
            "Alerts when new deliveries or orders are created or assigned.",
            NotificationManager.IMPORTANCE_HIGH,
        ),
        ChannelSpec(
            CHANNEL_DELIVERY_ASSIGNMENTS,
            "Delivery Assignments",
            "Dispatch requests, assignments, cancellations, and reassignments.",
            NotificationManager.IMPORTANCE_HIGH,
        ),
        ChannelSpec(
            CHANNEL_DELIVERY_PROGRESS,
            "Delivery Progress",
            "Updates when riders accept, start, or complete deliveries.",
            NotificationManager.IMPORTANCE_DEFAULT,
        ),
        ChannelSpec(
            CHANNEL_ARRIVAL_ALERTS,
            "Arrival Alerts",
            "Alerts when approaching a delivery destination.",
            NotificationManager.IMPORTANCE_HIGH,
        ),
        ChannelSpec(
            CHANNEL_PAYMENTS,
            "Payment Updates",
            "Updates when payments are recorded, verified, rejected, or refunded.",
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

    fun isFirebaseConfigured(context: Context): Boolean {
        return try {
            FirebaseApp.getApps(context).isNotEmpty()
        } catch (_: Exception) {
            false
        }
    }

    fun createChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: return
        allChannels.forEach { spec ->
            val channel = NotificationChannel(spec.id, spec.name, spec.importance).apply {
                description = spec.description
                lockscreenVisibility = NotificationCompat.VISIBILITY_PRIVATE
                enableVibration(true)
                setShowBadge(true)
            }
            manager.createNotificationChannel(channel)
        }
    }

    fun markPermissionRequested(context: Context) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_PERMISSION_REQUESTED, true)
            .apply()
    }

    fun getPermissionState(context: Context): String {
        val managerEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            val requestedBefore = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean(KEY_PERMISSION_REQUESTED, false)
            when {
                granted && managerEnabled -> "granted"
                granted && !managerEnabled -> "denied"
                !granted && requestedBefore -> "denied"
                else -> "prompt"
            }
        } else {
            if (managerEnabled) "granted" else "denied"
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
        val trimmed = token?.trim().orEmpty()
        if (trimmed.length < 10) {
            prefs.edit()
                .remove(KEY_FCM_TOKEN)
                .apply()
        } else {
            prefs.edit()
                .putString(KEY_FCM_TOKEN, trimmed)
                .putLong(KEY_FCM_TOKEN_SAVED_AT, System.currentTimeMillis())
                .remove(KEY_FCM_TOKEN_ERROR)
                .apply()
        }
    }

    fun clearFcmTokenOnLogout(context: Context) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .remove(KEY_FCM_TOKEN)
            .remove(KEY_FCM_TOKEN_SAVED_AT)
            .apply()
    }

    fun recordTokenError(context: Context, errorCode: String) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_FCM_TOKEN_ERROR, errorCode.take(120))
            .apply()
    }

    fun recordNotificationReceived(context: Context, eventType: String) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putLong(KEY_LAST_RECEIVED_AT, System.currentTimeMillis())
            .putString(KEY_LAST_EVENT_TYPE, eventType.take(64))
            .apply()
    }

    fun recordNotificationDisplayed(context: Context) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putLong(KEY_LAST_DISPLAYED_AT, System.currentTimeMillis())
            .remove(KEY_LAST_DISPLAY_FAILURE)
            .apply()
    }

    fun recordDisplayFailure(context: Context, reason: String) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_LAST_DISPLAY_FAILURE, reason.take(120))
            .apply()
    }

    fun recordNotificationOpened(context: Context, eventType: String) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putLong(KEY_LAST_OPENED_AT, System.currentTimeMillis())
            .putString(KEY_LAST_EVENT_TYPE, eventType.take(64))
            .apply()
    }

    fun getSavedFcmToken(context: Context): String {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_FCM_TOKEN, "") ?: ""
    }

    fun hasSavedFcmToken(context: Context): Boolean {
        return getSavedFcmToken(context).length >= 10
    }

    /**
     * Returns safe diagnostic metadata strictly WITHOUT the raw FCM token value.
     */
    fun getDiagnosticsJson(context: Context): String {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val hasToken = (prefs.getString(KEY_FCM_TOKEN, "") ?: "").length >= 10
        return JSONObject().apply {
            put("platform", "android")
            put("permissionState", getPermissionState(context))
            put("firebaseConfigured", isFirebaseConfigured(context))
            put("hasFcmToken", hasToken)
            put("lastTokenSavedAt", prefs.getLong(KEY_FCM_TOKEN_SAVED_AT, 0L))
            put("lastTokenError", prefs.getString(KEY_FCM_TOKEN_ERROR, "") ?: "")
            put("lastReceivedAt", prefs.getLong(KEY_LAST_RECEIVED_AT, 0L))
            put("lastDisplayedAt", prefs.getLong(KEY_LAST_DISPLAYED_AT, 0L))
            put("lastDisplayFailure", prefs.getString(KEY_LAST_DISPLAY_FAILURE, "") ?: "")
            put("lastOpenedAt", prefs.getLong(KEY_LAST_OPENED_AT, 0L))
            put("lastEventType", prefs.getString(KEY_LAST_EVENT_TYPE, "") ?: "")
        }.toString()
    }

    fun savePreferencesJson(context: Context, json: String) {
        try {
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
            if (!granted) {
                recordDisplayFailure(context, "permission_denied")
                return false
            }
        }
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
            recordDisplayFailure(context, "notifications_disabled")
            return false
        }
        if (dedupeKey.isNotBlank() && isDuplicate(context, dedupeKey)) {
            return false
        }

        createChannels(context)
        val prefs = readPreferences(context)
        val soundOn = soundEnabledOverride ?: prefs.optBoolean("soundEnabled", true)
        val vibrateOn = vibrationEnabledOverride ?: prefs.optBoolean("vibrationEnabled", true)
        val safeChannel = resolveValidChannelId(channelId)
        val accentColor = ContextCompat.getColor(context, R.color.dp_notification_accent)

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
            .setSmallIcon(R.drawable.ic_stat_deliverpin)
            .setColor(accentColor)
            .setContentTitle(publicTitle.take(60))
            .setContentText(publicBody.take(120))
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setAutoCancel(true)
            .build()

        val builder = NotificationCompat.Builder(context, safeChannel)
            .setSmallIcon(R.drawable.ic_stat_deliverpin)
            .setColor(accentColor)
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
            recordNotificationDisplayed(context)
            true
        } catch (_: SecurityException) {
            recordDisplayFailure(context, "security_exception")
            false
        } catch (_: Exception) {
            recordDisplayFailure(context, "display_exception")
            false
        }
    }
}
