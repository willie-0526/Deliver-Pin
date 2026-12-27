package com.deliverpin.app.possecurity

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.GeneralSecurityException
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.MGF1ParameterSpec
import java.security.spec.RSAKeyGenParameterSpec
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource

/**
 * DeliverPin POS Escape PIN — Phase A Local Android Keystore Primitives
 *
 * SCOPE & HONEST LIMITATIONS (Phase A — Starter Tier project `spring-shuttle-94flp`):
 * - Local-only cryptographic primitives (minSdk 24, targetSdk 35).
 * - NOT wired to enrollment, remote revocation, envelope fetch, or server PIN verification
 *   (all deferred to Phase B pending user-managed GCP IAM & Cloud KMS).
 * - NEVER claim hardware-backed security without inspecting [EffectiveKeySecurityResult].
 * - Note: This container has no javac/kotlinc/gradle toolchain; static review only — NOT COMPILED.
 */
object PosKeystoreManager {

    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    private const val SIGN_PREFIX = "dp_pos_sign_"
    private const val AGREE_PREFIX = "dp_pos_agree_"
    private const val WRAP_PREFIX = "dp_pos_wrap_"

    private const val GCM_TAG_LENGTH_BITS = 128
    private const val GCM_IV_LENGTH_BYTES = 12

    enum class SecurityLevel(val rank: Int, val wireName: String) {
        UNKNOWN_UNVERIFIED(0, "unknown_unverified"),
        SOFTWARE_ONLY(1, "software_only"),
        TEE(2, "tee"),
        STRONGBOX(3, "strongbox");

        companion object {
            fun lowestOf(levels: List<SecurityLevel>): SecurityLevel {
                return levels.minByOrNull { it.rank } ?: UNKNOWN_UNVERIFIED
            }
        }
    }

    enum class EncAlgorithm(val wireName: String) {
        ECDH_P256("ECDH-P256"),
        RSA_OAEP_256("RSA-OAEP-256"),
    }

    data class KeysetHandle(
        val keyId: String,
        val deviceId: String,
        val encAlg: EncAlgorithm,
        val ecdsaSpkiDer: ByteArray,
        val encSpkiDer: ByteArray,
        val signLevel: SecurityLevel,
        val encLevel: SecurityLevel,
        val wrapLevel: SecurityLevel,
        val effectiveLevel: SecurityLevel,
    )

    data class WrappedBlob(
        val iv: ByteArray,
        val ciphertext: ByteArray,
    )

    private fun openKeyStore(): KeyStore {
        return KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
    }

    fun hasStrongBoxFeature(context: Context): Boolean {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
            context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
    }

    /**
     * Generates a fresh non-exportable 3-key POS device keyset inside AndroidKeyStore.
     * - Sets `setUserAuthenticationRequired(false)` and disables biometric invalidation so
     *   shared shop terminals keep operating offline after Owner biometric changes.
     * - API 31+: generates `ECDH P-256` (`PURPOSE_AGREE_KEY`).
     * - API 24–30: generates `RSA-OAEP-256` (3072-bit preferred, 2048-bit fallback if requested/needed).
     * - Always measures runtime [SecurityLevel] via [KeyInfo] — never assumes hardware-backed.
     */
    fun generateDeviceKeyset(
        context: Context,
        keyId: String,
        preferStrongBox: Boolean = true,
        rsaBitsOnLegacyApi: Int = 3072,
    ): KeysetHandle {
        require(Regex("^[A-Za-z0-9_-]{8,64}$").matches(keyId)) { "Invalid keyId format." }

        val useStrongBox = preferStrongBox && hasStrongBoxFeature(context)

        val signPair = generateSigningKey(SIGN_PREFIX + keyId, useStrongBox)
        val (encAlg, encPair) = generateEncryptionOrAgreementKey(
            AGREE_PREFIX + keyId,
            useStrongBox,
            rsaBitsOnLegacyApi,
        )
        val wrapKey = generateWrappingKey(WRAP_PREFIX + keyId, useStrongBox)

        val signLevel = inspectPrivateKeySecurityLevel(signPair.private)
        val encLevel = inspectPrivateKeySecurityLevel(encPair.private)
        val wrapLevel = inspectSecretKeySecurityLevel(wrapKey)
        val effective = SecurityLevel.lowestOf(listOf(signLevel, encLevel, wrapLevel))

        val ecdsaSpki = signPair.public.encoded
        val encSpki = encPair.public.encoded
        val deviceId = deriveDeviceIdFromSpki(ecdsaSpki)

        return KeysetHandle(
            keyId = keyId,
            deviceId = deviceId,
            encAlg = encAlg,
            ecdsaSpkiDer = ecdsaSpki,
            encSpkiDer = encSpki,
            signLevel = signLevel,
            encLevel = encLevel,
            wrapLevel = wrapLevel,
            effectiveLevel = effective,
        )
    }

    private fun generateSigningKey(alias: String, tryStrongBox: Boolean): KeyPair {
        val builder = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setUserAuthenticationRequired(false)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            builder.setInvalidatedByBiometricEnrollment(false)
        }
        return try {
            if (tryStrongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                builder.setIsStrongBoxBacked(true)
            }
            val gen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE_PROVIDER)
            gen.initialize(builder.build())
            gen.generateKeyPair()
        } catch (_: GeneralSecurityException) {
            // Fall back to TEE/default Keystore only when StrongBox fails on OEM hardware.
            // Caller inspects KeyInfo runtime security level and never assumes hardware-backed.
            val fallback = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .setUserAuthenticationRequired(false)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                fallback.setInvalidatedByBiometricEnrollment(false)
            }
            val gen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE_PROVIDER)
            gen.initialize(fallback.build())
            gen.generateKeyPair()
        }
    }

    private fun generateEncryptionOrAgreementKey(
        alias: String,
        tryStrongBox: Boolean,
        rsaBits: Int,
    ): Pair<EncAlgorithm, KeyPair> {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val generateEcdh: (Boolean) -> KeyPair = { useSb ->
                val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_AGREE_KEY)
                    .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                    .setUserAuthenticationRequired(false)
                    .setInvalidatedByBiometricEnrollment(false)
                if (useSb) spec.setIsStrongBoxBacked(true)
                val gen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE_PROVIDER)
                gen.initialize(spec.build())
                gen.generateKeyPair()
            }
            val pair = try {
                generateEcdh(tryStrongBox)
            } catch (_: GeneralSecurityException) {
                generateEcdh(false)
            }
            return EncAlgorithm.ECDH_P256 to pair
        }

        // API 24–30: native ECDH PURPOSE_AGREE_KEY does not exist; use hardware-resident RSA-OAEP-256.
        val validBits = if (rsaBits == 3072 || rsaBits == 2048) rsaBits else 2048
        val generateRsa: (Int, Boolean) -> KeyPair = { bits, useSb ->
            val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_DECRYPT)
                .setAlgorithmParameterSpec(RSAKeyGenParameterSpec(bits, RSAKeyGenParameterSpec.F4))
                .setDigests(KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA1)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_RSA_OAEP)
                .setUserAuthenticationRequired(false)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                spec.setInvalidatedByBiometricEnrollment(false)
            }
            if (useSb && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                spec.setIsStrongBoxBacked(true)
            }
            val gen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, KEYSTORE_PROVIDER)
            gen.initialize(spec.build())
            gen.generateKeyPair()
        }

        val pair = try {
            generateRsa(validBits, tryStrongBox)
        } catch (_: GeneralSecurityException) {
            try {
                generateRsa(validBits, false)
            } catch (_: GeneralSecurityException) {
                generateRsa(2048, false)
            }
        }
        return EncAlgorithm.RSA_OAEP_256 to pair
    }

    private fun generateWrappingKey(alias: String, tryStrongBox: Boolean): SecretKey {
        val generateAes: (Boolean) -> SecretKey = { useSb ->
            val spec = KeyGenParameterSpec.Builder(
                alias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(false)
                .setRandomizedEncryptionRequired(true)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                spec.setInvalidatedByBiometricEnrollment(false)
            }
            if (useSb && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                spec.setIsStrongBoxBacked(true)
            }
            val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
            gen.init(spec.build())
            gen.generateKey()
        }
        return try {
            generateAes(tryStrongBox)
        } catch (_: GeneralSecurityException) {
            generateAes(false)
        }
    }

    /**
     * Generates (or replaces) a single non-exportable AES-256-GCM wrapping key for
     * device-local POS credential protection, returning its runtime-verified [SecurityLevel].
     */
    fun generateWrappingKeyOnly(
        context: Context,
        keyId: String,
        preferStrongBox: Boolean = true,
    ): SecurityLevel {
        require(Regex("^[A-Za-z0-9_-]{8,64}$").matches(keyId)) { "Invalid keyId format." }
        val alias = WRAP_PREFIX + keyId
        val ks = openKeyStore()
        if (ks.containsAlias(alias)) {
            ks.deleteEntry(alias)
        }
        val useStrongBox = preferStrongBox && hasStrongBoxFeature(context)
        val secretKey = generateWrappingKey(alias, useStrongBox)
        return inspectSecretKeySecurityLevel(secretKey)
    }

    /**
     * Runtime verification of private key hardware backing using KeyInfo.
     * - API 31+: inspects `KeyInfo.securityLevel`.
     * - API 24–30: inspects `KeyInfo.isInsideSecureHardware`.
     */
    fun inspectPrivateKeySecurityLevel(privateKey: PrivateKey): SecurityLevel {
        return try {
            val factory = KeyFactory.getInstance(privateKey.algorithm, KEYSTORE_PROVIDER)
            val keyInfo = factory.getKeySpec(privateKey, KeyInfo::class.java)
            mapKeyInfoToSecurityLevel(keyInfo)
        } catch (_: Exception) {
            SecurityLevel.UNKNOWN_UNVERIFIED
        }
    }

    fun inspectSecretKeySecurityLevel(secretKey: SecretKey): SecurityLevel {
        return try {
            val factory = javax.crypto.SecretKeyFactory.getInstance(secretKey.algorithm, KEYSTORE_PROVIDER)
            val keyInfo = factory.getKeySpec(secretKey, KeyInfo::class.java) as KeyInfo
            mapKeyInfoToSecurityLevel(keyInfo)
        } catch (_: Exception) {
            SecurityLevel.UNKNOWN_UNVERIFIED
        }
    }

    private fun mapKeyInfoToSecurityLevel(keyInfo: KeyInfo): SecurityLevel {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return when (keyInfo.securityLevel) {
                KeyProperties.SECURITY_LEVEL_STRONGBOX -> SecurityLevel.STRONGBOX
                KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT -> SecurityLevel.TEE
                KeyProperties.SECURITY_LEVEL_SOFTWARE -> SecurityLevel.SOFTWARE_ONLY
                else -> SecurityLevel.UNKNOWN_UNVERIFIED
            }
        }
        @Suppress("DEPRECATION")
        return if (keyInfo.isInsideSecureHardware) {
            SecurityLevel.TEE
        } else {
            SecurityLevel.SOFTWARE_ONLY
        }
    }

    fun hasWrapKey(keyId: String): Boolean {
        return try {
            openKeyStore().containsAlias(WRAP_PREFIX + keyId)
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Wraps sensitive bytes with `AES-256-GCM` and caller-supplied AAD.
     * Throws [KeyPermanentlyInvalidatedException] if the Keystore key was lost/invalidated.
     */
    fun wrapBytes(keyId: String, plaintext: ByteArray, aad: ByteArray): WrappedBlob {
        val key = openKeyStore().getKey(WRAP_PREFIX + keyId, null) as? SecretKey
            ?: throw KeyPermanentlyInvalidatedException("POS wrap key missing from AndroidKeyStore.")
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        if (aad.isNotEmpty()) cipher.updateAAD(aad)
        val ciphertext = cipher.doFinal(plaintext)
        return WrappedBlob(iv = cipher.iv, ciphertext = ciphertext)
    }

    /**
     * Unwraps `AES-256-GCM` bytes with AAD binding.
     * Throws [javax.crypto.AEADBadTagException] on tamper/corruption or
     * [KeyPermanentlyInvalidatedException] if the Keystore key is unavailable/invalidated.
     */
    fun unwrapBytes(keyId: String, blob: WrappedBlob, aad: ByteArray): ByteArray {
        require(blob.iv.size == GCM_IV_LENGTH_BYTES) { "Invalid GCM IV length." }
        val key = openKeyStore().getKey(WRAP_PREFIX + keyId, null) as? SecretKey
            ?: throw KeyPermanentlyInvalidatedException("POS wrap key missing from AndroidKeyStore.")
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_LENGTH_BITS, blob.iv))
        if (aad.isNotEmpty()) cipher.updateAAD(aad)
        return cipher.doFinal(blob.ciphertext)
    }

    /**
     * RSA-OAEP-256 decryption helper for API 24–30 envelope unwrapping.
     */
    fun decryptRsaOaep256(keyId: String, ciphertext: ByteArray): ByteArray {
        val key = openKeyStore().getKey(AGREE_PREFIX + keyId, null) as? PrivateKey
            ?: throw KeyPermanentlyInvalidatedException("POS agreement/decryption key missing.")
        val cipher = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding")
        val oaepSpec = OAEPParameterSpec(
            "SHA-256",
            "MGF1",
            MGF1ParameterSpec.SHA1,
            PSource.PSpecified.DEFAULT,
        )
        cipher.init(Cipher.DECRYPT_MODE, key, oaepSpec)
        return cipher.doFinal(ciphertext)
    }

    /**
     * Signs bytes with the non-exportable ECDSA P-256 key and returns raw IEEE P1363 64-byte `r || s`.
     */
    fun signP1363(keyId: String, message: ByteArray): ByteArray {
        val key = openKeyStore().getKey(SIGN_PREFIX + keyId, null) as? PrivateKey
            ?: throw KeyPermanentlyInvalidatedException("POS signing key missing.")
        val sig = Signature.getInstance("SHA256withECDSA")
        sig.initSign(key)
        sig.update(message)
        return derP256SignatureToP1363(sig.sign())
    }

    fun deleteKeyset(keyId: String) {
        val ks = openKeyStore()
        listOf(SIGN_PREFIX + keyId, AGREE_PREFIX + keyId, WRAP_PREFIX + keyId).forEach { alias ->
            if (ks.containsAlias(alias)) ks.deleteEntry(alias)
        }
    }

    /**
     * Self-certifying device ID matching `src/core/posSecurity/transcript.ts`:
     * `"dev_" + base64url(SHA-256(ecdsaSpkiDer))[0..31]`.
     */
    fun deriveDeviceIdFromSpki(ecdsaSpkiDer: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(ecdsaSpkiDer)
        val b64u = Base64.encodeToString(digest, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
        return "dev_${b64u.take(32)}"
    }

    /**
     * Converts ASN.1 DER ECDSA P-256 signature to raw IEEE P1363 64-byte `r || s`.
     */
    fun derP256SignatureToP1363(der: ByteArray): ByteArray {
        var offset = 0
        require(der.size >= 8 && der[offset++].toInt() == 0x30) { "Invalid DER header." }
        val seqLen = der[offset++].toInt() and 0xFF
        require((seqLen and 0x80) == 0 && offset + seqLen == der.size) { "Invalid DER length." }

        fun readInt(): ByteArray {
            require(der[offset++].toInt() == 0x02) { "Invalid DER INTEGER tag." }
            val len = der[offset++].toInt() and 0xFF
            require(len in 1..33 && offset + len <= der.size) { "Invalid DER INTEGER length." }
            var slice = der.copyOfRange(offset, offset + len)
            offset += len
            if (slice.size == 33) {
                require(slice[0].toInt() == 0) { "DER integer overflow." }
                slice = slice.copyOfRange(1, 33)
            }
            val out = ByteArray(32)
            System.arraycopy(slice, 0, out, 32 - slice.size, slice.size)
            return out
        }

        val r = readInt()
        val s = readInt()
        require(offset == der.size) { "Trailing bytes in DER signature." }
        return r + s
    }
}
