# Cloud Upload Permissions & `communicationLogs` Rules Review

**Status:** Audit complete · **Production `firestore.rules` NOT modified and NOT deployed.**  
**Database:** `spring-shuttle-94flp` / `ai-studio-e88b2422-6418-4160-a2df-1551036dab25`

## 1. Collection-by-Collection Rule Audit

| Collection Path | Read / List | Write / Update | Delete | Append-Only? | Client Upload Status |
|---|---|---|---|---|---|
| `users/{userId}` | Owner UID only (`list: false`) | Owner UID, bounded strings, allowlisted keys | Denied | No | Active |
| `memberships/{id}` | Own UID / Owner | Verified email; Owner or invited accept atomically | Denied | No | Active |
| `invitations/{id}` | Invitee email / Owner | Verified email; Owner or invitee status transition | Denied | No | Active |
| `businesses/{bizId}/customers` | Staff/Owner | `canManageCustomers` / `canImportCsv`; balance-only for sales/POS | Denied | No | Active |
| `businesses/{bizId}/locationPhotos` | Staff/Owner | `canManageCustomers`, JPEG data URL bounds | `canManageCustomers` | No | Active |
| `businesses/{bizId}/locationHistory` | Staff/Owner | `canManageCustomers`, valid lat/lng | Denied | **Yes** | Skips `getDoc` precheck & `merge: true` |
| `businesses/{bizId}/products` | Staff/Owner | `canManageProducts` / `canImportCsv`; stock/cost-only for POS/inventory | Denied | No | Active |
| `businesses/{bizId}/inventoryMovements` | Owner/Inventory/Products/Reports | Owner/Inventory/POS, `actorUid == auth.uid` | Denied | **Yes** | Skips `getDoc` precheck & `merge: true` |
| `businesses/{bizId}/sales` | Staff/Owner | Sales/POS/CSV perms, bounded items list | Denied | No | Active |
| `businesses/{bizId}/orders` | Staff/Owner | `canManageOrders` | Denied | No | Active |
| `businesses/{bizId}/expenses` | Owner/Expenses/Reports | Owner/Expenses | Denied | No | Active |
| `businesses/{bizId}/csvImports` | Owner/CSV/Reports | Owner/CSV, `importedByUid == auth.uid` | Denied | **Yes** | Skips `getDoc` precheck & `merge: true` |
| `businesses/{bizId}/deliveries` | Staff/Owner; assigned Rider only | Deliveries/Dispatch; Riders bounded fields only | Denied | No | Active |
| `businesses/{bizId}/assignmentHistory` | Active members | Active members, `actorUid == auth.uid` | Denied | **Yes** | Skips `getDoc` precheck & `merge: true` |
| `businesses/{bizId}/communicationLogs` | **MISSING RULE** (denied by catch-all) | **MISSING RULE** (denied by catch-all) | **Denied** | **Yes** | **Held local-only** (`LOCAL_ONLY_UNTIL_RULES_DEPLOYED`) |

## 2. Why `communicationLogs` Failed & Proposed Fix

1. `src/core/syncEngine.ts` keeps `communicationLogs` inside `LOCAL_ONLY_UNTIL_RULES_DEPLOYED` because production `firestore.rules` has no `match /communicationLogs/{logId}` block.
2. The proposed rule block lives in `/proposed/firestore.communicationLogs.rules` (NOT applied to production).
3. Security controls enforced by the proposed rule:
   - Requires `isEmailVerified()` and `isValidId(logId)`.
   - Strict `hasAll` / `hasOnly` key allowlist (blocks shadow/injected fields).
   - Verifies `data.id == logId`, `data.businessId == businessId`, and `data.initiatedByUid == request.auth.uid`.
   - Validates `channel` and `status` allowlists, bounded string lengths, and positive numeric `timestamp`.
   - Verifies the referenced `deliveryId` exists inside the same business (`exists(...)`).
   - Restricts Riders to reading/listing/creating only logs for deliveries assigned to them (`assignedToUid == request.auth.uid`).
   - Enforces append-only immutability (`allow update, delete: if false;`).

> Note: Before enabling cloud uploads of `communicationLogs` in `src/core/syncEngine.ts` and `src/core/AppContext.tsx`, double-check the exact `channel` enum values in `src/core/types.ts` (`CommunicationChannel`) and run emulator tests with Java installed.

## 3. Manual Deployment Procedure (Do NOT Run Without Approval)

1. Install **Java JDK 17+** locally so Firebase Emulator Suite can execute.
2. Merge `/proposed/firestore.communicationLogs.rules` inside `match /businesses/{businessId}` in a staging branch of `firestore.rules`.
3. Run emulator rule tests against all negative cases (unauthenticated, unverified email, cross-business, Rider reading another Rider's log, shadow fields, update/delete attempts).
4. Review diff and deploy manually:
   ```bash
   firebase deploy --only firestore:rules --project spring-shuttle-94flp
   ```
5. Only after deployment succeeds, remove `'communicationLogs'` from `LOCAL_ONLY_UNTIL_RULES_DEPLOYED` in `src/core/syncEngine.ts` and enqueue writes in `recordCommunicationLog`.
6. **Rollback:** Restore previous `firestore.rules` version from Firebase Console → Firestore → Rules → History (or redeploy previous Git commit).
