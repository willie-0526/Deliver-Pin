# DeliverPin v3.0 — Architecture & Setup Documentation

**Official Slogan:** Find. Pin. Deliver.

## 1. Platform Scope & Honest Limitations

Google AI Studio executes a web runtime (React 19 + TypeScript + Vite + Tailwind CSS v4). Because native Android APK compilation cannot run in this environment, DeliverPin is built as an **installable, mobile-first Progressive Web App (PWA)** backed by **Firebase Authentication (Google Sign-In)**, **Cloud Firestore**, and **IndexedDB** local-first persistence.

Native-only capabilities that cannot be compiled inside a browser PWA are explicitly documented instead of simulated:
- **Offline road-network routing graphs (GraphHopper/Valhalla/OSRM local):** Downloading region map tiles caches *map display imagery* only. Road-network routing requires online OSRM connectivity and never substitutes straight-line distances.
- **OS-level force-stop background sync (Android WorkManager):** Pending operations persist safely in IndexedDB and resume silently when the app regains focus, restarts, or reconnects online.
- **Native FCM lock-screen push notifications:** Operational events (new broadcast request, accepted, expired, all declined, assigned) sync live in-app via authoritative Firestore listeners.

## 2. Project Structure

```
src/
  core/
    types.ts           Normalized domain models & explicit boot state machine
    validation.ts      Length/bounds constants matching firebase-blueprint.json
    money.ts           Exact integer minor-unit KES math (no floating-point drift)
    phone.ts           Kenyan phone formatting, WhatsApp/tel/navigation links, URL coord parser
    firebase.ts        Firebase SDK init (explicit firestoreDatabaseId) & error handler
    localDb.ts         IndexedDB local-first storage & persistent syncQueue
    syncEngine.ts      Silent background sync engine (dependency ordering, backoff retries)
    cloudService.ts    Memberships, invitations, rider presence & atomic dispatch transactions
    gps.ts             Real Geolocation API separating fresh GPS vs cached last-known fixes
    routing.ts         Real OSRM road-network multi-stop routing & Nominatim geocoding
    offlineMaps.ts     OpenStreetMap tile cache manager (display tiles only)
    AppContext.tsx     Single authoritative state machine & live Firestore listeners
  components/
    BrandMark.tsx      Official DeliverPin icon & wordmark
    SplashScreen.tsx   Centered single-unit splash screen
    MapView.tsx        Leaflet + OSM interactive map (draggable pins, route polylines)
    ModalSheet.tsx     Responsive drawer/dialog shell
    AuthInviteModal.tsx Optional post-save Google sign-in prompt (Scenarios B & C)
    ErrorBoundary.tsx  Crash recovery UI
  modules/
    onboarding/
      BusinessOnboardingView.tsx  Business creation & invitation acceptance
      RiderOnboardingView.tsx     Rider onboarding & initial availability selection
    business/
      HomePinHereView.tsx         Hero Pin Here workspace (zero Guest Mode branding)
      PinHereModal.tsx            GPS capture, manual coord/URL, place search, map drag
      CustomersView.tsx           Directory, map, details, 3-method GPS editor & history
      SalesOrdersView.tsx         Products, exact KES sales & orders linked to deliveries
      DeliveriesAndRouteView.tsx  Deliveries, 3-mode assignment & OSRM depot route planner
      AccountControlCentre.tsx    Collapsible configuration, team, depot, offline maps
    rider/
      RiderDeliveriesView.tsx     Extracted rider workspace (availability, requests, jobs)
```

## 3. Data Isolation & Security

All Firestore data lives under `/businesses/{businessId}/...` with:
- Default-deny catch-all rule in `firestore.rules`.
- Business membership & role validation (`owner`, `staff`, `rider`).
- `request.auth.token.email_verified == true` for writes.
- Owner-only mutations for Business Profile, Depot Location, Invitations, and Member Status.
- Riders restricted strictly to assigned deliveries and broadcast dispatches naming them in `recipientUids`.
- Atomic `runTransaction` in `acceptDispatchAtomic()` guaranteeing exactly one winning rider even under simultaneous taps.

> Review and harden `firestore.rules` thoroughly against your production requirements before opening broad public access.

## 4. Environment & Configuration

Firebase web configuration is stored in `firebase-applet-config.json` provisioned by AI Studio. Never commit privileged service-role keys or secrets to client code.

## 5. First-Time Experience & Auth Invitation Logic

- **Scenario A (Offline save, unauthenticated):** Saves locally to IndexedDB. Zero auth prompt.
- **Scenario B (Online save, unauthenticated):** Saves locally first, then offers an optional Google Sign-In dialog. Declining keeps all saved pins.
- **Scenario C (Offline → Online transition):** Never interrupts immediately upon reconnect; invites gently on the next normal save action without repeating.
- **Scenario D (Authenticated):** Saves locally and silently queues background sync.
- **Scenario E (Sign-in after local use):** New businesses automatically migrate eligible local records preserving IDs. Joining an existing business explicitly asks the user before transferring local records.
- **No Guest Mode branding:** Nowhere in the UI does any "Guest Mode", "Guest Workspace", or "Guest User" label appear.

## 6. Verification Checklist

Run `npm run lint` and `npm run build` to verify TypeScript integrity and production bundling. Test manually on mobile and desktop viewports:
1. Unauthenticated offline Pin Here save (no auth modal).
2. Unauthenticated online Pin Here save (optional invite after save; declining preserves record).
3. Edit Customer → Current GPS / Manual Map Drag / Search → Location History updates while delivery snapshot stays locked.
4. Set Depot Location → Multi-stop OSRM route starts from saved depot, not phone GPS.
5. Rider simultaneous broadcast dispatch → atomic accept → exactly one winner, competing riders notified already-assigned.
