import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (rel: string) => fs.readFileSync(path.resolve(rel), 'utf8');

// 1. Download Maps panel requirements
{
  const panel = read('src/components/GlobalOfflineMapsPanel.tsx');
  assert.ok(
    panel.includes('Download maps worldwide to use while offline.'),
    'Download Maps must show the exact required intro sentence'
  );
  assert.ok(panel.includes('Downloaded Regions ('), 'Must show Downloaded Regions count');
  assert.ok(panel.includes('Download Again'), 'Must use Download Again button');
  assert.ok(panel.includes('Downloading '), 'Must use Downloading state wording');
  assert.ok(panel.includes('Downloaded'), 'Must show Downloaded status wording');
  assert.ok(panel.includes('Remove Download'), 'Must use Remove Download wording');
  assert.ok(panel.includes('Clear Downloaded Map Data'), 'Must use Clear Downloaded Map Data');
  assert.ok(panel.includes('<ModalSheet'), 'Clear Downloaded Map Data must require confirmation ModalSheet');
  assert.ok(panel.includes('Not included in browser or app-view downloads'), 'Must keep offline routing limitation accurate');
  const panelNoComments = panel
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
  assert.ok(!/Cache API|Verifying cache|Clear Cached Map Tiles Only|'Cache'/.test(panelNoComments), 'No user-facing Cache wording in GlobalOfflineMapsPanel');
}

// 2. SettingsView Download Maps & Backup/Uploads requirements
{
  const settings = read('src/modules/settings/SettingsView.tsx');
  assert.ok(settings.includes("title: 'Download Maps'"), 'Settings category title must be Download Maps');
  assert.ok(
    settings.includes("subtitle: 'Download maps worldwide to use while offline.'"),
    'Settings Download Maps subtitle must match exact intro sentence'
  );
  assert.ok(settings.includes('Clear Downloaded Map Data'), 'Settings Backup & Uploads must use Clear Downloaded Map Data');
  assert.ok(settings.includes('confirmClearMapDataOpen'), 'Settings Clear Downloaded Map Data must confirm before clearing');
  assert.ok(!/Clear Map Tile Cache Only|Cached map tiles cleared|Search & cache map regions/.test(settings), 'No old Cache wording in SettingsView');
}

// 3. Other user-facing files cleaned of Cache terminology while preserving internal identifiers
{
  assert.ok(!/Offline Cache API|could be cached|Tap Resume/.test(read('src/core/offlineMaps.ts')));
  assert.ok(read('src/core/offlineMaps.ts').includes("TILE_CACHE_NAME"), 'Internal TILE_CACHE_NAME must remain untouched');
  assert.ok(read('src/core/offlineMaps.ts').includes('caches.open('), 'Internal Cache API usage must remain untouched');
  assert.ok(!/Clear cached map tiles/.test(read('src/core/offlineSyncManager.ts')));
  assert.ok(!/Offline cached sessions/.test(read('src/components/PosGoogleRecoveryScreen.tsx')));
  assert.ok(!/cached sign-in session/.test(read('src/core/posSecurity/posRecovery.ts')));
  assert.ok(!/Last-known cached fix/.test(read('src/modules/business/PinHereModal.tsx')));
  assert.ok(!/locally cached history/.test(read('src/modules/deliveries/DeliveryDetailsModal.tsx')));
  assert.ok(!/not cached offline yet/.test(read('src/core/photoStorage.ts')));
}

console.log('✓ Download terminology and confirmation dialog checks passed.');
