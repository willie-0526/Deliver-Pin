# DeliverPin — Standalone Android Build, Offline-First & Test Guide

## 1. Honest Environment Status (Why No APK File Was Emitted Here)

This Google AI Studio workspace runs a **Node.js 22 / npm container only**. Verification executed in this environment confirmed:
- `java`: **not found**
- `gradle`: **not found**
- `ANDROID_HOME` / `ANDROID_SDK_ROOT` / `sdkmanager` / `adb` / `apksigner`: **not installed**

Because the Android SDK, JDK 17, and Gradle compiler are absent here, **it is impossible to compile or cryptographically sign an `.apk` or `.aab` binary inside this container.** No fake APK or placeholder binary has been created.

Instead, the repository now contains:
1. A **complete standalone Android project** under `/android/` (`com.deliverpin.app`, app name `DeliverPin`, official adaptive launcher icons already wired, HTTPS-only `WebViewAssetLoader` serving bundled offline assets from `assets/public/index.html`, WorkManager background sync scheduler, minimal permissions, ProGuard/R8 shrinking, secret-free release signing config).
2. A **GitHub Actions CI workflow** (`.github/workflows/android-build.yml`) that builds and uploads **Debug APK**, **Release APK**, and **Google Play AAB** automatically on GitHub's Ubuntu runners with zero local Android Studio setup required.
3. Hardened **offline-first local persistence** (`src/core/localDb.ts`, `src/core/syncEngine.ts`, `src/core/offlineMaps.ts`, `src/modules/business/CustomersView.tsx`).

---

## 2. Architecture Decision: Bundled Android Host (Standalone, Browser-Free)

DeliverPin's existing tested UI and business logic are written in React 19 + TypeScript + Tailwind v4 + IndexedDB (`idb`) + Leaflet + Firebase Auth/Firestore. Rather than throwing away 20+ completed screens, the `/android/` project bundles the compiled `dist/` directory **inside the APK** and loads it via AndroidX `WebViewAssetLoader` (`https://appassets.androidplatform.net/assets/public/index.html`):
- Opens directly from the Android app launcher as **DeliverPin** (`com.deliverpin.app`).
- **Does not require Chrome/a browser** and **does not require internet** to boot, view, create, edit, or delete records.
- Uses relative asset paths (`VITE_RELATIVE_BASE=true npm run build`) so offline startup resolves all JS, CSS, and icon assets strictly from inside the APK.
- External handoffs (`tel:`, `sms:`, `https://wa.me/...`, Google Maps directions URLs) launch directly into the corresponding Android apps via `Intent.ACTION_VIEW`.

---

## 3. How to Generate Installable Builds (Debug APK, Release APK, AAB)

### Option A — Easiest: GitHub Actions (No Local SDK Needed)
1. Push this project to your GitHub repository.
2. *(Optional for signed release APK/AAB)* Generate a keystore once on your computer:
   ```bash
   keytool -genkey -v -keystore deliverpin-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias deliverpin
   ```
   Base64-encode it and add these **GitHub Repository Secrets** (never commit keys to Git):
   - `ANDROID_KEYSTORE_BASE64`
   - `ANDROID_KEYSTORE_PASSWORD`
   - `ANDROID_KEY_ALIAS`
   - `ANDROID_KEY_PASSWORD`
3. Open **Actions → Build DeliverPin Android APK & AAB → Run workflow**.
4. Download the generated artifacts:
   - `DeliverPin-debug-apk` (`app-debug.apk`)
   - `DeliverPin-release-apk` (`app-release.apk` or unsigned if secrets not set)
   - `DeliverPin-release-aab` (`app-release.aab` for Google Play Console)

### Option B — Local Android Studio / Gradle
Requirements: **JDK 17**, **Android Studio (SDK 35 + Build-Tools 35)**, **Gradle 8.9**.
1. Build the offline web bundle with relative asset paths and copy into Android assets:
   ```bash
   npm ci
   VITE_RELATIVE_BASE=true npm run build
   rm -rf android/app/src/main/assets/public
   mkdir -p android/app/src/main/assets/public
   cp -r dist/* android/app/src/main/assets/public/
   ```
2. *(Optional for release signing)* Create an untracked `android/keystore.properties` (already ignored by `.gitignore`):
   ```properties
   storeFile=/absolute/path/to/deliverpin-release.jks
   storePassword=YOUR_STORE_PASSWORD
   keyAlias=deliverpin
   keyPassword=YOUR_KEY_PASSWORD
   ```
3. Compile from `android/`:
   ```bash
   gradle assembleDebug     # -> android/app/build/outputs/apk/debug/app-debug.apk
   gradle assembleRelease   # -> android/app/build/outputs/apk/release/app-release.apk
   gradle bundleRelease     # -> android/app/build/outputs/bundle/release/app-release.aab
   ```

### Installing the APK on Your Android Phone
1. Copy `app-release.apk` (signed) or `app-debug.apk` to your phone (or install via USB: `adb install -r app-release.apk`).
2. Tap the APK file on your phone; if prompted, allow **Install unknown apps** for your file manager.
3. Open **DeliverPin** directly from your home screen / app drawer.

---

## 4. Offline-First Architecture & Data Safety

| Layer | Implementation |
| --- | --- |
| Local Database | IndexedDB (`deliverpin_local_v3` via `idb`) storing `customers`, `locationHistory`, `products`, `sales`, `orders`, `deliveries`, `businessProfiles`, `depotLocations`, `syncQueue`, and `meta`. |
| Atomic Transactions | `putSaleWithBalanceAtomic` and `putOrderWithBalanceAtomic` commit related record + customer balance updates inside a single IndexedDB read/write transaction. |
| Stable IDs & Tombstones | All records use collision-resistant stable IDs (`cust_`, `prd_`, `sal_`, `ord_`, `del_`, `pay_`, `lh_`) and soft-deletion tombstones (`deletedAt`). |
| Conflict Detection | `src/core/syncEngine.ts` compares `version` & `updatedAt` via `getDoc` before overwriting Firestore; strictly newer remote records are never silently overwritten. |
| Low-End Devices | Customer directory paginates at 40 items/page (`Load more`) to avoid loading huge DOM lists into RAM. |
| Background Sync | `DeliverPinSyncWorker` (AndroidX `WorkManager`, `NetworkType.CONNECTED`, 15-min interval) complements foreground silent retry with exponential backoff. OS Doze/force-stop may defer background work until permitted. |
| Auth & Migration | Offline saves succeed locally with zero login prompt and no Guest Mode badge. Online unauthenticated saves invite optional Google sign-in. New businesses auto-migrate eligible local records preserving IDs; joining an existing business asks explicitly first. |

---

## 5. Offline Maps & True Offline Road-Network Routing

- **Implemented now:**
  - Region map display tile caching (`src/core/offlineMaps.ts` for Nairobi, Mombasa, Kisumu, Nakuru).
  - Explicit offline coverage check (`findDownloadedRegionForLocation`) flagging any selected stop outside downloaded tile bounds.
  - Real online road-network routing via OSRM starting strictly from the saved Business Depot (never substitutes straight-line distances).
- **Remaining limitation for true offline road-network routing:**
  - Browser WebView JS does not embed a native GraphHopper / Valhalla / OSRM routing engine or multi-hundred-MB `.osm.pbf` road graph.
  - To enable **100% offline turn-by-turn road routing inside the APK**, add a native Kotlin routing plugin using **GraphHopper (`com.graphhopper:graphhopper-core`)** + downloadable regional `.osm.pbf` graph archives (e.g., Geofabrik Kenya extract ~150 MB) exposed to the WebView via `@JavascriptInterface`.

---

## 6. Android Permissions Matrix

| Permission | Purpose | Optional / Graceful Degradation |
| --- | --- | --- |
| `INTERNET` | Silent cloud sync, place search, online maps/OSRM | App remains fully usable offline without it |
| `ACCESS_NETWORK_STATE` | WorkManager `CONNECTED` constraint & sync gating | Defers sync safely |
| `ACCESS_FINE_LOCATION` / `ACCESS_COARSE_LOCATION` | Phone GPS pin capture (works offline via GPS chip) | Denied? Manual map pin & coord/URL entry still work |
| `POST_NOTIFICATIONS` | Optional Android 13+ dispatch alerts | Denied? In-app notifications still appear |

No camera, contacts, SMS-send, call-log, storage, or background-location permissions are requested.

---

## 7. Verification & Test Report

| Test Area | Status | Notes |
| --- | --- | --- |
| TypeScript check (`tsc --noEmit`) | **Verified (executed here)** | Clean pass after offline/sync/pagination edits |
| Production web bundle (`npm run build`) | **Verified (executed here)** | Clean Vite build with optional `VITE_RELATIVE_BASE` |
| Core helper logic (`tsx` assertions) | **Verified (executed here)** | Share toggles, WhatsApp/SMS URLs, 10-stop chunking, Haversine, coord parser, KES minor-unit math |
| Android APK / AAB compilation & signing | **BLOCKED (external toolchain required)** | Requires JDK 17 + Gradle + Android SDK (not present in AI Studio) |
| Physical Android install, offline restart, GPS hardware, airplane-mode sync | **BLOCKED (no physical device here)** | Run on target Android phone after building via GitHub Actions or Android Studio |
| Native GraphHopper offline `.osm.pbf` road routing | **Not yet built (limitation)** | Tile caching works offline; offline road graph requires native Kotlin GraphHopper module |
| Two-device live Firestore conflict & RBAC matrix | **BLOCKED (requires live user Google accounts)** | Conflict guard added in `syncEngine.ts`; verify across two devices after deployment |
