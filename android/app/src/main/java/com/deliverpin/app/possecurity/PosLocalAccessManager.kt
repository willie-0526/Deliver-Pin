package com.deliverpin.app.possecurity

import android.content.Context
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.security.GeneralSecurityException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Arrays
import javax.crypto.AEADBadTagException
import javax.crypto.Mac
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/**
 * DeliverPin Device-Local POS Access Security Manager (Android Native)
 *
 * SECURITY ARCHITECTURE (Zero Paid Infrastructure — Local Device Scope Only):
 * - Business-and-device-scoped credential vault keyed by SHA-256(businessId).
 * - Derives verifier with PBKDF2-HMAC-SHA256 (32-byte CSPRNG salt, 210,000 iterations,
 *   32-byte output). Chosen because Android ships PBKDF2/HMAC-SHA256 natively with zero
 *   external native libraries (no unvetted Argon2/scrypt JNI binaries). Uses native
 *   SecretKeyFactory on API 26+ and a standard RFC 2898 HMAC-SHA256 loop on API 24-25.
 * - Wraps both verifier and throttle records at rest using AndroidKeyStore AES-256-GCM
 *   non-exportable keys with AAD bound to businessId and record type.
 * - Reports runtime hardware backing honestly via KeyInfo (STRONGBOX / TEE / SOFTWARE_ONLY /
 *   UNKNOWN_UNVERIFIED). Never claims hardware backing without checking KeyInfo.
 * - Missing, tampered, or undecryptable records NEVER silently reset failed attempts to 0;
 *   they transition to RECOVERY_REQUIRED until explicitly reset by the authenticated Owner.
 * - Keystore invalidation (KeyPermanentlyInvalidatedException or missing alias while configured)
 *   NEVER silently recreates keys; it transitions to RECOVERY_REQUIRED.
 * - Zero plaintext credential storage in SharedPreferences, files, logs, or analytics.
 *
 * LIMITATIONS:
 * - Local-only workflow lock; no remote revocation or cloud recovery on Starter Tier.
 * - Does not defend against rooted devices, dynamic instrumentation (Frida), or repackaged APKs.
 * - Static review only in this build container (no javac/kotlinc/gradle toolchain installed).
 */
class PosLocalAccessManager(private val context: Context) {

    companion object {
        const val SCHEMA_VERSION = 1
        const val PBKDF2_ITERATIONS = 210_000
        const val SALT_BYTES = 32
        const val DERIVED_KEY_BYTES = 32
        const val ESCALATION_THRESHOLD = 8
        const val MAX_LOCKOUT_MS: Long = 24L * 60L * 60L * 1000L // 24 hours

        private const val PREFS_NAME = "deliverpin_pos_local_access"
        private const val STORAGE_DIR = "pos_local_access"
        private const val KEY_ID_PREFIX = "posloc_"
        private const val VERIFIER_AAD_PREFIX = "DP-POS-LOCAL-VERIFIER-v1:"
        private const val THROTTLE_AAD_PREFIX = "DP-POS-LOCAL-THROTTLE-v1:"

        private val BUSINESS_ID_REGEX = Regex("^[A-Za-z0-9_-]{1,64}$")
        private val secureRandom = SecureRandom()

        fun computeProgressiveLockoutMs(failedAttempts: Int): Long {
            return when {
                failedAttempts < 5 -> 0L
                failedAttempts == 5 -> 60_000L                // 1 min
                failedAttempts == 6 -> 5L * 60_000L           // 5 min
                failedAttempts == 7 -> 15L * 60_000L          // 15 min
                failedAttempts == 8 -> 60L * 60_000L          // 1 hr
                failedAttempts == 9 -> 6L * 60L * 60_000L     // 6 hr
                else -> MAX_LOCKOUT_MS                        // 24 hr hard cap
            }
        }

        /**
         * Constant-time byte array comparison via MessageDigest.isEqual.
         */
        fun constantTimeEquals(a: ByteArray, b: ByteArray): Boolean {
            return MessageDigest.isEqual(a, b)
        }

        /**
         * RFC 2898 PBKDF2-HMAC-SHA256.
         * Uses Android native SecretKeyFactory on API 26+, pure HMAC-SHA256 fallback on API 24-25.
         */
        fun derivePbkdf2Sha256(
            credentialUtf8: ByteArray,
            salt: ByteArray,
            iterations: Int = PBKDF2_ITERATIONS,
            dkLen: Int = DERIVED_KEY_BYTES,
        ): ByteArray {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                // Convert UTF-8 bytes to char array via ISO-8859-1 lossless byte-preserving char map?
                // NO: SecretKeyFactory PBKDF2WithHmacSHA256 encodes PBEKeySpec chars as UTF-8 internally on Android,
                // so decode UTF-8 strictly into a transient CharArray and wipe it immediately afterward.
                val chars = String(credentialUtf8, StandardCharsets.UTF_8).toCharArray()
                val spec = PBEKeySpec(chars, salt, iterations, dkLen * 8)
                try {
                    val skf = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
                    return skf.generateSecret(spec).encoded
                } finally {
                    spec.clearPassword()
                    Arrays.fill(chars, '\u0000')
                }
            }
            // API 24-25 exact RFC 2898 PBKDF2-HMAC-SHA256 operating directly on UTF-8 bytes
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(SecretKeySpec(credentialUtf8, "HmacSHA256"))
            val hLen = mac.macLength
            val blocks = (dkLen + hLen - 1) / hLen
            val output = ByteArray(dkLen)
            val blockIndex = ByteArray(4)
            var u = ByteArray(hLen)
            var t = ByteArray(hLen)
            try {
                for (i in 1..blocks) {
                    blockIndex[0] = (i ushr 24).toByte()
                    blockIndex[1] = (i ushr 16).toByte()
                    blockIndex[2] = (i ushr 8).toByte()
                    blockIndex[3] = i.toByte()

                    mac.reset()
                    mac.update(salt)
                    mac.update(blockIndex)
                    u = mac.doFinal()
                    System.arraycopy(u, 0, t, 0, hLen)

                    for (iter in 2..iterations) {
                        mac.reset()
                        u = mac.doFinal(u)
                        for (j in 0 until hLen) {
                            t[j] = (t[j].toInt() xor u[j].toInt()).toByte()
                        }
                    }

                    val destPos = (i - 1) * hLen
                    val copyLen = minOf(hLen, dkLen - destPos)
                    System.arraycopy(t, 0, output, destPos, copyLen)
                }
                return output
            } finally {
                Arrays.fill(u, 0.toByte())
                Arrays.fill(t, 0.toByte())
            }
        }
    }

    enum class LockState(val wireName: String) {
        NOT_CONFIGURED("NOT_CONFIGURED"),
        LOCKED("LOCKED"),
        TEMPORARILY_LOCKED("TEMPORARILY_LOCKED"),
        RECOVERY_REQUIRED("RECOVERY_REQUIRED"),
    }

    data class StatusResult(
        val state: LockState,
        val configured: Boolean,
        val mode: String?,
        val assuranceLevel: String,
        val failedAttempts: Int,
        val remainingLockoutMs: Long,
        val recoveryReason: String?,
        val updatedAtMs: Long,
        val clockRollbackDetected: Boolean,
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("state", state.wireName)
            put("configured", configured)
            put("mode", mode ?: JSONObject.NULL)
            put("assuranceLevel", assuranceLevel)
            put("failedAttempts", failedAttempts)
            put("remainingLockoutMs", remainingLockoutMs)
            put("recoveryReason", recoveryReason ?: JSONObject.NULL)
            put("updatedAtMs", updatedAtMs)
            put("clockRollbackDetected", clockRollbackDetected)
            put("escalationRequired", state == LockState.RECOVERY_REQUIRED || failedAttempts >= ESCALATION_THRESHOLD)
            put("platform", "android_native")
        }
    }

    data class VerifyResult(
        val ok: Boolean,
        val status: StatusResult,
        val message: String,
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("ok", ok)
            put("message", message)
            put("status", status.toJson())
        }
    }

    private fun sanitizeBusinessId(raw: String): String {
        val trimmed = raw.trim()
        require(BUSINESS_ID_REGEX.matches(trimmed)) { "Invalid workspace identifier." }
        return trimmed
    }

    private fun scopeHash(businessId: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(businessId.toByteArray(StandardCharsets.UTF_8))
        return digest.take(12).joinToString("") { "%02x".format(it) }
    }

    private fun keyIdFor(scope: String): String = "${KEY_ID_PREFIX}${scope}"
    private fun prefs() = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private fun storageDir(): File = File(context.noBackupFilesDir, STORAGE_DIR).apply {
        if (!exists()) mkdirs()
    }

    private fun verifierFile(scope: String) = File(storageDir(), "verifier_$scope.bin")
    private fun verifierTmpFile(scope: String) = File(storageDir(), "verifier_$scope.bin.tmp")
    private fun throttleFile(scope: String) = File(storageDir(), "throttle_$scope.bin")
    private fun throttleTmpFile(scope: String) = File(storageDir(), "throttle_$scope.bin.tmp")

    private fun prefConfiguredKey(scope: String) = "configured_$scope"
    private fun prefKeyIdKey(scope: String) = "key_id_$scope"
    private fun prefModeKey(scope: String) = "mode_$scope"
    private fun prefAssuranceKey(scope: String) = "assurance_$scope"

    private fun currentBootCount(): Int {
        return try {
            Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1)
        } catch (_: Exception) {
            -1
        }
    }

    private fun atomicWrite(target: File, tmp: File, bytes: ByteArray) {
        FileOutputStream(tmp).use { fos ->
            fos.write(bytes)
            fos.flush()
            fos.fd.sync()
        }
        if (!tmp.renameTo(target)) {
            if (target.exists() && !target.delete()) {
                tmp.delete()
                throw IllegalStateException("Could not replace protected POS security record.")
            }
            if (!tmp.renameTo(target)) {
                tmp.delete()
                throw IllegalStateException("Atomic POS security write failed.")
            }
        }
    }

    fun getStatus(rawBusinessId: String): StatusResult {
        val businessId = sanitizeBusinessId(rawBusinessId)
        val scope = scopeHash(businessId)
        val p = prefs()
        val configured = p.getBoolean(prefConfiguredKey(scope), false)
        val keyId = p.getString(prefKeyIdKey(scope), null)
        val mode = p.getString(prefModeKey(scope), null)
        val savedAssurance = p.getString(prefAssuranceKey(scope), "unknown_unverified") ?: "unknown_unverified"

        // Clean up any leftover temp files from interrupted prior writes
        verifierTmpFile(scope).takeIf { it.exists() }?.delete()
        throttleTmpFile(scope).takeIf { it.exists() }?.delete()

        if (!configured) {
            return StatusResult(
                state = LockState.NOT_CONFIGURED,
                configured = false,
                mode = null,
                assuranceLevel = if (PosKeystoreManager.hasStrongBoxFeature(context)) "strongbox_available" else "android_keystore",
                failedAttempts = 0,
                remainingLockoutMs = 0L,
                recoveryReason = null,
                updatedAtMs = 0L,
                clockRollbackDetected = false,
            )
        }

        if (keyId.isNullOrBlank() || !PosKeystoreManager.hasWrapKey(keyId)) {
            return StatusResult(
                state = LockState.RECOVERY_REQUIRED,
                configured = true,
                mode = mode,
                assuranceLevel = savedAssurance,
                failedAttempts = 10,
                remainingLockoutMs = MAX_LOCKOUT_MS,
                recoveryReason = "keystore_invalidated",
                updatedAtMs = 0L,
                clockRollbackDetected = false,
            )
        }

        val vFile = verifierFile(scope)
        val tFile = throttleFile(scope)
        if (!vFile.exists() || !tFile.exists()) {
            return StatusResult(
                state = LockState.RECOVERY_REQUIRED,
                configured = true,
                mode = mode,
                assuranceLevel = savedAssurance,
                failedAttempts = 10,
                remainingLockoutMs = MAX_LOCKOUT_MS,
                recoveryReason = if (!vFile.exists()) "verifier_missing" else "throttle_missing",
                updatedAtMs = 0L,
                clockRollbackDetected = false,
            )
        }

        val nowElapsed = SystemClock.elapsedRealtime()
        val nowBoot = currentBootCount()
        val nowWall = System.currentTimeMillis()

        return try {
            // Verify verifier blob integrity without exposing salt/hash
            val verifierObj = readWrappedJson(keyId, vFile, VERIFIER_AAD_PREFIX + businessId)
            if (verifierObj.optInt("schemaVersion", -1) != SCHEMA_VERSION ||
                verifierObj.optString("businessId") != businessId
            ) {
                return recoveryStatus(mode, savedAssurance, "verifier_corrupted")
            }

            val throttleObj = readWrappedJson(keyId, tFile, THROTTLE_AAD_PREFIX + businessId)
            if (throttleObj.optInt("schemaVersion", -1) != SCHEMA_VERSION ||
                throttleObj.optString("businessId") != businessId
            ) {
                return recoveryStatus(mode, savedAssurance, "throttle_corrupted")
            }

            val hardLocked = throttleObj.optBoolean("hardLocked", false)
            if (hardLocked) {
                return recoveryStatus(mode, savedAssurance, throttleObj.optString("recoveryReason", "corruption_detected"))
            }

            val failedAttempts = throttleObj.optInt("failedAttempts", 0).coerceAtLeast(0)
            var remaining = throttleObj.optLong("remainingLockoutMs", 0L).coerceIn(0L, MAX_LOCKOUT_MS)
            val lastElapsed = throttleObj.optLong("lastElapsedRealtimeMs", nowElapsed)
            val lastBoot = throttleObj.optInt("lastBootCount", -1)
            val lastWall = throttleObj.optLong("lastWallClockMs", nowWall)
            val prevRollback = throttleObj.optBoolean("clockRollbackDetected", false)
            val rollbackDetected = prevRollback || (nowWall < lastWall)

            val sameBoot = nowBoot != -1 && nowBoot == lastBoot && nowElapsed >= lastElapsed
            if (remaining > 0L && sameBoot) {
                val delta = nowElapsed - lastElapsed
                remaining = (remaining - delta).coerceAtLeast(0L)
            }
            // Offline reboot / missing BOOT_COUNT / clock jump backward: fail closed (do not shorten remaining lockout)

            val persistedThrottle = JSONObject().apply {
                put("schemaVersion", SCHEMA_VERSION)
                put("businessId", businessId)
                put("failedAttempts", failedAttempts)
                put("remainingLockoutMs", remaining)
                put("lastElapsedRealtimeMs", nowElapsed)
                put("lastBootCount", nowBoot)
                put("lastWallClockMs", maxOf(nowWall, lastWall))
                put("clockRollbackDetected", rollbackDetected)
                put("hardLocked", false)
            }
            writeWrappedJson(keyId, tFile, throttleTmpFile(scope), THROTTLE_AAD_PREFIX + businessId, persistedThrottle)

            val lockState = if (remaining > 0L) LockState.TEMPORARILY_LOCKED else LockState.LOCKED
            StatusResult(
                state = lockState,
                configured = true,
                mode = verifierObj.optString("mode", mode ?: "pin"),
                assuranceLevel = verifierObj.optString("assuranceLevel", savedAssurance),
                failedAttempts = failedAttempts,
                remainingLockoutMs = remaining,
                recoveryReason = null,
                updatedAtMs = verifierObj.optLong("updatedAtMs", 0L),
                clockRollbackDetected = rollbackDetected,
            )
        } catch (_: KeyPermanentlyInvalidatedException) {
            recoveryStatus(mode, savedAssurance, "keystore_invalidated")
        } catch (_: AEADBadTagException) {
            recoveryStatus(mode, savedAssurance, "record_tampered")
        } catch (_: GeneralSecurityException) {
            recoveryStatus(mode, savedAssurance, "keystore_error")
        } catch (_: Exception) {
            recoveryStatus(mode, savedAssurance, "record_corrupted")
        }
    }

    private fun recoveryStatus(mode: String?, assurance: String, reason: String): StatusResult {
        return StatusResult(
            state = LockState.RECOVERY_REQUIRED,
            configured = true,
            mode = mode,
            assuranceLevel = assurance,
            failedAttempts = 10,
            remainingLockoutMs = MAX_LOCKOUT_MS,
            recoveryReason = reason,
            updatedAtMs = 0L,
            clockRollbackDetected = false,
        )
    }

    private fun readWrappedJson(keyId: String, file: File, aad: String): JSONObject {
        val raw = file.readBytes()
        require(raw.size >= 13) { "Truncated security blob." }
        val iv = raw.copyOfRange(0, 12)
        val ciphertext = raw.copyOfRange(12, raw.size)
        val plaintext = PosKeystoreManager.unwrapBytes(
            keyId = keyId,
            blob = PosKeystoreManager.WrappedBlob(iv, ciphertext),
            aad = aad.toByteArray(StandardCharsets.UTF_8),
        )
        return try {
            JSONObject(String(plaintext, StandardCharsets.UTF_8))
        } finally {
            Arrays.fill(plaintext, 0.toByte())
        }
    }

    private fun writeWrappedJson(keyId: String, target: File, tmp: File, aad: String, payload: JSONObject) {
        val plaintext = payload.toString().toByteArray(StandardCharsets.UTF_8)
        try {
            val wrapped = PosKeystoreManager.wrapBytes(
                keyId = keyId,
                plaintext = plaintext,
                aad = aad.toByteArray(StandardCharsets.UTF_8),
            )
            atomicWrite(target, tmp, wrapped.iv + wrapped.ciphertext)
        } finally {
            Arrays.fill(plaintext, 0.toByte())
        }
    }

    /**
     * Configures or replaces the local POS credential for a specific business.
     * Caller (WebView/native UI) must enforce credential strength & Owner permission.
     */
    fun configureCredential(rawBusinessId: String, mode: String, credentialUtf8: ByteArray): StatusResult {
        val businessId = sanitizeBusinessId(rawBusinessId)
        require(mode == "pin" || mode == "passphrase") { "Invalid credential mode." }
        require(credentialUtf8.size in 8..512) { "Credential length out of bounds." }

        val scope = scopeHash(businessId)
        val keyId = keyIdFor(scope)
        val salt = ByteArray(SALT_BYTES)
        secureRandom.nextBytes(salt)
        val derived = derivePbkdf2Sha256(credentialUtf8, salt, PBKDF2_ITERATIONS, DERIVED_KEY_BYTES)
        try {
            val keysetHandle = PosKeystoreManager.generateWrappingKeyOnly(context, keyId, preferStrongBox = true)
            val assurance = keysetHandle.wireName
            val now = System.currentTimeMillis()
            val verifierObj = JSONObject().apply {
                put("schemaVersion", SCHEMA_VERSION)
                put("businessId", businessId)
                put("algorithm", "PBKDF2-HMAC-SHA256")
                put("iterations", PBKDF2_ITERATIONS)
                put("mode", mode)
                put("assuranceLevel", assurance)
                put("saltB64", Base64.encodeToString(salt, Base64.NO_WRAP))
                put("hashB64", Base64.encodeToString(derived, Base64.NO_WRAP))
                put("updatedAtMs", now)
            }
            val throttleObj = JSONObject().apply {
                put("schemaVersion", SCHEMA_VERSION)
                put("businessId", businessId)
                put("failedAttempts", 0)
                put("remainingLockoutMs", 0L)
                put("lastElapsedRealtimeMs", SystemClock.elapsedRealtime())
                put("lastBootCount", currentBootCount())
                put("lastWallClockMs", now)
                put("clockRollbackDetected", false)
                put("hardLocked", false)
            }

            writeWrappedJson(keyId, verifierFile(scope), verifierTmpFile(scope), VERIFIER_AAD_PREFIX + businessId, verifierObj)
            writeWrappedJson(keyId, throttleFile(scope), throttleTmpFile(scope), THROTTLE_AAD_PREFIX + businessId, throttleObj)

            prefs().edit()
                .putBoolean(prefConfiguredKey(scope), true)
                .putString(prefKeyIdKey(scope), keyId)
                .putString(prefModeKey(scope), mode)
                .putString(prefAssuranceKey(scope), assurance)
                .apply()

            return getStatus(businessId)
        } finally {
            Arrays.fill(salt, 0.toByte())
            Arrays.fill(derived, 0.toByte())
        }
    }

    /**
     * Verifies a candidate credential in native code with constant-time comparison
     * and persistent progressive lockout.
     */
    fun verifyCredential(rawBusinessId: String, credentialUtf8: ByteArray): VerifyResult {
        val businessId = sanitizeBusinessId(rawBusinessId)
        val status = getStatus(businessId)
        if (status.state == LockState.NOT_CONFIGURED) {
            return VerifyResult(false, status, "POS lock is not configured for this workspace.")
        }
        if (status.state == LockState.RECOVERY_REQUIRED) {
            return VerifyResult(false, status, "POS lock needs Owner recovery before unlocking.")
        }
        if (status.state == LockState.TEMPORARILY_LOCKED) {
            return VerifyResult(false, status, "Too many attempts. Wait before trying again.")
        }

        val scope = scopeHash(businessId)
        val keyId = prefs().getString(prefKeyIdKey(scope), null)
            ?: return VerifyResult(false, recoveryStatus(status.mode, status.assuranceLevel, "key_missing"), "POS lock needs Owner recovery.")

        var salt: ByteArray? = null
        var expectedHash: ByteArray? = null
        var computedHash: ByteArray? = null
        return try {
            val verifierObj = readWrappedJson(keyId, verifierFile(scope), VERIFIER_AAD_PREFIX + businessId)
            val iterations = verifierObj.optInt("iterations", PBKDF2_ITERATIONS).coerceAtLeast(100_000)
            salt = Base64.decode(verifierObj.getString("saltB64"), Base64.NO_WRAP)
            expectedHash = Base64.decode(verifierObj.getString("hashB64"), Base64.NO_WRAP)
            computedHash = derivePbkdf2Sha256(credentialUtf8, salt, iterations, expectedHash.size)

            val matched = constantTimeEquals(computedHash, expectedHash)
            val nowElapsed = SystemClock.elapsedRealtime()
            val nowBoot = currentBootCount()
            val nowWall = System.currentTimeMillis()

            if (matched) {
                val resetThrottle = JSONObject().apply {
                    put("schemaVersion", SCHEMA_VERSION)
                    put("businessId", businessId)
                    put("failedAttempts", 0)
                    put("remainingLockoutMs", 0L)
                    put("lastElapsedRealtimeMs", nowElapsed)
                    put("lastBootCount", nowBoot)
                    put("lastWallClockMs", maxOf(nowWall, status.updatedAtMs))
                    put("clockRollbackDetected", false)
                    put("hardLocked", false)
                }
                writeWrappedJson(keyId, throttleFile(scope), throttleTmpFile(scope), THROTTLE_AAD_PREFIX + businessId, resetThrottle)
                val updated = getStatus(businessId)
                VerifyResult(true, updated, "Unlocked.")
            } else {
                val nextFailures = (status.failedAttempts + 1).coerceAtMost(1000)
                val penalty = computeProgressiveLockoutMs(nextFailures).coerceAtMost(MAX_LOCKOUT_MS)
                val nextRemaining = maxOf(status.remainingLockoutMs, penalty)
                val updatedThrottle = JSONObject().apply {
                    put("schemaVersion", SCHEMA_VERSION)
                    put("businessId", businessId)
                    put("failedAttempts", nextFailures)
                    put("remainingLockoutMs", nextRemaining)
                    put("lastElapsedRealtimeMs", nowElapsed)
                    put("lastBootCount", nowBoot)
                    put("lastWallClockMs", nowWall)
                    put("clockRollbackDetected", status.clockRollbackDetected)
                    put("hardLocked", false)
                }
                writeWrappedJson(keyId, throttleFile(scope), throttleTmpFile(scope), THROTTLE_AAD_PREFIX + businessId, updatedThrottle)
                val updated = getStatus(businessId)
                val msg = if (updated.state == LockState.TEMPORARILY_LOCKED) {
                    "Incorrect credential. Locked temporarily."
                } else {
                    val left = maxOf(0, 5 - nextFailures)
                    if (left > 0) "Incorrect credential. $left attempt(s) before temporary lockout." else "Incorrect credential."
                }
                VerifyResult(false, updated, msg)
            }
        } catch (_: KeyPermanentlyInvalidatedException) {
            val rec = recoveryStatus(status.mode, status.assuranceLevel, "keystore_invalidated")
            VerifyResult(false, rec, "Device security key changed. Owner recovery is required.")
        } catch (_: Exception) {
            val rec = recoveryStatus(status.mode, status.assuranceLevel, "record_corrupted")
            VerifyResult(false, rec, "POS security data could not be read. Owner recovery is required.")
        } finally {
            salt?.let { Arrays.fill(it, 0.toByte()) }
            expectedHash?.let { Arrays.fill(it, 0.toByte()) }
            computedHash?.let { Arrays.fill(it, 0.toByte()) }
        }
    }

    /**
     * Removes the business-scoped local POS credential vault.
     * Used ONLY for authenticated Owner recovery or after verifying the current credential.
     */
    fun resetBusinessVault(rawBusinessId: String): StatusResult {
        val businessId = sanitizeBusinessId(rawBusinessId)
        val scope = scopeHash(businessId)
        val keyId = keyIdFor(scope)
        verifierFile(scope).takeIf { it.exists() }?.delete()
        verifierTmpFile(scope).takeIf { it.exists() }?.delete()
        throttleFile(scope).takeIf { it.exists() }?.delete()
        throttleTmpFile(scope).takeIf { it.exists() }?.delete()
        try {
            PosKeystoreManager.deleteKeyset(keyId)
        } catch (_: Exception) {
            // Key may already be invalidated or missing
        }
        prefs().edit()
            .remove(prefConfiguredKey(scope))
            .remove(prefKeyIdKey(scope))
            .remove(prefModeKey(scope))
            .remove(prefAssuranceKey(scope))
            .apply()
        return getStatus(businessId)
    }
}
