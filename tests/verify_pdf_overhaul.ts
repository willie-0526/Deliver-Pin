import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function read(rel: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
}

// 1. Named Firestore DB binding in Cloud Functions
{
  const fnSrc = read('functions/src/index.ts');
  assert.match(fnSrc, /ai-studio-e88b2422-6418-4160-a2df-1551036dab25/, 'Cloud Function must bind to named DeliverPin Firestore database');
  assert.match(fnSrc, /getFirestore\(FIRESTORE_DATABASE_ID\)/, 'getFirestore() must use FIRESTORE_DATABASE_ID');
  assert.match(fnSrc, /database:\s*FIRESTORE_DATABASE_ID/, 'onDocumentCreated must specify database: FIRESTORE_DATABASE_ID');
}

// 2. Arrival notification exact copy (no auto-confirmation)
{
  const notifSrc = read('src/core/notifications.ts');
  assert.match(notifSrc, /You have arrived\. Tap to confirm arrival\./, 'Arrival notification must use exact required text');
}

// 3. Linked-order guard & FCM emits & authoritative acceptance deadline in cloudService.ts
{
  const cloudSrc = read('src/core/cloudService.ts');
  assert.match(cloudSrc, /export async function ensureLinkedOrderExistsInFirestore/, 'Central linked-order guard must exist');
  const guardCalls = cloudSrc.match(/ensureLinkedOrderExistsInFirestore\(/g) || [];
  assert.ok(guardCalls.length >= 6, `Expected guard called in all 5 delivery write paths (found ${guardCalls.length} references including declaration)`);
  assert.match(cloudSrc, /type:\s*'delivery_request'/, 'broadcastAutomaticDispatch must emit delivery_request push event');
  assert.match(cloudSrc, /type:\s*'all_declined'/, 'declineDispatchAtomic must emit all_declined push event');
  assert.match(cloudSrc, /type:\s*'dispatch_expired'/, 'expireDispatchIfOpen must emit dispatch_expired push event');
  assert.match(cloudSrc, /acceptanceDeadlineAt/, 'Specific rider and broadcast dispatches must persist acceptanceDeadlineAt');
}

// 4. Local Firestore rules hardening (not deployed)
{
  const rulesSrc = read('firestore.rules');
  assert.match(rulesSrc, /existing\(\)\.get\('acceptanceDeadlineAt',\s*null\)\s*==\s*null/, 'Rider acceptance rule must enforce acceptanceDeadlineAt');
  assert.match(rulesSrc, /incoming\(\)\.method\s*!=\s*'cash'/, 'External riders must be blocked from writing cash deliveryCollections');
  assert.match(rulesSrc, /incoming\(\)\.status\s*==\s*'accepted'\s*&&\s*request\.time\.toMillis\(\)\s*<=\s*existing\(\)\.expiresAt/, 'External offer acceptance must enforce expiresAt');
}

// 5. Exact "Who's delivering?" heading and exactly 3 options (Me, My Rider, DeliverPin Rider)
{
  const whoSrc = read('src/modules/deliveries/WhosDeliveringModal.tsx');
  assert.match(whoSrc, /title="Who's delivering\?"/, 'WhosDeliveringModal must have exact heading');
  assert.match(whoSrc, />\s*Me\s*</, 'Must include Me option');
  assert.match(whoSrc, />\s*My Rider\s*</, 'Must include My Rider option');
  assert.match(whoSrc, /DeliverPin Rider/, 'Must include DeliverPin Rider option');
  assert.match(whoSrc, /Start Delivery/, 'Me state must offer Start Delivery');
  assert.match(whoSrc, /Reassign/, 'Me state must offer Reassign');
  assert.doesNotMatch(whoSrc, /Assign Specific Rider/, 'Must NOT include a separate 4th Specific Rider option');

  const wizSrc = read('src/modules/business/GuidedOrderDeliveryWizard.tsx');
  assert.match(wizSrc, /title:\s*"Who's delivering\?"/, 'Wizard step 3 must use exact heading');
  assert.match(wizSrc, />\s*Me\s*</, 'Wizard must include Me');
  assert.match(wizSrc, />\s*My Rider\s*</, 'Wizard must include My Rider');
  assert.match(wizSrc, />\s*DeliverPin Rider\s*</, 'Wizard must include DeliverPin Rider');
}

// 6. Auto-open "Who's delivering?" after order creation + duplicate protection + payment classification
{
  const salesSrc = read('src/modules/business/SalesOrdersView.tsx');
  const modalSrc = read('src/modules/deliveries/NewDeliveryModal.tsx');
  assert.match(salesSrc, /setAssignAfterOrder\(\{\s*order:\s*persistedOrder,\s*delivery:\s*persistedDelivery\s*\}\)/, 'New delivery must open Who\'s delivering? after save');
  assert.match(modalSrc, /draftOrderIdRef/, 'NewDeliveryModal must guard against duplicate records on double tap');
  assert.match(modalSrc, /classifySubmittedPayment/, 'NewDeliveryModal initial payment must use classifySubmittedPayment');
}

// 7. Dedicated Delivery Details modal wired to Details buttons (no customer profile redirect)
{
  const detailsSrc = read('src/modules/deliveries/DeliveryDetailsModal.tsx');
  assert.match(detailsSrc, /title="Delivery Details"/, 'Modal must have exact title Delivery Details');
  assert.match(detailsSrc, /Not recorded/, 'Missing timestamps must display honest label');
  assert.match(detailsSrc, /order\?\.paymentHistory/, 'Must read Order.paymentHistory (not non-existent Order.payments)');
  assert.match(detailsSrc, /Audit \/ Diagnostics/, 'Technical IDs must be in collapsible Audit / Diagnostics section');

  const delViewSrc = read('src/modules/business/DeliveriesAndRouteView.tsx');
  const setDetailsMatches = delViewSrc.match(/setDetailsTarget\(/g) || [];
  assert.ok(setDetailsMatches.length >= 2, 'Both delivery row and route stop Details buttons must open DeliveryDetailsModal');
  assert.doesNotMatch(delViewSrc, /onClick=\{\(\) => onSelectCustomer\(cust\)\}[\s\S]{0,120}>\s*Details\s*</, 'Details button must not redirect to customer profile');
}

// 8. Rider UI exact labels & direct assignment deadline countdown
{
  const riderSrc = read('src/modules/rider/RiderDeliveriesView.tsx');
  assert.match(riderSrc, /Call Customer/, 'Rider card must have Call Customer');
  assert.match(riderSrc, /WhatsApp Customer/, 'Rider card must have WhatsApp Customer');
  assert.match(riderSrc, /Start Delivery/, 'Rider card must have Start Delivery');
  assert.match(riderSrc, /Deadline expired/, 'Rider card must handle expired direct assignments');
}

// 9. Split Payment label & duplicate entry rejection & external rider cash block
{
  const modalSrc = read('src/modules/deliveries/MandatoryDeliveryExecutionModal.tsx');
  assert.match(modalSrc, /Split Payment/, 'Must rename Add entry to Split Payment');
  assert.doesNotMatch(modalSrc, />\s*Add entry\s*</, 'Old Add entry label must be removed');
  assert.match(modalSrc, /Duplicate payment reference/, 'Must reject duplicate payment references');
  assert.match(modalSrc, /seenNoRefMethods/, 'Must reject duplicate no-reference payment lines');
  assert.match(modalSrc, /!isExternalRider && <option value="cash">/, 'External riders must not see Cash option');
}

// 10. Customer UI red balance & sticky header flex-1
{
  const custSrc = read('src/modules/business/CustomersView.tsx');
  assert.match(custSrc, /text-red-600 dark:text-red-400/, 'Positive customer balances must render in red');
  assert.match(custSrc, /flex items-center gap-2\.5 min-w-0 flex-1/, 'Sticky customer profile header wrapper must include flex-1');
}

// 11. Eager-loaded core operational screens in App.tsx (keeping lazyWithRetry for AccountControlCentre)
{
  const appSrc = read('src/App.tsx');
  assert.match(appSrc, /import \{ CustomersView \} from '\.\/modules\/business\/CustomersView'/, 'CustomersView must be eager-loaded');
  assert.match(appSrc, /import \{ DeliveriesAndRouteView \} from '\.\/modules\/business\/DeliveriesAndRouteView'/, 'DeliveriesAndRouteView must be eager-loaded');
  assert.match(appSrc, /import \{ SalesOrdersView \} from '\.\/modules\/business\/SalesOrdersView'/, 'SalesOrdersView must be eager-loaded');
  assert.match(appSrc, /function lazyWithRetry/, 'lazyWithRetry must remain for AccountControlCentre');
}

console.log('verify_pdf_overhaul: ALL 11 contract checks passed');
