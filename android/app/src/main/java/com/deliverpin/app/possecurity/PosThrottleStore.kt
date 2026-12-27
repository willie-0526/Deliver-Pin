package com.deliverpin.app.possecurity

import android.content.Context
import android.os.SystemClock
import android.provider.Settings
import android.security.keystore.KeyPermanentlyInvalidatedException
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.security.GeneralSecurityException
import javax.crypto.AEADBadTagException

/**
 * DeliverPin POS Escape PIN — Phase A Local Encrypted Throttle & Corruption Recovery
 *
 * SCOPE & HONEST LIMITATIONS (Phase A — Starter Tier project `spring-shuttle-94flp`):
 * - Uses atomic write (`tmp -> fsync -> rename`) inside `noBackupFilesDir/pos_security/`.
 * - Encrypts state with non-exportable Android Keystore `AES-256-GCM` key + AAD.
 * - Missing, corrupted, or undecryptable throttle state while enrolled NEVER resets
 *   failedAttempts to 0; it transitions to [ThrottleStatus.HARD_LOCKED_REAUTH_REQUIRED].
 * - Lost/invalidated Keystore key while enrolled transitions to [ThrottleStatus.UNENROLLED_KEY_LOST].
 * - Progressive lockout ladder is capped at 24 hours max continuous local lockout.
 * - Authenticated remote lockout clearing is DEFERRED TO PHASE B (throws if invoked).
 * - Note: Container has no javac/kotlinc/gradle; static review only — NOT COMPILED.
 */
class PosThrottleStore(private val context: Context) {

    companion object {
        const val SCHEMA_VERSION = 1
        const val MAX_LOCKOUT_MS: Long = 24L * 60L * 60L * 1000L // 24 hours
        private const val PREFS_NAME = "deliverpin_pos_sec_meta"
        private const val KEY_ENROLLED = "enrolled"
        private const val KEY_ACTIVE_KEY_ID = "active_key_id"
        private const val THROTTLE_DIR = "pos_security"
        private const val THROTTLE_FILE = "pos_throttle_v1.bin"
        private const val THROTTLE_TMP_FILE = "pos_throttle_v1.bin.tmp"
        private val AAD_BYTES = "DP-POS-THROTTLE-v1".toByteArray(StandardCharsets.UTF_8)

        fun computeProgressiveLockoutMs(failedAttempts: Int): Long {
            return when {
                failedAttempts < 5 -> 0L
                failedAttempts == 5 -> 60_000L                // 1 min
                failedAttempts == 6 -> 5L * 60_000L           // 5 min
                failedAttempts == 7 -> 15L * 60_000L          // 15 min
                failedAttempts == 8 -> 60L * 60_000L          // 1 hr
                failedAttempts == 9 -> 6L * 60L * 60_000L     // 6 hr
                else -> MAX_LOCKOUT_MS                        // 24 hr cap
            }
        }
    }

    enum class ThrottleStatus {
        OK,
        LOCKED_OUT,
        HARD_LOCKED_REAUTH_REQUIRED,
        UNENROLLED_KEY_LOST,
        UNENROLLED,
    }

    data class ThrottleSnapshot(
        val schemaVersion: Int,
        val failedAttempts: Int,
        val remainingLockoutMs: Long,
        val lastElapsedRealtimeMs: Long,
        val lastBootCount: Int,
        val lastWallClockMs: Long,
        val lastVerifiedServerTimeMs: Long,
        val lockoutActive: Boolean,
        val clockRollbackDetected: Boolean,
        val status: ThrottleStatus,
    )

    private fun securityDir(): File = File(context.noBackupFilesDir, THROTTLE_DIR).apply {
        if (!exists()) mkdirs()
    }

    private fun throttleFile(): File = File(securityDir(), THROTTLE_FILE)
    private fun throttleTempFile(): File = File(securityDir(), THROTTLE_TMP_FILE)

    private fun prefs() = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun currentBootCount(): Int {
        return try {
            Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1)
        } catch (_: Exception) {
            -1
        }
    }

    private fun emptyUnlocked(nowElapsed: Long, nowBoot: Int, nowWall: Long): ThrottleSnapshot {
        return ThrottleSnapshot(
            schemaVersion = SCHEMA_VERSION,
            failedAttempts = 0,
            remainingLockoutMs = 0L,
            lastElapsedRealtimeMs = nowElapsed,
            lastBootCount = nowBoot,
            lastWallClockMs = nowWall,
            lastVerifiedServerTimeMs = 0L,
            lockoutActive = false,
            clockRollbackDetected = false,
            status = ThrottleStatus.OK,
        )
    }

    private fun hardLocked(nowElapsed: Long, nowBoot: Int, nowWall: Long): ThrottleSnapshot {
        return ThrottleSnapshot(
            schemaVersion = SCHEMA_VERSION,
            failedAttempts = 10,
            remainingLockoutMs = MAX_LOCKOUT_MS,
            lastElapsedRealtimeMs = nowElapsed,
            lastBootCount = nowBoot,
            lastWallClockMs = nowWall,
            lastVerifiedServerTimeMs = 0L,
            lockoutActive = true,
            clockRollbackDetected = false,
            status = ThrottleStatus.HARD_LOCKED_REAUTH_REQUIRED,
        )
    }

    /**
     * Loads and advances monotonic lockout state.
     * Distinguishes clean UNENROLLED, missing/corrupted throttle file while enrolled
     * (`HARD_LOCKED_REAUTH_REQUIRED`), and lost Keystore key (`UNENROLLED_KEY_LOST`).
     */
    fun loadState(verifiedServerNowMs: Long? = null): ThrottleSnapshot {
        val nowElapsed = SystemClock.elapsedRealtime()
        val nowBoot = currentBootCount()
        val nowWall = System.currentTimeMillis()

        val p = prefs()
        val enrolled = p.getBoolean(KEY_ENROLLED, false)
        val keyId = p.getString(KEY_ACTIVE_KEY_ID, null)

        // Clean up any leftover partial write temp file from an interrupted prior write
        throttleTempFile().takeIf { it.exists() }?.delete()

        if (!enrolled || keyId.isNullOrBlank()) {
            return emptyUnlocked(nowElapsed, nowBoot, nowWall).copy(status = ThrottleStatus.UNENROLLED)
        }

        if (!PosKeystoreManager.hasWrapKey(keyId)) {
            return hardLocked(nowElapsed, nowBoot, nowWall).copy(status = ThrottleStatus.UNENROLLED_KEY_LOST)
        }

        val file = throttleFile()
        if (!file.exists()) {
            // Device claims enrolled and Keystore key exists, yet counter file disappeared!
            // Fail closed — deleting the throttle file must NEVER reset failedAttempts to 0.
            return hardLocked(nowElapsed, nowBoot, nowWall)
        }

        return try {
            val raw = file.readBytes()
            if (raw.size < 13) return hardLocked(nowElapsed, nowBoot, nowWall)
            val iv = raw.copyOfRange(0, 12)
            val ciphertext = raw.copyOfRange(12, raw.size)
            val plaintext = PosKeystoreManager.unwrapBytes(
                keyId = keyId,
                blob = PosKeystoreManager.WrappedBlob(iv, ciphertext),
                aad = AAD_BYTES,
            )
            val json = JSONObject(String(plaintext, StandardCharsets.UTF_8))
            if (json.optInt("schemaVersion", -1) != SCHEMA_VERSION) {
                return hardLocked(nowElapsed, nowBoot, nowWall)
            }

            val loaded = ThrottleSnapshot(
                schemaVersion = SCHEMA_VERSION,
                failedAttempts = json.getInt("failedAttempts").coerceAtLeast(0),
                remainingLockoutMs = json.getLong("remainingLockoutMs").coerceIn(0L, MAX_LOCKOUT_MS),
                lastElapsedRealtimeMs = json.getLong("lastElapsedRealtimeMs"),
                lastBootCount = json.getInt("lastBootCount"),
                lastWallClockMs = json.getLong("lastWallClockMs"),
                lastVerifiedServerTimeMs = json.getLong("lastVerifiedServerTimeMs"),
                lockoutActive = json.getBoolean("lockoutActive"),
                clockRollbackDetected = json.optBoolean("clockRollbackDetected", false),
                status = ThrottleStatus.valueOf(json.optString("status", ThrottleStatus.OK.name)),
            )

            if (loaded.status == ThrottleStatus.HARD_LOCKED_REAUTH_REQUIRED) {
                return loaded.copy(lockoutActive = true, lastElapsedRealtimeMs = nowElapsed, lastBootCount = nowBoot, lastWallClockMs = maxOf(nowWall, loaded.lastWallClockMs))
            }

            advanceClock(loaded, nowElapsed, nowBoot, nowWall, verifiedServerNowMs)
        } catch (_: KeyPermanentlyInvalidatedException) {
            hardLocked(nowElapsed, nowBoot, nowWall).copy(status = ThrottleStatus.UNENROLLED_KEY_LOST)
        } catch (_: AEADBadTagException) {
            hardLocked(nowElapsed, nowBoot, nowWall)
        } catch (_: GeneralSecurityException) {
            hardLocked(nowElapsed, nowBoot, nowWall)
        } catch (_: Exception) {
            hardLocked(nowElapsed, nowBoot, nowWall)
        }
    }

    private fun advanceClock(
        prev: ThrottleSnapshot,
        nowElapsed: Long,
        nowBoot: Int,
        nowWall: Long,
        verifiedServerNowMs: Long?,
    ): ThrottleSnapshot {
        val rollback = nowWall < prev.lastWallClockMs
        var remaining = prev.remainingLockoutMs
        var latestServerTime = prev.lastVerifiedServerTimeMs

        val sameBoot = nowBoot != -1 &&
            nowBoot == prev.lastBootCount &&
            nowElapsed >= prev.lastElapsedRealtimeMs

        if (remaining > 0L) {
            if (sameBoot) {
                val delta = nowElapsed - prev.lastElapsedRealtimeMs
                remaining = (remaining - delta).coerceAtLeast(0L)
            } else if (verifiedServerNowMs != null && verifiedServerNowMs > prev.lastVerifiedServerTimeMs && prev.lastVerifiedServerTimeMs > 0L) {
                val delta = verifiedServerNowMs - prev.lastVerifiedServerTimeMs
                remaining = (remaining - delta).coerceAtLeast(0L)
            }
            // Offline reboot / unknown BOOT_COUNT / elapsed jump backward:
            // FAIL CLOSED — do not shorten remainingLockoutMs!
        }

        if (verifiedServerNowMs != null && verifiedServerNowMs > latestServerTime) {
            latestServerTime = verifiedServerNowMs
        }

        val active = remaining > 0L
        return prev.copy(
            remainingLockoutMs = remaining,
            lastElapsedRealtimeMs = nowElapsed,
            lastBootCount = nowBoot,
            lastWallClockMs = maxOf(nowWall, prev.lastWallClockMs),
            lastVerifiedServerTimeMs = latestServerTime,
            lockoutActive = active,
            clockRollbackDetected = prev.clockRollbackDetected || rollback,
            status = if (active) ThrottleStatus.LOCKED_OUT else ThrottleStatus.OK,
        )
    }

    fun recordFailedAttempt(keyId: String, current: ThrottleSnapshot): ThrottleSnapshot {
        if (current.status == ThrottleStatus.HARD_LOCKED_REAUTH_REQUIRED ||
            current.status == ThrottleStatus.UNENROLLED_KEY_LOST ||
            current.status == ThrottleStatus.UNENROLLED
        ) {
            return current
        }
        val nextFailures = (current.failedAttempts + 1).coerceAtMost(1000)
        val penalty = computeProgressiveLockoutMs(nextFailures).coerceAtMost(MAX_LOCKOUT_MS)
        val nextRemaining = maxOf(current.remainingLockoutMs, penalty)
        val updated = current.copy(
            failedAttempts = nextFailures,
            remainingLockoutMs = nextRemaining,
            lockoutActive = nextRemaining > 0L,
            status = if (nextRemaining > 0L) ThrottleStatus.LOCKED_OUT else ThrottleStatus.OK,
        )
        persistAtomic(keyId, updated)
        return updated
    }

    /**
     * Atomic write-to-temp -> fsync -> rename so crashes/power-loss never leave truncated data.
     */
    fun persistAtomic(keyId: String, snapshot: ThrottleSnapshot) {
        val json = JSONObject().apply {
            put("schemaVersion", SCHEMA_VERSION)
            put("failedAttempts", snapshot.failedAttempts)
            put("remainingLockoutMs", snapshot.remainingLockoutMs.coerceIn(0L, MAX_LOCKOUT_MS))
            put("lastElapsedRealtimeMs", snapshot.lastElapsedRealtimeMs)
            put("lastBootCount", snapshot.lastBootCount)
            put("lastWallClockMs", snapshot.lastWallClockMs)
            put("lastVerifiedServerTimeMs", snapshot.lastVerifiedServerTimeMs)
            put("lockoutActive", snapshot.lockoutActive)
            put("clockRollbackDetected", snapshot.clockRollbackDetected)
            put("status", snapshot.status.name)
        }
        val plaintext = json.toString().toByteArray(StandardCharsets.UTF_8)
        val wrapped = PosKeystoreManager.wrapBytes(keyId, plaintext, AAD_BYTES)
        val combined = wrapped.iv + wrapped.ciphertext

        val tmp = throttleTempFile()
        FileOutputStream(tmp).use { fos ->
            fos.write(combined)
            fos.flush()
            fos.fd.sync()
        }
        val target = throttleFile()
        if (!tmp.renameTo(target)) {
            if (target.exists() && !target.delete()) {
                tmp.delete()
                throw IllegalStateException("Unable to replace throttle state atomically.")
            }
            if (!tmp.renameTo(target)) {
                tmp.delete()
                throw IllegalStateException("Atomic rename of throttle state failed.")
            }
        }
    }

    /**
     * Explicitly inactive in Phase A: authenticated Owner remote clear requires Phase B backend
     * (`spring-shuttle-94flp` upgrade with IAM, `firebase-admin`, and KMS signing).
     */
    fun applyVerifiedRemoteClear(@Suppress("UNUSED_PARAMETER") signedClearToken: ByteArray): Nothing {
        throw UnsupportedOperationException(
            "Remote lockout clearing is deferred to Phase B (requires upgraded user-managed GCP project)."
        )
    }
}
