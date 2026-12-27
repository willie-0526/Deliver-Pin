/**
 * Automated verification for WhatsApp routing, Android host bridge allowlists,
 * manifest package visibility, and proposed communicationLogs Firestore rules.
 *
 * Runs in Node via `npx tsx tests/verify_whatsapp_android.ts`
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildDeliveryAssignmentMessage,
  buildWhatsAppHref,
  buildWhatsAppShareTextHref,
  normalizeKenyaE164,
  normalizeKenyanPhone,
  openWhatsAppUrl,
} from '../src/core/phone';

let passed = 0;
let failed = 0;

function check(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL  ${name}`);
    console.error(err);
  }
}

check('Kenyan phone normalization and strict E.164 validation', () => {
  assert.equal(normalizeKenyanPhone('0712 345 678'), '+254712345678');
  assert.equal(normalizeKenyanPhone('254712345678'), '+254712345678');
  assert.equal(normalizeKenyaE164('0712345678'), '+254712345678');
  assert.equal(normalizeKenyaE164('0110123456'), '+254110123456');
  assert.equal(normalizeKenyaE164('12345'), null);
  assert.equal(normalizeKenyaE164('not-a-phone'), null);
});

check('WhatsApp URL builders use safe https://wa.me/ host with encoded text', () => {
  const url = buildWhatsAppHref('0712345678', 'Hello shop!');
  assert.equal(url, 'https://wa.me/254712345678?text=Hello%20shop!');
  assert.equal(buildWhatsAppShareTextHref('Order #1'), 'https://wa.me/?text=Order%20%231');
});

check('openWhatsAppUrl rejects non-WhatsApp hosts and malicious schemes', () => {
  for (const bad of [
    'javascript:alert(1)',
    'http://wa.me/254712345678',
    'https://evil.example/wa.me/254712345678',
    'intent://send#Intent;end',
  ]) {
    const res = openWhatsAppUrl(bad, 'whatsapp');
    assert.equal(res.opened, false, `Must reject ${bad}`);
    assert.equal(res.usedApp, 'none');
  }
});

check('Delivery assignment message avoids prohibited sync wording', () => {
  const msg = buildDeliveryAssignmentMessage({
    businessName: 'Westlands Mart',
    deliveryNumber: 'DLV-101',
    customerName: 'Amina',
    offlinePendingSync: true,
  });
  assert.doesNotMatch(msg, /\b(sync|synced|syncing|synchroniz\w*|unsynced)\b/i);
  assert.match(msg, /waiting to upload/i);
});

check('AndroidManifest.xml declares WhatsApp and WhatsApp Business package queries', () => {
  const manifest = fs.readFileSync(path.resolve('android/app/src/main/AndroidManifest.xml'), 'utf8');
  assert.match(manifest, /<package android:name="com\.whatsapp" \/>/);
  assert.match(manifest, /<package android:name="com\.whatsapp\.w4b" \/>/);
  assert.match(manifest, /android:allowBackup="false"/);
  assert.match(manifest, /android:usesCleartextTraffic="false"/);
});

check('MainActivity.kt enforces package/host allowlists and Back handler bridge', () => {
  const main = fs.readFileSync(
    path.resolve('android/app/src/main/java/com/deliverpin/app/MainActivity.kt'),
    'utf8'
  );
  assert.match(main, /allowedPackages = setOf\("com\.whatsapp", "com\.whatsapp\.w4b"\)/);
  assert.match(main, /allowedHosts = setOf\("wa\.me", "api\.whatsapp\.com"\)/);
  assert.match(main, /__deliverPinHandleBack/);
  assert.match(main, /OnBackPressedCallback/);
  assert.match(main, /DeliverPinHost/);
});

check('Proposed communicationLogs Firestore rules enforce Eight Pillars and match types.ts enum', () => {
  const proposed = fs.readFileSync(path.resolve('proposed/firestore.communicationLogs.rules'), 'utf8');
  assert.match(proposed, /function isValidCommunicationLog/);
  assert.match(proposed, /isEmailVerified\(\)/);
  assert.match(proposed, /isValidId\(logId\)/);
  assert.match(proposed, /hasAll\(/);
  assert.match(proposed, /hasOnly\(/);
  assert.match(proposed, /data\.initiatedByUid == request\.auth\.uid/);
  assert.match(proposed, /'sms', 'whatsapp', 'email', 'share_sheet', 'other'/);
  assert.match(proposed, /allow update, delete: if false;/);
  assert.match(proposed, /resource\.data\.initiatedByUid == request\.auth\.uid/);
  assert.match(proposed, /assignedToUid == request\.auth\.uid/);
  assert.match(proposed, /exists\(\/databases\/\$\(database\)\/documents\/businesses\/\$\(businessId\)\/deliveries\//);

  // Confirm production firestore.rules was NOT silently mutated with communicationLogs
  const prodRules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.doesNotMatch(prodRules, /match \/communicationLogs\/\{logId\}/);
});

check('Zero prohibited sync terminology in new POS security UI files', () => {
  const files = [
    'src/components/PosLockScreen.tsx',
    'src/components/PosSecurityModal.tsx',
    'src/core/posSecurity/posAccessService.ts',
    'src/components/WorkspaceSwitcher.tsx',
  ];
  for (const rel of files) {
    const content = fs.readFileSync(path.resolve(rel), 'utf8');
    // Check string literals inside JSX/user messages only for UI files
    if (rel.endsWith('.tsx')) {
      const uiText = content
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      assert.doesNotMatch(
        uiText,
        /\b(sync|synced|syncing|synchronization|synchronizing|unsynced)\b/i,
        `Found prohibited sync word in ${rel}`
      );
    }
  }
});

console.log(`\nWhatsApp / Android / Rules Suite: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
