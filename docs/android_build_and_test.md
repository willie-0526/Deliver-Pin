# DeliverPin Android Build & Verification Guide

> **Container status:** This environment has `node`, `npm`, and `firebase-cli` (15.39.0), but does **NOT** have `java`, `javac`, `gradle`, `adb`, or the Android SDK. Therefore Kotlin compilation, APK signing, emulator runs, and physical-device testing must be executed locally.

## 1. Required Local Toolchain
- **JDK 17** (Eclipse Temurin or Android Studio bundled JBR)
- **Android SDK 35** (`compileSdk = 35`, `targetSdk = 35`, `minSdk = 24`)
- **Android Build-Tools 35.x** & **Platform-Tools (`adb`)**
- **Gradle Wrapper** / **Android Studio** (Koala or newer)
- Node.js 20+ and npm

## 2. Build the Web Bundle & Sync Android Project
```bash
npm install
npm run build
# If using Capacitor CLI locally:
npx cap sync android
```

## 3. Build & Install Debug APK
```bash
cd android
./gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```
*(For release signing, supply `keystore.properties` or `ANDROID_KEYSTORE_*` env vars — never commit signing secrets.)*

## 4. Device Verification Checklist
1. **POS Local Security (`PosLocalAccessManager.kt` + `SecurePinKeypadDialog.kt`):**
   - Set up an 8+ digit PIN and passphrase in Settings → POS Mode Settings.
   - Verify runtime-reported assurance tier (`StrongBox` / `TEE` / `software_only`).
   - Test wrong attempts × 5 → progressive lockout (1 min, 5 min, 15 min, 1 hr, 6 hr, 24 hr cap).
   - Background app / lock screen / force-stop & reopen / reboot device → verify lock & lockout persist.
   - Test `Use Android Secure Keypad` opens native `FLAG_SECURE` dialog (screenshots blocked in recents).
   - Verify Owner reset clears only that business's local lock and Staff/Rider accounts are blocked.
2. **WhatsApp Intent Targeting:**
   - Install `com.whatsapp` and/or `com.whatsapp.w4b` on Android 11+ (API 30+).
   - Confirm `<queries>` allows `getPackageInfo` detection without `NameNotFoundException`.
   - Test Standard WhatsApp, WhatsApp Business, `Ask every time`, and fallback when one app is absent.
   - Confirm URL allowlist blocks non-`wa.me` / non-`api.whatsapp.com` URLs and never sends silently.
3. **Android Hardware Back Button:**
   - Verify Back closes modals → nested Account/Settings/Deliveries views → exits POS (or prompts if cart has items / lock screen is active) → shows root Exit DeliverPin sheet.
   - Confirm Back does **NOT** dismiss an active POS `LOCKED` / `TEMPORARILY_LOCKED` / `RECOVERY_REQUIRED` screen.
4. **Offline & Upload Reliability:**
   - Turn on Airplane Mode, create customer/product/POS sale, restart app → verify records persist.
   - Reconnect → verify pending items upload automatically without duplicate immutable ledger errors.
5. **Firebase Rules Emulator (requires local JDK 17+):**
   ```bash
   firebase emulators:exec --only firestore "npx tsx tests/verify_sync_permissions.ts"
   ```

## 5. WhatsApp Integration Notes (Free vs Paid Meta Cloud API)
- **Zero-cost device handoff (active now):** Uses `https://wa.me/` / `https://api.whatsapp.com/` targeted intents (`com.whatsapp`, `com.whatsapp.w4b`). User reviews and taps Send manually inside WhatsApp. No Meta credentials, webhooks, or per-message billing required.
- **Official WhatsApp Business Platform (optional, requires Meta setup):** `server.ts` / `server-whatsapp-store.ts` / `server-whatsapp-webhook.ts` support multi-tenant BYO credentials and Embedded Signup, encrypted at rest with `WHATSAPP_TOKEN_ENCRYPTION_KEY`. Requires `META_APP_ID`, `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`, and a public HTTPS webhook endpoint. Not required for zero-billing operation.
