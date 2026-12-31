package com.deliverpin.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.MediaStore
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.webkit.WebViewAssetLoader
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import com.deliverpin.app.possecurity.PosLocalAccessManager
import com.deliverpin.app.possecurity.SecurePinKeypadDialog
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject
import java.io.File
import java.nio.charset.StandardCharsets
import java.text.SimpleDateFormat
import java.util.Arrays
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit

/**
 * Standalone Android launcher host for DeliverPin.
 * Serves the bundled offline web application directly from local APK assets via WebViewAssetLoader
 * (https://appassets.androidplatform.net/assets/public/index.html) so IndexedDB persistence,
 * offline startup, Geolocation, native Camera capture, Photo Picker, mailto email composition,
 * and /invite/<token> deep links work cleanly without broad storage permissions.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var posAccessManager: PosLocalAccessManager
    private var pendingGeoCallback: GeolocationPermissions.Callback? = null
    private var pendingGeoOrigin: String? = null

    private var pendingFilePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingCameraUri: Uri? = null
    private var pendingCameraFile: File? = null

    private val inviteTokenRegex = Regex("^[A-Za-z0-9_-]{24,128}$")
    private val mainHandler = Handler(Looper.getMainLooper())

    // Native Back dispatch coordination (in-flight guard + timeout + sequence invalidation + bounded fallback)
    private var activityResumed = false
    private var webViewDestroyed = false
    private var backDispatchInFlight = false
    private var backDispatchSeq = 0L
    private var backTimeoutRunnable: Runnable? = null
    private var unavailableBackPressCount = 0
    private var lastUnavailableBackPressMs = 0L

    // Native splash & SPA readiness coordination (no artificial minimum wait)
    private var webAppReadyForEvents = false
    private var splashStartUptimeMs = 0L
    private var pendingInviteTokenForJs: String? = null
    private var inviteDispatchInFlight = false
    private var inviteDispatchSeq = 0L
    private var pendingNotificationPayloadForJs: String? = null
    private var notificationDispatchInFlight = false
    private var notificationDispatchSeq = 0L
    private var lastHandledNotificationDedupeKey: String? = null
    private var fcmTokenReceiverRegistered = false

    private val fcmTokenRefreshReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == DeliverPinMessagingService.ACTION_FCM_TOKEN_REFRESH) {
                notifyWebViewTokenStateChanged()
            }
        }
    }

    // Real connectivity tracking (replaces unconditional synthetic 'online' on resume)
    private var connectivityManager: ConnectivityManager? = null
    private var networkCallbackRegistered = false
    private var lastKnownNetworkAvailable = false
    private var pendingNetworkEventWhilePaused: String? = null

    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            mainHandler.post {
                val nowAvailable = isNetworkCurrentlyAvailable()
                if (nowAvailable && !lastKnownNetworkAvailable) {
                    lastKnownNetworkAvailable = true
                    dispatchNetworkEvent("online")
                }
            }
        }

        override fun onLost(network: Network) {
            mainHandler.post {
                val nowAvailable = isNetworkCurrentlyAvailable()
                if (!nowAvailable && lastKnownNetworkAvailable) {
                    lastKnownNetworkAvailable = false
                    dispatchNetworkEvent("offline")
                }
            }
        }

        override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
            mainHandler.post {
                val nowAvailable = isNetworkCurrentlyAvailable()
                if (nowAvailable && !lastKnownNetworkAvailable) {
                    lastKnownNetworkAvailable = true
                    dispatchNetworkEvent("online")
                } else if (!nowAvailable && lastKnownNetworkAvailable) {
                    lastKnownNetworkAvailable = false
                    dispatchNetworkEvent("offline")
                }
            }
        }
    }

    companion object {
        private const val BACK_EVAL_TIMEOUT_MS = 2000L
        private const val BACK_FALLBACK_WINDOW_MS = 2500L
        private const val BACK_FALLBACK_PRESS_THRESHOLD = 3
        private const val NATIVE_SPLASH_MAX_WAIT_MS = 1500L
        private const val STATE_PENDING_INVITE_TOKEN = "dp_pending_invite_token"
        private const val STATE_PENDING_NOTIF_PAYLOAD = "dp_pending_notif_payload"
        private val DELIVERPIN_NAVY = Color.parseColor("#0A1C3F")
    }

    private val locationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        val granted = grants[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
            grants[Manifest.permission.ACCESS_COARSE_LOCATION] == true
        pendingGeoCallback?.invoke(pendingGeoOrigin, granted, false)
        pendingGeoCallback = null
        pendingGeoOrigin = null
    }

    private val cameraPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            launchNativeCamera()
        } else {
            cancelFileChooser()
            Toast.makeText(
                this,
                "Camera permission is required to take a photo. You can enable it in Settings or choose a photo from your gallery.",
                Toast.LENGTH_LONG
            ).show()
        }
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        val state = if (granted) "granted" else DeliverPinNotificationHelper.getPermissionState(this)
        if (!webViewDestroyed) {
            try {
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('deliverpin:notification-permission', { detail: { state: '$state' } }));",
                    null
                )
            } catch (_: Exception) {
                // Ignore if WebView is tearing down
            }
        }
    }

    private val takePictureLauncher = registerForActivityResult(
        ActivityResultContracts.TakePicture()
    ) { saved ->
        val uri = pendingCameraUri
        val callback = pendingFilePathCallback
        pendingFilePathCallback = null
        pendingCameraUri = null

        if (saved && uri != null) {
            val fileOk = pendingCameraFile?.let { it.exists() && it.length() > 0L } ?: true
            if (fileOk) {
                callback?.onReceiveValue(arrayOf(uri))
            } else {
                pendingCameraFile?.delete()
                callback?.onReceiveValue(null)
            }
        } else {
            pendingCameraFile?.delete()
            callback?.onReceiveValue(null)
        }
        pendingCameraFile = null
    }

    private val pickMediaLauncher = registerForActivityResult(
        ActivityResultContracts.PickVisualMedia()
    ) { uri ->
        val callback = pendingFilePathCallback
        pendingFilePathCallback = null
        if (uri != null) {
            callback?.onReceiveValue(arrayOf(uri))
        } else {
            callback?.onReceiveValue(null)
        }
    }

    private val legacyGalleryLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = pendingFilePathCallback
        pendingFilePathCallback = null
        if (result.resultCode == RESULT_OK) {
            val data = result.data
            val singleUri = data?.data
            val clipData = data?.clipData
            when {
                singleUri != null -> callback?.onReceiveValue(arrayOf(singleUri))
                clipData != null && clipData.itemCount > 0 -> {
                    val uris = Array(clipData.itemCount) { i -> clipData.getItemAt(i).uri }
                    callback?.onReceiveValue(uris)
                }
                else -> callback?.onReceiveValue(null)
            }
        } else {
            callback?.onReceiveValue(null)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        val splashScreen = installSplashScreen()
        splashStartUptimeMs = SystemClock.uptimeMillis()
        super.onCreate(savedInstanceState)

        // Dismiss native splash as soon as the web app signals readiness (hard-capped to prevent hangs)
        splashScreen.setKeepOnScreenCondition {
            !webAppReadyForEvents && (SystemClock.uptimeMillis() - splashStartUptimeMs) < NATIVE_SPLASH_MAX_WAIT_MS
        }

        cleanupStaleCameraCaptures()

        webView = WebView(this)
        webView.setBackgroundColor(DELIVERPIN_NAVY)
        setContentView(webView)

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            setGeolocationEnabled(true)
            allowFileAccess = false
            allowContentAccess = true // Required for WebView to read content:// URIs returned by FileProvider/Photo Picker
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_DEFAULT
            // Disable WebView page-level pinch/double-tap zoom while preserving JS touch events for Leaflet maps
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
        }

        // Native feel: remove browser-like edge bounce and suppress long-press selection on static UI chrome
        // while keeping native Android copy/paste menus inside editable text fields and links.
        posAccessManager = PosLocalAccessManager(this)
        webView.overScrollMode = android.view.View.OVER_SCROLL_NEVER
        webView.addJavascriptInterface(DeliverPinHostBridge(), "DeliverPinHost")
        webView.addJavascriptInterface(DeliverPinPosSecurityBridge(), "DeliverPinPosSecurity")

        webView.isLongClickable = true
        webView.setOnLongClickListener { view ->
            val hitType = (view as? WebView)?.hitTestResult?.type
            hitType != WebView.HitTestResult.EDIT_TEXT_TYPE &&
                hitType != WebView.HitTestResult.SRC_ANCHOR_TYPE &&
                hitType != WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val url = request.url ?: return false
                val scheme = url.scheme?.lowercase(Locale.ROOT) ?: return false

                // Keep bundled app origin inside WebView
                if (url.host == "appassets.androidplatform.net") {
                    return false
                }

                // Hand mailto: directly to ACTION_SENDTO email chooser (Gmail / default mail app)
                if (scheme == "mailto") {
                    return try {
                        val mailIntent = Intent(Intent.ACTION_SENDTO, url)
                        val chooser = Intent.createChooser(mailIntent, "Send team invitation with…")
                        startActivity(chooser)
                        true
                    } catch (_: Exception) {
                        Toast.makeText(
                            this@MainActivity,
                            "No email app found on this device. Use Copy Email Content instead.",
                            Toast.LENGTH_LONG
                        ).show()
                        true
                    }
                }

                // External communication & navigation links
                if (scheme == "tel" || scheme == "sms" || scheme == "geo" ||
                    url.host == "wa.me" || url.host == "api.whatsapp.com" ||
                    url.host == "www.google.com" || url.host == "maps.google.com" ||
                    url.host == "www.openstreetmap.org"
                ) {
                    return try {
                        startActivity(Intent(Intent.ACTION_VIEW, url).apply {
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        })
                        true
                    } catch (_: Exception) {
                        Toast.makeText(
                            this@MainActivity,
                            "No maps or communication app found to open this link.",
                            Toast.LENGTH_SHORT
                        ).show()
                        true
                    }
                }
                return false
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                super.onPageStarted(view, url, favicon)
                // Invalidate callbacks from the prior page lifecycle before new JS boots
                webAppReadyForEvents = false
                cancelInFlightBackDispatch(resetFallbackCount = true)
                cancelInFlightInviteDispatch()
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                // Retry queued invite or notification only if JS has already signalled readiness
                if (pendingInviteTokenForJs != null && webAppReadyForEvents) {
                    dispatchPendingInviteToWebApp()
                }
                if (pendingNotificationPayloadForJs != null && webAppReadyForEvents) {
                    dispatchPendingNotificationToWebApp()
                }
            }

            override fun onRenderProcessGone(
                view: WebView?,
                detail: RenderProcessGoneDetail?
            ): Boolean {
                // Prevent unhandled renderer termination from killing the entire Activity task.
                // Destroy the dead WebView and recreate cleanly (IndexedDB & Firebase Auth persist).
                webAppReadyForEvents = false
                webViewDestroyed = true
                cancelInFlightBackDispatch(resetFallbackCount = true)
                cancelInFlightInviteDispatch()
                if (view != null && view === webView) {
                    try {
                        (view.parent as? android.view.ViewGroup)?.removeView(view)
                        view.destroy()
                    } catch (_: Exception) {
                        // Ignore teardown failure on already-dead renderer
                    }
                }
                if (!isFinishing && !isDestroyed) {
                    mainHandler.post {
                        if (!isFinishing && !isDestroyed) {
                            recreate()
                        }
                    }
                }
                return true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onGeolocationPermissionsShowPrompt(
                origin: String,
                callback: GeolocationPermissions.Callback
            ) {
                val fineGranted = ContextCompat.checkSelfPermission(
                    this@MainActivity,
                    Manifest.permission.ACCESS_FINE_LOCATION
                ) == PackageManager.PERMISSION_GRANTED
                val coarseGranted = ContextCompat.checkSelfPermission(
                    this@MainActivity,
                    Manifest.permission.ACCESS_COARSE_LOCATION
                ) == PackageManager.PERMISSION_GRANTED

                if (fineGranted || coarseGranted) {
                    callback.invoke(origin, true, false)
                } else {
                    pendingGeoOrigin = origin
                    pendingGeoCallback = callback
                    locationPermissionLauncher.launch(
                        arrayOf(
                            Manifest.permission.ACCESS_FINE_LOCATION,
                            Manifest.permission.ACCESS_COARSE_LOCATION
                        )
                    )
                }
            }

            /**
             * Properly routes <input type="file" capture="environment"> to the real device camera
             * via MediaStore.ACTION_IMAGE_CAPTURE + FileProvider, and regular image pickers to
             * Android's privacy-preserving Photo Picker (no broad storage permissions required).
             */
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                // Cancel any dangling previous callback before starting a new picker
                cancelFileChooser()
                if (filePathCallback == null) return false
                pendingFilePathCallback = filePathCallback

                val isCapture = fileChooserParams?.isCaptureEnabled == true
                if (isCapture) {
                    val hasCameraFeature = packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)
                    if (!hasCameraFeature) {
                        cancelFileChooser()
                        Toast.makeText(
                            this@MainActivity,
                            "No camera detected on this device. Please choose a photo from your gallery.",
                            Toast.LENGTH_LONG
                        ).show()
                        return true
                    }
                    val camGranted = ContextCompat.checkSelfPermission(
                        this@MainActivity,
                        Manifest.permission.CAMERA
                    ) == PackageManager.PERMISSION_GRANTED
                    if (camGranted) {
                        launchNativeCamera()
                    } else {
                        cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                    }
                } else {
                    launchGalleryPicker()
                }
                return true
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                dispatchBackToWebView()
            }
        })

        registerRealNetworkCallback()
        registerFcmTokenReceiver()
        scheduleBackgroundSync()
        DeliverPinNotificationHelper.createChannels(this)
        fetchCurrentFcmToken()

        if (savedInstanceState == null) {
            extractNotificationPayload(intent)?.let { pendingNotificationPayloadForJs = it }
            val inviteToken = extractInviteToken(intent?.data)
            val startUrl = if (inviteToken != null) {
                "https://appassets.androidplatform.net/assets/public/index.html?invite_token=${Uri.encode(inviteToken)}"
            } else {
                "https://appassets.androidplatform.net/assets/public/index.html"
            }
            webView.loadUrl(startUrl)
        } else {
            val savedInvite = savedInstanceState.getString(STATE_PENDING_INVITE_TOKEN)
            if (savedInvite != null && inviteTokenRegex.matches(savedInvite)) {
                pendingInviteTokenForJs = savedInvite
            }
            val savedNotif = savedInstanceState.getString(STATE_PENDING_NOTIF_PAYLOAD)
            if (!savedNotif.isNullOrBlank()) {
                pendingNotificationPayloadForJs = savedNotif
            }
            webView.restoreState(savedInstanceState)
        }
    }

    private fun dispatchBackToWebView() {
        // Ignore Back while paused/backgrounded, after renderer teardown, or while a previous Back evaluation is in flight
        if (!activityResumed || webViewDestroyed || backDispatchInFlight) return
        val seq = ++backDispatchSeq
        backDispatchInFlight = true

        val timeoutTask = Runnable {
            if (seq != backDispatchSeq || !activityResumed) return@Runnable
            backDispatchInFlight = false
            backTimeoutRunnable = null
            handleUnavailableJsBack()
        }
        backTimeoutRunnable = timeoutTask
        mainHandler.postDelayed(timeoutTask, BACK_EVAL_TIMEOUT_MS)

        try {
            webView.evaluateJavascript(
                "(function(){ try { return typeof window.__deliverPinHandleBack === 'function' ? window.__deliverPinHandleBack() : 'missing'; } catch (e) { return 'error'; } })()"
            ) { rawResult ->
                mainHandler.post {
                    // Reject stale callbacks from before pause, page reload, renderer reset, or newer Back request
                    if (seq != backDispatchSeq || !activityResumed) return@post
                    clearBackTimeout()
                    backDispatchInFlight = false
                    val result = rawResult?.trim()?.trim('"') ?: "missing"
                    when (result) {
                        "exit" -> {
                            unavailableBackPressCount = 0
                            lastUnavailableBackPressMs = 0L
                            // Preserve Activity & WebView state like WhatsApp when leaving Pin Here root
                            moveTaskToBack(true)
                        }
                        "handled", "confirm_exit" -> {
                            unavailableBackPressCount = 0
                            lastUnavailableBackPressMs = 0L
                        }
                        else -> {
                            handleUnavailableJsBack()
                        }
                    }
                }
            }
        } catch (_: Exception) {
            clearBackTimeout()
            backDispatchInFlight = false
            if (activityResumed) {
                handleUnavailableJsBack()
            }
        }
    }

    private fun clearBackTimeout() {
        backTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        backTimeoutRunnable = null
    }

    private fun cancelInFlightBackDispatch(resetFallbackCount: Boolean = false) {
        // Incrementing sequence invalidates any delayed evaluateJavascript callback still in flight
        backDispatchSeq++
        clearBackTimeout()
        backDispatchInFlight = false
        if (resetFallbackCount) {
            unavailableBackPressCount = 0
            lastUnavailableBackPressMs = 0L
        }
    }

    private fun cancelInFlightInviteDispatch() {
        inviteDispatchSeq++
        inviteDispatchInFlight = false
    }

    /**
     * Safe bounded fallback when JS Back handler is temporarily absent (boot/error boundary).
     * Never exits on a single missing callback, and never permanently traps the user if JS hangs.
     */
    private fun handleUnavailableJsBack() {
        if (!activityResumed) return
        val now = SystemClock.uptimeMillis()
        if (now - lastUnavailableBackPressMs > BACK_FALLBACK_WINDOW_MS) {
            unavailableBackPressCount = 1
        } else {
            unavailableBackPressCount++
        }
        lastUnavailableBackPressMs = now

        if (unavailableBackPressCount >= BACK_FALLBACK_PRESS_THRESHOLD) {
            unavailableBackPressCount = 0
            lastUnavailableBackPressMs = 0L
            moveTaskToBack(true)
        }
    }

    private fun deliverInviteTokenToWebApp(token: String) {
        pendingInviteTokenForJs = token
        if (webAppReadyForEvents) {
            dispatchPendingInviteToWebApp()
        }
    }

    /**
     * Preserves pendingInviteTokenForJs until the web application explicitly acknowledges receipt
     * by returning `true` from window.__deliverPinAcceptInvite(token). Never discards a token via
     * an unacknowledged DOM event fallback.
     */
    private fun dispatchPendingInviteToWebApp() {
        val token = pendingInviteTokenForJs ?: return
        if (!webAppReadyForEvents || webViewDestroyed || inviteDispatchInFlight) return
        val seq = ++inviteDispatchSeq
        inviteDispatchInFlight = true
        val quotedToken = JSONObject.quote(token)
        val js = "(function(){ try { if (typeof window.__deliverPinAcceptInvite === 'function') { return window.__deliverPinAcceptInvite($quotedToken) === true ? 'delivered' : 'deferred'; } return 'missing'; } catch (e) { return 'error'; } })()"
        try {
            webView.evaluateJavascript(js) { rawResult ->
                mainHandler.post {
                    if (seq != inviteDispatchSeq) return@post
                    inviteDispatchInFlight = false
                    val status = rawResult?.trim()?.trim('"') ?: "error"
                    if (status == "delivered" && pendingInviteTokenForJs == token) {
                        pendingInviteTokenForJs = null
                    }
                    // On 'missing', 'deferred', or 'error', retain pendingInviteTokenForJs
                    // until the next notifyAppReady() / onResume() / onPageFinished() retry.
                }
            }
        } catch (_: Exception) {
            inviteDispatchInFlight = false
            // Keep token queued for next readiness notification
        }
    }

    private fun cancelInFlightNotificationDispatch() {
        notificationDispatchSeq++
        notificationDispatchInFlight = false
    }

    private fun extractNotificationPayload(intent: Intent?): String? {
        val raw = intent?.getStringExtra(DeliverPinNotificationHelper.EXTRA_NOTIFICATION_PAYLOAD)
            ?: return null
        return try {
            val parsed = JSONObject(raw)
            val businessId = parsed.optString("businessId", "")
            val type = parsed.optString("type", "")
            if (type.isBlank() || (businessId.isBlank() && type != "test_notification")) {
                return null
            }
            val dedupeKey = parsed.optString("dedupeKey", "")
            if (dedupeKey.isNotBlank() && dedupeKey == lastHandledNotificationDedupeKey) {
                return null
            }
            if (dedupeKey.isNotBlank()) {
                lastHandledNotificationDedupeKey = dedupeKey
            }
            DeliverPinNotificationHelper.recordNotificationOpened(this, type)
            parsed.toString()
        } catch (_: Exception) {
            null
        }
    }

    private fun registerFcmTokenReceiver() {
        if (fcmTokenReceiverRegistered) return
        try {
            val filter = IntentFilter(DeliverPinMessagingService.ACTION_FCM_TOKEN_REFRESH)
            ContextCompat.registerReceiver(
                this,
                fcmTokenRefreshReceiver,
                filter,
                ContextCompat.RECEIVER_NOT_EXPORTED
            )
            fcmTokenReceiverRegistered = true
        } catch (_: Exception) {
            fcmTokenReceiverRegistered = false
        }
    }

    private fun unregisterFcmTokenReceiver() {
        if (!fcmTokenReceiverRegistered) return
        try {
            unregisterReceiver(fcmTokenRefreshReceiver)
        } catch (_: Exception) {
            // Ignore duplicate unregister
        } finally {
            fcmTokenReceiverRegistered = false
        }
    }

    private fun notifyWebViewTokenStateChanged() {
        if (webViewDestroyed) return
        val hasToken = DeliverPinNotificationHelper.hasSavedFcmToken(this)
        mainHandler.post {
            if (webViewDestroyed) return@post
            try {
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('deliverpin:fcm-token', { detail: { hasToken: $hasToken } }));",
                    null
                )
            } catch (_: Exception) {
                // Ignore if WebView is tearing down
            }
        }
    }

    /**
     * Explicitly retrieves the current FCM registration token via FirebaseMessaging.getInstance().token
     * instead of relying solely on onNewToken(). Safely skips when google-services.json is absent.
     */
    private fun fetchCurrentFcmToken() {
        if (!DeliverPinNotificationHelper.isFirebaseConfigured(this)) {
            DeliverPinNotificationHelper.recordTokenError(this, "firebase_not_configured")
            notifyWebViewTokenStateChanged()
            return
        }
        try {
            FirebaseMessaging.getInstance().token
                .addOnCompleteListener { task ->
                    if (task.isSuccessful) {
                        val token = task.result
                        if (!token.isNullOrBlank()) {
                            DeliverPinNotificationHelper.saveFcmToken(this, token)
                        } else {
                            DeliverPinNotificationHelper.recordTokenError(this, "empty_fcm_token")
                        }
                    } else {
                        DeliverPinNotificationHelper.recordTokenError(this, "token_fetch_failed")
                    }
                    notifyWebViewTokenStateChanged()
                }
        } catch (_: Exception) {
            DeliverPinNotificationHelper.recordTokenError(this, "token_fetch_exception")
            notifyWebViewTokenStateChanged()
        }
    }

    private fun deliverNotificationPayloadToWebApp(payloadJson: String) {
        pendingNotificationPayloadForJs = payloadJson
        if (webAppReadyForEvents) {
            dispatchPendingNotificationToWebApp()
        }
    }

    private fun dispatchPendingNotificationToWebApp() {
        val payloadJson = pendingNotificationPayloadForJs ?: return
        if (!webAppReadyForEvents || webViewDestroyed || notificationDispatchInFlight) return
        val seq = ++notificationDispatchSeq
        notificationDispatchInFlight = true
        val quoted = JSONObject.quote(payloadJson)
        val js = "(function(){ try { if (typeof window.__deliverPinOpenNotification === 'function') { return window.__deliverPinOpenNotification($quoted) === true ? 'delivered' : 'deferred'; } return 'missing'; } catch (e) { return 'error'; } })()"
        try {
            webView.evaluateJavascript(js) { rawResult ->
                mainHandler.post {
                    if (seq != notificationDispatchSeq) return@post
                    notificationDispatchInFlight = false
                    val status = rawResult?.trim()?.trim('"') ?: "error"
                    if (status == "delivered" && pendingNotificationPayloadForJs == payloadJson) {
                        pendingNotificationPayloadForJs = null
                    }
                }
            }
        } catch (_: Exception) {
            notificationDispatchInFlight = false
        }
    }

    private fun isNetworkCurrentlyAvailable(): Boolean {
        return try {
            val cm = connectivityManager ?: (getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager)
            if (cm == null) return false
            val active = cm.activeNetwork ?: return false
            val caps = cm.getNetworkCapabilities(active) ?: return false
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
        } catch (_: Exception) {
            false
        }
    }

    private fun registerRealNetworkCallback() {
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
            connectivityManager = cm
            lastKnownNetworkAvailable = isNetworkCurrentlyAvailable()
            val request = NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .build()
            cm.registerNetworkCallback(request, networkCallback)
            networkCallbackRegistered = true
        } catch (_: Exception) {
            networkCallbackRegistered = false
        }
    }

    private fun unregisterRealNetworkCallback() {
        if (!networkCallbackRegistered) return
        try {
            connectivityManager?.unregisterNetworkCallback(networkCallback)
        } catch (_: Exception) {
            // Ignore duplicate unregister
        } finally {
            networkCallbackRegistered = false
        }
    }

    private fun dispatchNetworkEvent(eventName: String) {
        if (eventName != "online" && eventName != "offline") return
        // Avoid evaluating JS into a paused, destroyed, or unready WebView; replay latest state on resume/ready
        if (!activityResumed || webViewDestroyed || !webAppReadyForEvents) {
            pendingNetworkEventWhilePaused = eventName
            return
        }
        pendingNetworkEventWhilePaused = null
        try {
            webView.evaluateJavascript(
                "window.dispatchEvent(new Event('$eventName'));",
                null
            )
        } catch (_: Exception) {
            // Ignore if WebView is tearing down
        }
    }

    private inner class DeliverPinHostBridge {
        private val allowedPackages = setOf("com.whatsapp", "com.whatsapp.w4b")
        private val allowedHosts = setOf("wa.me", "api.whatsapp.com")

        @JavascriptInterface
        fun isPackageInstalled(pkg: String): Boolean {
            if (pkg !in allowedPackages) return false
            return try {
                packageManager.getPackageInfo(pkg, 0)
                true
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun openWhatsApp(url: String, pkg: String): Boolean {
            if (pkg !in allowedPackages) return false
            return try {
                val parsed = Uri.parse(url)
                val scheme = parsed.scheme?.lowercase(Locale.ROOT)
                val host = parsed.host?.lowercase(Locale.ROOT)
                if (scheme != "https" || host !in allowedHosts) return false
                val intent = Intent(Intent.ACTION_VIEW, parsed).apply {
                    setPackage(pkg)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(intent)
                true
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun openMapsNavigation(url: String): Boolean {
            return try {
                val parsed = Uri.parse(url.trim())
                val scheme = parsed.scheme?.lowercase(Locale.ROOT)
                val host = parsed.host?.lowercase(Locale.ROOT)
                val allowedMapsHosts = setOf("www.google.com", "maps.google.com", "www.openstreetmap.org")
                val isAllowedHttps = scheme == "https" && host in allowedMapsHosts
                val isAllowedGeo = scheme == "geo"
                if (!isAllowedHttps && !isAllowedGeo) return false

                // Prefer Google Maps directly when opening a Google Maps HTTPS URL, else let Android resolve
                if (isAllowedHttps && (host == "www.google.com" || host == "maps.google.com")) {
                    try {
                        val mapsIntent = Intent(Intent.ACTION_VIEW, parsed).apply {
                            setPackage("com.google.android.apps.maps")
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        startActivity(mapsIntent)
                        return true
                    } catch (_: Exception) {
                        // Fall through to generic browser/maps handler if Google Maps app is not installed
                    }
                }

                val fallbackIntent = Intent(Intent.ACTION_VIEW, parsed).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(fallbackIntent)
                true
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun exitApp() {
            runOnUiThread { moveTaskToBack(true) }
        }

        @JavascriptInterface
        fun notifyAppReady() {
            mainHandler.post {
                webAppReadyForEvents = true
                if (pendingInviteTokenForJs != null) {
                    dispatchPendingInviteToWebApp()
                }
                if (pendingNotificationPayloadForJs != null) {
                    dispatchPendingNotificationToWebApp()
                }
                pendingNetworkEventWhilePaused?.let { pending ->
                    if (activityResumed && !webViewDestroyed) {
                        val expected = if (isNetworkCurrentlyAvailable()) "online" else "offline"
                        if (pending == expected) {
                            dispatchNetworkEvent(pending)
                        } else {
                            pendingNetworkEventWhilePaused = null
                        }
                    }
                }
            }
        }

        @JavascriptInterface
        fun getNotificationPermissionState(): String {
            return DeliverPinNotificationHelper.getPermissionState(this@MainActivity)
        }

        @JavascriptInterface
        fun requestNotificationPermission(): String {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                return DeliverPinNotificationHelper.getPermissionState(this@MainActivity)
            }
            val current = DeliverPinNotificationHelper.getPermissionState(this@MainActivity)
            if (current == "granted") return "granted"
            DeliverPinNotificationHelper.markPermissionRequested(this@MainActivity)
            runOnUiThread {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
            return "prompt"
        }

        @JavascriptInterface
        fun openNotificationSettings(): Boolean {
            return DeliverPinNotificationHelper.openAppNotificationSettings(this@MainActivity)
        }

        @JavascriptInterface
        fun getFcmToken(): String {
            return DeliverPinNotificationHelper.getSavedFcmToken(this@MainActivity)
        }

        @JavascriptInterface
        fun hasFcmToken(): Boolean {
            return DeliverPinNotificationHelper.hasSavedFcmToken(this@MainActivity)
        }

        @JavascriptInterface
        fun refreshFcmToken(): Boolean {
            fetchCurrentFcmToken()
            return DeliverPinNotificationHelper.isFirebaseConfigured(this@MainActivity)
        }

        @JavascriptInterface
        fun getNotificationDiagnostics(): String {
            return DeliverPinNotificationHelper.getDiagnosticsJson(this@MainActivity)
        }

        @JavascriptInterface
        fun syncNotificationPreferences(json: String) {
            DeliverPinNotificationHelper.savePreferencesJson(this@MainActivity, json)
        }

        @JavascriptInterface
        fun showLocalNotification(json: String): Boolean {
            return try {
                val obj = JSONObject(json)
                val channelId = obj.optString("channelId", DeliverPinNotificationHelper.CHANNEL_ARRIVAL_ALERTS)
                val title = obj.optString("title", "DeliverPin Update")
                val body = obj.optString("body", "Open DeliverPin to view details.")
                val publicTitle = obj.optString("publicTitle", "DeliverPin Update")
                val publicBody = obj.optString("publicBody", "Open DeliverPin to view details.")
                val dedupeKey = obj.optString("id", "")
                val soundEnabled = if (obj.has("soundEnabled")) obj.optBoolean("soundEnabled", true) else null
                val vibrationEnabled = if (obj.has("vibrationEnabled")) obj.optBoolean("vibrationEnabled", true) else null
                val payloadJson = obj.optJSONObject("payload")?.toString() ?: ""
                DeliverPinNotificationHelper.showNotification(
                    context = this@MainActivity,
                    channelId = channelId,
                    title = title,
                    body = body,
                    publicTitle = publicTitle,
                    publicBody = publicBody,
                    dedupeKey = dedupeKey,
                    payloadJson = payloadJson,
                    soundEnabledOverride = soundEnabled,
                    vibrationEnabledOverride = vibrationEnabled,
                )
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun clearPendingTokenOnLogout() {
            pendingNotificationPayloadForJs = null
            lastHandledNotificationDedupeKey = null
            DeliverPinNotificationHelper.clearFcmTokenOnLogout(this@MainActivity)
            if (DeliverPinNotificationHelper.isFirebaseConfigured(this@MainActivity)) {
                try {
                    // Delete local instance ID token on logout so a signed-out/previous user on a shared
                    // device can never keep receiving notifications via this registration token.
                    FirebaseMessaging.getInstance().deleteToken().addOnCompleteListener {
                        // Do not auto-fetch immediately while signed out; next sign-in calls refreshFcmToken()
                    }
                } catch (_: Exception) {
                    // Non-fatal on offline/unconfigured environments
                }
            }
        }
    }

    /**
     * Native Android bridge for device-local POS security.
     * Never logs or returns credential plaintext, salts, or verifier hashes.
     */
    private inner class DeliverPinPosSecurityBridge {

        @JavascriptInterface
        fun getStatus(businessId: String): String {
            return try {
                posAccessManager.getStatus(businessId).toJson().toString()
            } catch (_: Exception) {
                JSONObject().apply {
                    put("state", "RECOVERY_REQUIRED")
                    put("configured", true)
                    put("assuranceLevel", "unknown_unverified")
                    put("recoveryReason", "bridge_error")
                    put("platform", "android_native")
                }.toString()
            }
        }

        @JavascriptInterface
        fun configureCredential(businessId: String, mode: String, credential: String): String {
            val bytes = credential.toByteArray(StandardCharsets.UTF_8)
            return try {
                val status = posAccessManager.configureCredential(businessId, mode, bytes)
                JSONObject().apply {
                    put("ok", true)
                    put("status", status.toJson())
                }.toString()
            } catch (e: IllegalArgumentException) {
                JSONObject().apply {
                    put("ok", false)
                    put("message", e.message ?: "Invalid credential input.")
                }.toString()
            } catch (_: Exception) {
                JSONObject().apply {
                    put("ok", false)
                    put("message", "Could not save POS lock on this device.")
                }.toString()
            } finally {
                Arrays.fill(bytes, 0.toByte())
            }
        }

        @JavascriptInterface
        fun verifyCredential(businessId: String, credential: String): String {
            val bytes = credential.toByteArray(StandardCharsets.UTF_8)
            return try {
                posAccessManager.verifyCredential(businessId, bytes).toJson().toString()
            } catch (_: Exception) {
                JSONObject().apply {
                    put("ok", false)
                    put("message", "Could not verify POS credential.")
                }.toString()
            } finally {
                Arrays.fill(bytes, 0.toByte())
            }
        }

        @JavascriptInterface
        fun changeCredential(
            businessId: String,
            currentCredential: String,
            nextMode: String,
            nextCredential: String,
        ): String {
            val curBytes = currentCredential.toByteArray(StandardCharsets.UTF_8)
            val nextBytes = nextCredential.toByteArray(StandardCharsets.UTF_8)
            return try {
                val verified = posAccessManager.verifyCredential(businessId, curBytes)
                if (!verified.ok) {
                    verified.toJson().toString()
                } else {
                    val status = posAccessManager.configureCredential(businessId, nextMode, nextBytes)
                    JSONObject().apply {
                        put("ok", true)
                        put("message", "POS credential updated.")
                        put("status", status.toJson())
                    }.toString()
                }
            } catch (_: Exception) {
                JSONObject().apply {
                    put("ok", false)
                    put("message", "Could not update POS credential.")
                }.toString()
            } finally {
                Arrays.fill(curBytes, 0.toByte())
                Arrays.fill(nextBytes, 0.toByte())
            }
        }

        @JavascriptInterface
        fun removeCredential(businessId: String, currentCredential: String): String {
            val curBytes = currentCredential.toByteArray(StandardCharsets.UTF_8)
            return try {
                val verified = posAccessManager.verifyCredential(businessId, curBytes)
                if (!verified.ok) {
                    verified.toJson().toString()
                } else {
                    val status = posAccessManager.resetBusinessVault(businessId)
                    JSONObject().apply {
                        put("ok", true)
                        put("message", "POS lock disabled for this workspace on this device.")
                        put("status", status.toJson())
                    }.toString()
                }
            } catch (_: Exception) {
                JSONObject().apply {
                    put("ok", false)
                    put("message", "Could not disable POS lock.")
                }.toString()
            } finally {
                Arrays.fill(curBytes, 0.toByte())
            }
        }

        @JavascriptInterface
        fun resetAfterOwnerRecovery(businessId: String): String {
            return try {
                val status = posAccessManager.resetBusinessVault(businessId)
                JSONObject().apply {
                    put("ok", true)
                    put("status", status.toJson())
                }.toString()
            } catch (_: Exception) {
                JSONObject().apply {
                    put("ok", false)
                    put("message", "Could not reset POS lock.")
                }.toString()
            }
        }

        @JavascriptInterface
        fun openNativeUnlockKeypad(businessId: String): Boolean {
            return try {
                runOnUiThread {
                    val dialog = SecurePinKeypadDialog()
                    dialog.setVerifier(object : SecurePinKeypadDialog.NativePinVerifier {
                        override fun onSubmitPinUtf8(pinUtf8: ByteArray): SecurePinKeypadDialog.VerificationOutcome {
                            val res = posAccessManager.verifyCredential(businessId, pinUtf8)
                            val payload = res.toJson().toString()
                            runOnUiThread {
                                webView.evaluateJavascript(
                                    "window.dispatchEvent(new CustomEvent('deliverpin:pos-native-unlock', { detail: $payload }));",
                                    null,
                                )
                            }
                            return SecurePinKeypadDialog.VerificationOutcome(
                                ok = res.ok,
                                statusMessage = res.message,
                                lockoutActive = res.status.state == PosLocalAccessManager.LockState.TEMPORARILY_LOCKED ||
                                    res.status.state == PosLocalAccessManager.LockState.RECOVERY_REQUIRED,
                            )
                        }
                    })
                    dialog.show(supportFragmentManager, "dp_pos_native_keypad")
                }
                true
            } catch (_: Exception) {
                false
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        extractNotificationPayload(intent)?.let { payload ->
            deliverNotificationPayloadToWebApp(payload)
        }
        val inviteToken = extractInviteToken(intent.data)
        if (inviteToken != null) {
            // Forward invite token into mounted SPA without reloading the WebView or replaying splash
            deliverInviteTokenToWebApp(inviteToken)
        }
    }

    private fun extractInviteToken(uri: Uri?): String? {
        if (uri == null) return null
        val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return null
        val candidate = when {
            scheme == "deliverpin" && uri.host == "invite" -> {
                uri.pathSegments.firstOrNull() ?: uri.getQueryParameter("token")
            }
            scheme == "https" && uri.path?.startsWith("/invite/") == true -> {
                uri.path?.removePrefix("/invite/")?.trim('/')?.substringBefore('/')
            }
            else -> uri.getQueryParameter("invite_token")
        } ?: return null

        return if (inviteTokenRegex.matches(candidate)) candidate else null
    }

    private fun launchNativeCamera() {
        try {
            val captureDir = File(cacheDir, "camera_captures")
            if (!captureDir.exists()) captureDir.mkdirs()

            val timestamp = SimpleDateFormat("yyyyMMdd_HHmmss_SSS", Locale.US).format(Date())
            val photoFile = File.createTempFile("deliverpin_${timestamp}_", ".jpg", captureDir)
            val uri = FileProvider.getUriForFile(
                this,
                "${packageName}.fileprovider",
                photoFile
            )
            pendingCameraFile = photoFile
            pendingCameraUri = uri
            takePictureLauncher.launch(uri)
        } catch (_: Exception) {
            pendingCameraFile?.delete()
            pendingCameraFile = null
            pendingCameraUri = null
            cancelFileChooser()
            Toast.makeText(
                this,
                "Could not open the camera app. Try choosing a photo from your gallery instead.",
                Toast.LENGTH_LONG
            ).show()
        }
    }

    private fun launchGalleryPicker() {
        try {
            pickMediaLauncher.launch(
                PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
            )
        } catch (_: Exception) {
            try {
                val fallback = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "image/*"
                }
                legacyGalleryLauncher.launch(Intent.createChooser(fallback, "Choose photo from gallery"))
            } catch (_: Exception) {
                cancelFileChooser()
                Toast.makeText(
                    this,
                    "Could not open the photo gallery on this device.",
                    Toast.LENGTH_LONG
                ).show()
            }
        }
    }

    private fun cancelFileChooser() {
        pendingFilePathCallback?.onReceiveValue(null)
        pendingFilePathCallback = null
    }

    private fun cleanupStaleCameraCaptures() {
        try {
            val captureDir = File(cacheDir, "camera_captures")
            if (!captureDir.exists()) return
            val cutoff = System.currentTimeMillis() - TimeUnit.HOURS.toMillis(1)
            captureDir.listFiles()?.forEach { file ->
                if (file.lastModified() < cutoff) file.delete()
            }
        } catch (_: Exception) {
            // Non-fatal cleanup
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (pendingInviteTokenForJs != null) {
            outState.putString(STATE_PENDING_INVITE_TOKEN, pendingInviteTokenForJs)
        }
        if (pendingNotificationPayloadForJs != null) {
            outState.putString(STATE_PENDING_NOTIF_PAYLOAD, pendingNotificationPayloadForJs)
        }
        if (!webViewDestroyed) {
            try {
                webView.saveState(outState)
            } catch (_: Exception) {
                // Ignore if WebView renderer is gone
            }
        }
    }

    override fun onPause() {
        activityResumed = false
        // Cancel pending Back timeout and invalidate any in-flight Back callback before backgrounding
        cancelInFlightBackDispatch(resetFallbackCount = true)
        if (!webViewDestroyed) {
            try {
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('deliverpin:lifecycle', { detail: { state: 'pause', ts: ${System.currentTimeMillis()} } }));",
                    null,
                )
            } catch (_: Exception) {
                // Ignore if WebView is tearing down
            }
        }
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        activityResumed = true
        val nowMs = System.currentTimeMillis()
        if (!webViewDestroyed) {
            try {
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('deliverpin:lifecycle', { detail: { state: 'resume', ts: $nowMs } }));",
                    null,
                )
            } catch (_: Exception) {
                // Ignore if WebView is tearing down
            }
        }
        // Retry any unacknowledged invite token or notification payload once resumed and ready
        if (webAppReadyForEvents && !webViewDestroyed && pendingInviteTokenForJs != null) {
            dispatchPendingInviteToWebApp()
        }
        if (webAppReadyForEvents && !webViewDestroyed && pendingNotificationPayloadForJs != null) {
            dispatchPendingNotificationToWebApp()
        }
        // Re-check FCM token on resume (covers offline startup followed by reconnection or app update)
        if (!DeliverPinNotificationHelper.hasSavedFcmToken(this)) {
            fetchCurrentFcmToken()
        }
        // Only signal connectivity restoration if actual network availability transitioned offline -> online
        val nowAvailable = isNetworkCurrentlyAvailable()
        if (nowAvailable && !lastKnownNetworkAvailable) {
            lastKnownNetworkAvailable = true
            dispatchNetworkEvent("online")
        } else if (!nowAvailable && lastKnownNetworkAvailable) {
            lastKnownNetworkAvailable = false
            dispatchNetworkEvent("offline")
        } else {
            pendingNetworkEventWhilePaused?.let { pending ->
                if (webAppReadyForEvents && !webViewDestroyed) {
                    val expected = if (nowAvailable) "online" else "offline"
                    if (pending == expected) {
                        dispatchNetworkEvent(pending)
                    } else {
                        pendingNetworkEventWhilePaused = null
                    }
                }
            }
        }
    }

    override fun onDestroy() {
        activityResumed = false
        webViewDestroyed = true
        cancelInFlightBackDispatch(resetFallbackCount = true)
        cancelInFlightInviteDispatch()
        cancelInFlightNotificationDispatch()
        unregisterRealNetworkCallback()
        unregisterFcmTokenReceiver()
        cancelFileChooser()
        super.onDestroy()
    }

    private fun scheduleBackgroundSync() {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()

        val workRequest = PeriodicWorkRequestBuilder<DeliverPinSyncWorker>(
            15,
            TimeUnit.MINUTES
        )
            .setConstraints(constraints)
            .build()

        WorkManager.getInstance(this).enqueueUniquePeriodicWork(
            "deliverpin_silent_sync",
            ExistingPeriodicWorkPolicy.KEEP,
            workRequest
        )
    }
}
