# DeliverPin POS Escape PIN — Phase A Implementation Scope

**Firebase Project ID:** `spring-shuttle-94flp` (currently on Google AI Studio Starter Tier)  
**Design Baseline:** `pos_escape_pin_security_design.md` (Rev. 5)  
**Database ID:** `ai-studio-e88b2422-6418-4160-a2df-1551036dab25`

## Implemented in Phase A (Supplementary Primitives Only)
- `src/core/posSecurity/pinPolicy.ts` — Tiered PIN/passphrase normalization (ASCII digits / NFKC) and predictable-pattern rejection.
- `src/core/posSecurity/transcript.ts` — RFC 4648 base64url, Crockford Base32, RFC 5869 HKDF-SHA256, `deviceId`, `DP-ENROLL-TRANSCRIPT-v1`, 40-bit SAS, `DP-GET-ENV-v1`, `DP-POS-SERVER-PIN-VERIFIER-v1` byte contract, and `constantTimeEqualBytes`.
- `src/core/posSecurity/jcs.ts` — RFC 8785 JCS canonical serializer and strict safe JSON byte parser (UTF-8 fatal, no BOM, nesting depth cap, duplicate-key & prototype-pollution rejection).
- `src/core/posSecurity/unsyncedExport.ts` — `dp-unsynced-export-v1` validator, checksum verifier, DER ↔ IEEE P1363 ECDSA P-256 helpers, duplicate/clock-anomaly flagging, and quarantine preview (`autoCommitted: false`, local records never deleted).
- `src/core/posSecurity/throttleModel.ts` — Deterministic TypeScript mirror of the Android throttle failure taxonomy for automated Node testing (NOT tamper-proof browser enforcement).
- `src/core/posSecurity/csp.ts` — Strict isolated keypad CSP and verified DeliverPin origin-aware CSP builder/auditor.
- `src/core/errorReporting.ts` — Strengthened diagnostic redaction for JSON-quoted PIN/passphrase/SAS/recovery-code keys, `X-Pin`, and 26-char Crockford recovery codes.
- `android/app/src/main/res/xml/data_extraction_rules.xml` (+ manifest attribute) — Non-redundant API 31+ device-to-device transfer exclusion (`backup_rules.xml` intentionally omitted since `android:allowBackup="false"` already disables API ≤30 cloud backup).
- `android/app/src/main/java/com/deliverpin/app/possecurity/` — Standalone API 24–35 Keystore manager, native `FLAG_SECURE` keypad dialog with buffer zeroization, and atomic encrypted throttle store (`PosThrottleStore.kt`). **Not compiled in this container (no `javac`/`kotlinc`/`gradle`).**

## Explicitly Deferred to Phase B (Requires User-Managed GCP Project `spring-shuttle-94flp` with Billing & IAM)
- `firebase-admin` server-side Firestore & `verifyIdToken(token, true)` revocation checks
- Cloud KMS keys (`dp-pin-pepper`, `dp-envelope-signer`, `dp-recovery-pepper`) & service-account IAM separation
- Server-side `scrypt` verification, pepper rotation, and Cloud Run benchmarking
- Distributed rate limiting (Redis/Memorystore or Firestore shards) with fail-closed `503` enforcement
- Active device enrollment, bound SAS approval, envelope signing/retrieval, and remote revocation
- Business security state machine (`ROTATING_PIN`, `BG_COOLING_OFF`, `BG_EXECUTING`, `BG_FAILED_SAFE`, `CONTAINMENT_FROZEN`)
- Independent secondary recovery channel verification, 128-bit recovery codes, Break-Glass, and transactional outbox
- Cloud Quarantine Review Queue, `firestore.rules` updates/deployment, and remote lockout clearing
- Live browser tests, Android compilation/emulator tests, and physical Xiaomi Redmi 13C benchmarks
