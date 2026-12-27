package com.deliverpin.app.possecurity

import android.app.Dialog
import android.content.DialogInterface
import android.graphics.Color
import android.graphics.Typeface
import android.os.Bundle
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Button
import android.widget.GridLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.fragment.app.DialogFragment
import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.StandardCharsets
import java.util.Arrays

/**
 * DeliverPin POS Escape PIN — Phase A Native Android Secure Keypad Overlay
 *
 * SECURITY BOUNDARY (Rev. 5 §3.4 — Honest Disclosure):
 * - Captures digits inside a native mutable [CharArray] (never builds JS strings or Android
 *   EditText clipboard/autofill state) and applies `FLAG_SECURE` to block screenshots and
 *   recents thumbnails.
 * - Immediately zeroes both `CharArray` and UTF-8 `ByteArray` buffers in `finally`, `onDismiss`,
 *   and `onDestroyView`.
 * - **IMPORTANT LIMITATION:** This protects PIN *input* confidentiality from WebView XSS and
 *   JS heap inspection. It does **NOT** make the WebView UI, bridge return values, or local
 *   workflow lock tamper-proof against root/Frida/repackaged APKs.
 * - Uses AndroidKeyStore-backed verification when launched from MainActivity's
 *   `DeliverPinPosSecurityBridge`.
 */
class SecurePinKeypadDialog : DialogFragment() {

    interface NativePinVerifier {
        /**
         * Receives temporary UTF-8 bytes of the entered PIN. Caller MUST NOT retain a reference
         * after returning; this dialog zeroes the array in a `finally` block immediately after.
         */
        fun onSubmitPinUtf8(pinUtf8: ByteArray): VerificationOutcome
    }

    data class VerificationOutcome(
        val ok: Boolean,
        val statusMessage: String? = null,
        val lockoutActive: Boolean = false,
    )

    private val maxDigits = 16
    private val minDigits = 8
    private val digitBuffer = CharArray(maxDigits)
    private var digitLength = 0

    private var dotsView: TextView? = null
    private var statusView: TextView? = null
    private var verifier: NativePinVerifier? = null

    fun setVerifier(nativeVerifier: NativePinVerifier) {
        this.verifier = nativeVerifier
    }

    override fun onCreateDialog(savedInstanceState: Bundle?): Dialog {
        return super.onCreateDialog(savedInstanceState).apply {
            window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            setCanceledOnTouchOutside(false)
        }
    }

    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View {
        val ctx = requireContext()
        val pad = (20 * resources.displayMetrics.density).toInt()
        val gap = (10 * resources.displayMetrics.density).toInt()

        val root = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(pad, pad, pad, pad)
            setBackgroundColor(Color.parseColor("#0A1C3F"))
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
                importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
            }
        }

        val title = TextView(ctx).apply {
            text = "Enter POS Escape PIN"
            setTextColor(Color.WHITE)
            textSize = 18f
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
        }
        root.addView(title)

        val subtitle = TextView(ctx).apply {
            text = "Native secure input · device-local lock (not root-proof)"
            setTextColor(Color.parseColor("#CBD5E1"))
            textSize = 11f
            gravity = Gravity.CENTER
            setPadding(0, gap / 2, 0, gap)
        }
        root.addView(subtitle)

        dotsView = TextView(ctx).apply {
            text = ""
            setTextColor(Color.WHITE)
            textSize = 26f
            letterSpacing = 0.25f
            gravity = Gravity.CENTER
            minHeight = (44 * resources.displayMetrics.density).toInt()
        }
        root.addView(dotsView)

        statusView = TextView(ctx).apply {
            text = ""
            setTextColor(Color.parseColor("#FCA5A5"))
            textSize = 12f
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, gap)
        }
        root.addView(statusView)

        val grid = GridLayout(ctx).apply {
            columnCount = 3
            rowCount = 4
            useDefaultMargins = true
        }

        val labels = listOf(
            "1", "2", "3",
            "4", "5", "6",
            "7", "8", "9",
            "DEL", "0", "OK",
        )
        for (label in labels) {
            val btn = Button(ctx).apply {
                text = label
                textSize = if (label.length == 1) 20f else 14f
                setTextColor(if (label == "OK") Color.WHITE else Color.parseColor("#0A1C3F"))
                setBackgroundColor(if (label == "OK") Color.parseColor("#FF6B00") else Color.parseColor("#F1F5F9"))
                minWidth = (76 * resources.displayMetrics.density).toInt()
                minHeight = (54 * resources.displayMetrics.density).toInt()
                setOnClickListener { handleKey(label) }
            }
            grid.addView(btn)
        }
        root.addView(grid)

        val cancelBtn = Button(ctx).apply {
            text = "Cancel"
            setTextColor(Color.parseColor("#E2E8F0"))
            setBackgroundColor(Color.TRANSPARENT)
            setOnClickListener {
                zeroBuffer()
                dismissAllowingStateLoss()
            }
        }
        root.addView(cancelBtn)

        refreshDots()
        return root
    }

    override fun onStart() {
        super.onStart()
        dialog?.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    private fun handleKey(label: String) {
        when (label) {
            "DEL" -> {
                if (digitLength > 0) {
                    digitLength--
                    digitBuffer[digitLength] = '\u0000'
                }
                statusView?.text = ""
                refreshDots()
            }
            "OK" -> submitBuffer()
            else -> {
                if (digitLength < maxDigits && label.length == 1 && label[0] in '0'..'9') {
                    digitBuffer[digitLength] = label[0]
                    digitLength++
                    statusView?.text = ""
                    refreshDots()
                }
            }
        }
    }

    private fun submitBuffer() {
        if (digitLength < minDigits) {
            statusView?.text = "Enter at least $minDigits digits."
            return
        }
        val activeVerifier = verifier
        if (activeVerifier == null) {
            statusView?.text = "POS lock verifier is unavailable."
            zeroBuffer()
            refreshDots()
            return
        }

        val charBuf = CharBuffer.wrap(digitBuffer, 0, digitLength)
        var utf8Buf: ByteBuffer? = null
        var utf8Bytes: ByteArray? = null
        try {
            utf8Buf = StandardCharsets.UTF_8.encode(charBuf)
            utf8Bytes = ByteArray(utf8Buf.remaining())
            utf8Buf.get(utf8Bytes)
            val outcome = activeVerifier.onSubmitPinUtf8(utf8Bytes)
            if (outcome.ok) {
                dismissAllowingStateLoss()
            } else {
                statusView?.text = outcome.statusMessage
                    ?: if (outcome.lockoutActive) "Too many attempts. Locked out." else "Incorrect PIN."
            }
        } finally {
            utf8Bytes?.let { Arrays.fill(it, 0.toByte()) }
            utf8Buf?.let { buf ->
                if (buf.hasArray()) Arrays.fill(buf.array(), 0.toByte())
            }
            zeroBuffer()
            refreshDots()
        }
    }

    private fun refreshDots() {
        dotsView?.text = "•".repeat(digitLength)
    }

    private fun zeroBuffer() {
        Arrays.fill(digitBuffer, '\u0000')
        digitLength = 0
    }

    override fun onPause() {
        // Clear partial digits whenever activity/dialog backgrounds to prevent stale residue.
        zeroBuffer()
        refreshDots()
        super.onPause()
    }

    override fun onDismiss(dialog: DialogInterface) {
        zeroBuffer()
        super.onDismiss(dialog)
    }

    override fun onDestroyView() {
        zeroBuffer()
        dotsView = null
        statusView = null
        super.onDestroyView()
    }
}
