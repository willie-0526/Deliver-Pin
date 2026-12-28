package com.deliverpin.app

import android.content.Intent
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject

/**
 * Firebase Cloud Messaging service for DeliverPin Android push notifications.
 * Receives data messages so lock-screen privacy, deduplication, channels,
 * and sound/vibration preferences are consistently enforced locally.
 */
class DeliverPinMessagingService : FirebaseMessagingService() {

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        DeliverPinNotificationHelper.saveFcmToken(applicationContext, token)
        // Broadcast token refresh internally to MainActivity if running
        val intent = Intent(ACTION_FCM_TOKEN_REFRESH).apply {
            setPackage(packageName)
            putExtra(EXTRA_FCM_TOKEN, token)
        }
        sendBroadcast(intent)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        val data = message.data
        val channelId = data["channelId"] ?: DeliverPinNotificationHelper.CHANNEL_BUSINESS_ACTIVITY
        val dedupeKey = data["dedupeKey"] ?: message.messageId ?: ""
        val title = data["title"] ?: message.notification?.title ?: "DeliverPin Update"
        val body = data["body"] ?: message.notification?.body ?: "Open DeliverPin to view details."
        val publicTitle = data["publicTitle"] ?: "DeliverPin Update"
        val publicBody = data["publicBody"] ?: "Open DeliverPin to view details."

        // Build clean navigation payload strictly from known non-sensitive routing fields
        val payload = JSONObject().apply {
            put("type", data["type"] ?: "status_change")
            put("businessId", data["businessId"] ?: "")
            data["category"]?.let { put("category", it) }
            data["targetScreen"]?.let { put("targetScreen", it) }
            data["deliveryId"]?.let { put("deliveryId", it) }
            data["orderId"]?.let { put("orderId", it) }
            data["saleId"]?.let { put("saleId", it) }
            data["productId"]?.let { put("productId", it) }
            data["dispatchId"]?.let { put("dispatchId", it) }
            if (dedupeKey.isNotBlank()) put("dedupeKey", dedupeKey)
        }.toString()

        DeliverPinNotificationHelper.showNotification(
            context = applicationContext,
            channelId = channelId,
            title = title,
            body = body,
            publicTitle = publicTitle,
            publicBody = publicBody,
            dedupeKey = dedupeKey,
            payloadJson = payload,
        )
    }

    companion object {
        const val ACTION_FCM_TOKEN_REFRESH = "com.deliverpin.app.ACTION_FCM_TOKEN_REFRESH"
        const val EXTRA_FCM_TOKEN = "fcm_token"
    }
}
