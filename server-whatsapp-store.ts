/**
 * Multi-Tenant Per-Business WhatsApp Credential Vault, Webhook Event Store & Auth Verifier
 *
 * Isolation guarantees:
 * - Each business's Meta WhatsApp Business Account (WABA), Phone Number ID,
 *   and access token are stored separately under `businessId`.
 * - Access tokens and persisted webhook events are encrypted at rest with AES-256-GCM
 *   using the server-only `WHATSAPP_TOKEN_ENCRYPTION_KEY` (never returned to clients, never logged).
 * - When `WHATSAPP_TOKEN_ENCRYPTION_KEY` is configured, encrypted records
 *   persist in confined server-only `.data/*.enc.json` files.
 *   When unset, an ephemeral in-memory random key is used (never written to disk).
 * - Zero fallback to any global sender token or another business's credentials/events.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Request } from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const VAULT_DIR = path.resolve(__dirname, '.data');
const VAULT_FILE = path.resolve(VAULT_DIR, 'whatsapp-tenants.enc.json');
const EVENTS_VAULT_FILE = path.resolve(VAULT_DIR, 'whatsapp-webhook-events.enc.json');

const MAX_EVENTS_PER_BUSINESS = 500;
const MAX_DEDUP_KEYS = 5000;

export type TenantConnectionMethod = 'embedded_signup' | 'byo_meta_credentials';

export interface EncryptedTokenBlob {
  iv: string; // base64
  authTag: string; // base64
  ciphertext: string; // base64
}

export interface TenantWhatsAppRecord {
  businessId: string;
  connectionMethod: TenantConnectionMethod;
  wabaId: string;
  phoneNumberId: string;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  qualityRating: string | null;
  encryptedAccessToken: EncryptedTokenBlob;
  webhookSubscribed: boolean;
  connectedByUid: string;
  connectedAt: number;
  updatedAt: number;
  lastError: string | null;
}

export interface PublicTenantWhatsAppStatus {
  businessId: string;
  connected: boolean;
  status: 'connected' | 'disconnected' | 'error';
  connectionMethod: TenantConnectionMethod | null;
  wabaId: string | null;
  phoneNumberId: string | null;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  qualityRating: string | null;
  webhookSubscribed: boolean;
  connectedAt: number | null;
  updatedAt: number | null;
  lastError: string | null;
  persistenceMode: 'encrypted_disk' | 'memory_only';
}

export interface TenantIncomingMessageEvent {
  id: string; // dedup key: msg:<businessId>:<messageId>
  eventType: 'message';
  businessId: string;
  wabaId: string | null;
  phoneNumberId: string;
  messageId: string;
  from: string;
  senderProfileName: string | null;
  messageType: string;
  textBody: string | null;
  contextMessageId: string | null;
  timestamp: number;
  receivedAt: number;
  rawSummary: Record<string, unknown>;
}

export interface TenantWebhookStatusEvent {
  id?: string; // dedup key: status:<businessId>:<messageId>:<status>:<timestamp>
  eventType?: 'status';
  businessId: string | null;
  wabaId?: string | null;
  phoneNumberId: string | null;
  messageId: string;
  recipientId: string;
  status: string;
  timestamp: number;
  receivedAt?: number;
  errorTitle?: string;
  errorCode?: number;
}

export type TenantWebhookEventRecord =
  | TenantIncomingMessageEvent
  | (TenantWebhookStatusEvent & { id: string; eventType: 'status'; businessId: string; receivedAt: number });

export interface StoreWebhookResult {
  stored: boolean;
  duplicate: boolean;
}

// Ephemeral fallback key (never written to disk, never hardcoded)
const ephemeralKey = crypto.randomBytes(32);

export function getEncryptionKeyInfo(): {
  key: Buffer;
  configured: boolean;
  persistenceMode: 'encrypted_disk' | 'memory_only';
} {
  const raw = (process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY || '').trim();
  if (raw) {
    // Accept 64-char hex or base64 (or derive 32 bytes deterministically via SHA-256)
    let key: Buffer;
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      key = Buffer.from(raw, 'hex');
    } else {
      const asB64 = Buffer.from(raw, 'base64');
      key = asB64.length === 32 ? asB64 : crypto.createHash('sha256').update(raw, 'utf8').digest();
    }
    return { key, configured: true, persistenceMode: 'encrypted_disk' };
  }
  return { key: ephemeralKey, configured: false, persistenceMode: 'memory_only' };
}

export function encryptToken(plaintext: string): EncryptedTokenBlob {
  const { key } = getEncryptionKeyInfo();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

export function decryptToken(blob: EncryptedTokenBlob): string {
  const { key } = getEncryptionKeyInfo();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(blob.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(blob.authTag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(blob.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function isValidBusinessId(id: string): boolean {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{3,128}$/.test(id);
}

// In-memory stores synchronized with encrypted disk vaults when WHATSAPP_TOKEN_ENCRYPTION_KEY is configured
const tenants = new Map<string, TenantWhatsAppRecord>();
const phoneNumberIdIndex = new Map<string, string>(); // phoneNumberId -> businessId
const messageStatusStore = new Map<string, TenantWebhookStatusEvent>(); // `${businessId}::${messageId}` -> latest status
const tenantEvents = new Map<string, TenantWebhookEventRecord[]>(); // businessId -> newest-first list
const processedEventKeys = new Set<string>(); // idempotency dedup set

let vaultLoaded = false;
let eventsVaultLoaded = false;

function rebuildIndex() {
  phoneNumberIdIndex.clear();
  for (const [bizId, rec] of tenants.entries()) {
    if (rec.phoneNumberId) {
      phoneNumberIdIndex.set(rec.phoneNumberId, bizId);
    }
  }
}

function recordDedupKey(key: string) {
  processedEventKeys.add(key);
  if (processedEventKeys.size > MAX_DEDUP_KEYS) {
    const oldest = processedEventKeys.values().next().value;
    if (oldest) processedEventKeys.delete(oldest);
  }
}

function appendTenantEvent(businessId: string, record: TenantWebhookEventRecord) {
  const existing = tenantEvents.get(businessId) || [];
  existing.unshift(record);
  if (existing.length > MAX_EVENTS_PER_BUSINESS) {
    existing.length = MAX_EVENTS_PER_BUSINESS;
  }
  tenantEvents.set(businessId, existing);
}

function loadVaultIfConfigured() {
  if (vaultLoaded) return;
  vaultLoaded = true;
  const { configured } = getEncryptionKeyInfo();
  if (!configured) return;
  if (!VAULT_FILE.startsWith(VAULT_DIR + path.sep)) return;
  if (!fs.existsSync(VAULT_FILE)) return;
  try {
    const raw = fs.readFileSync(VAULT_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, TenantWhatsAppRecord>;
    for (const [bizId, rec] of Object.entries(parsed)) {
      if (isValidBusinessId(bizId) && rec?.encryptedAccessToken?.ciphertext) {
        tenants.set(bizId, rec);
      }
    }
    rebuildIndex();
  } catch {
    // Do not crash server on corrupted vault; keep empty and let owners reconnect
  }
}

function persistVaultIfConfigured() {
  const { configured } = getEncryptionKeyInfo();
  if (!configured) return;
  if (!VAULT_FILE.startsWith(VAULT_DIR + path.sep)) return;
  fs.mkdirSync(VAULT_DIR, { recursive: true, mode: 0o700 });
  const obj: Record<string, TenantWhatsAppRecord> = {};
  for (const [bizId, rec] of tenants.entries()) {
    obj[bizId] = rec;
  }
  const tmpFile = path.resolve(VAULT_DIR, `whatsapp-tenants.${process.pid}.tmp`);
  if (!tmpFile.startsWith(VAULT_DIR + path.sep)) return;
  fs.writeFileSync(tmpFile, JSON.stringify(obj), { mode: 0o600, encoding: 'utf8' });
  fs.renameSync(tmpFile, VAULT_FILE);
}

interface SerializedEventsVault {
  eventsByBusiness: Record<string, TenantWebhookEventRecord[]>;
  dedupKeys: string[];
}

function loadEventsVaultIfConfigured() {
  if (eventsVaultLoaded) return;
  eventsVaultLoaded = true;
  const { configured } = getEncryptionKeyInfo();
  if (!configured) return;
  if (!EVENTS_VAULT_FILE.startsWith(VAULT_DIR + path.sep)) return;
  if (!fs.existsSync(EVENTS_VAULT_FILE)) return;
  try {
    const blobRaw = fs.readFileSync(EVENTS_VAULT_FILE, 'utf8');
    const blob = JSON.parse(blobRaw) as EncryptedTokenBlob;
    const decrypted = decryptToken(blob);
    const parsed = JSON.parse(decrypted) as SerializedEventsVault;

    for (const key of parsed.dedupKeys || []) {
      if (typeof key === 'string' && key) recordDedupKey(key);
    }

    for (const [bizId, list] of Object.entries(parsed.eventsByBusiness || {})) {
      if (!isValidBusinessId(bizId) || !Array.isArray(list)) continue;
      const cleanList = list
        .filter((ev) => ev && ev.businessId === bizId && typeof ev.id === 'string')
        .slice(0, MAX_EVENTS_PER_BUSINESS);
      tenantEvents.set(bizId, cleanList);
      // Rebuild latest status lookup from persisted events (oldest -> newest so newest wins)
      for (let i = cleanList.length - 1; i >= 0; i -= 1) {
        const ev = cleanList[i];
        if (ev.eventType === 'status') {
          messageStatusStore.set(`${bizId}::${ev.messageId}`, ev);
        }
      }
    }
  } catch {
    // Do not crash server on corrupted/wrong-key events vault
  }
}

function persistEventsVaultIfConfigured() {
  const { configured } = getEncryptionKeyInfo();
  if (!configured) return;
  if (!EVENTS_VAULT_FILE.startsWith(VAULT_DIR + path.sep)) return;
  fs.mkdirSync(VAULT_DIR, { recursive: true, mode: 0o700 });
  const eventsByBusiness: Record<string, TenantWebhookEventRecord[]> = {};
  for (const [bizId, list] of tenantEvents.entries()) {
    eventsByBusiness[bizId] = list;
  }
  const payload: SerializedEventsVault = {
    eventsByBusiness,
    dedupKeys: Array.from(processedEventKeys),
  };
  const encryptedBlob = encryptToken(JSON.stringify(payload));
  const tmpFile = path.resolve(VAULT_DIR, `whatsapp-webhook-events.${process.pid}.tmp`);
  if (!tmpFile.startsWith(VAULT_DIR + path.sep)) return;
  fs.writeFileSync(tmpFile, JSON.stringify(encryptedBlob), { mode: 0o600, encoding: 'utf8' });
  fs.renameSync(tmpFile, EVENTS_VAULT_FILE);
}

export function getTenantConnection(businessId: string): TenantWhatsAppRecord | null {
  loadVaultIfConfigured();
  if (!isValidBusinessId(businessId)) return null;
  return tenants.get(businessId) || null;
}

export function findBusinessIdByPhoneNumberId(phoneNumberId: string): string | null {
  loadVaultIfConfigured();
  return phoneNumberIdIndex.get(phoneNumberId) || null;
}

export function saveTenantConnection(record: TenantWhatsAppRecord): void {
  loadVaultIfConfigured();
  // Prevent two different businesses from silently hijacking the same Phone Number ID
  const existingOwner = phoneNumberIdIndex.get(record.phoneNumberId);
  if (existingOwner && existingOwner !== record.businessId) {
    throw new Error(
      'This WhatsApp Phone Number ID is already connected to another DeliverPin business.'
    );
  }
  tenants.set(record.businessId, record);
  rebuildIndex();
  persistVaultIfConfigured();
}

export function deleteTenantConnection(businessId: string): boolean {
  loadVaultIfConfigured();
  const existed = tenants.delete(businessId);
  if (existed) {
    rebuildIndex();
    persistVaultIfConfigured();
  }
  return existed;
}

export function toPublicStatus(businessId: string): PublicTenantWhatsAppStatus {
  const rec = getTenantConnection(businessId);
  const { persistenceMode } = getEncryptionKeyInfo();
  if (!rec) {
    return {
      businessId,
      connected: false,
      status: 'disconnected',
      connectionMethod: null,
      wabaId: null,
      phoneNumberId: null,
      displayPhoneNumber: null,
      verifiedName: null,
      qualityRating: null,
      webhookSubscribed: false,
      connectedAt: null,
      updatedAt: null,
      lastError: null,
      persistenceMode,
    };
  }
  return {
    businessId: rec.businessId,
    connected: true,
    status: rec.lastError ? 'error' : 'connected',
    connectionMethod: rec.connectionMethod,
    wabaId: rec.wabaId,
    phoneNumberId: rec.phoneNumberId,
    displayPhoneNumber: rec.displayPhoneNumber,
    verifiedName: rec.verifiedName,
    qualityRating: rec.qualityRating,
    webhookSubscribed: rec.webhookSubscribed,
    connectedAt: rec.connectedAt,
    updatedAt: rec.updatedAt,
    lastError: rec.lastError,
    persistenceMode,
  };
}

export function recordTenantIncomingMessage(event: TenantIncomingMessageEvent): StoreWebhookResult {
  loadEventsVaultIfConfigured();
  if (!isValidBusinessId(event.businessId)) {
    return { stored: false, duplicate: false };
  }
  const dedupKey = event.id || `msg:${event.businessId}:${event.messageId}`;
  if (processedEventKeys.has(dedupKey)) {
    return { stored: false, duplicate: true };
  }
  const record: TenantIncomingMessageEvent = {
    ...event,
    id: dedupKey,
    eventType: 'message',
  };
  recordDedupKey(dedupKey);
  appendTenantEvent(event.businessId, record);
  persistEventsVaultIfConfigured();
  return { stored: true, duplicate: false };
}

export function recordTenantWebhookStatus(event: TenantWebhookStatusEvent): StoreWebhookResult {
  loadEventsVaultIfConfigured();
  if (!event.businessId || !isValidBusinessId(event.businessId)) {
    return { stored: false, duplicate: false };
  }
  const dedupKey =
    event.id || `status:${event.businessId}:${event.messageId}:${event.status}:${event.timestamp}`;
  if (processedEventKeys.has(dedupKey)) {
    return { stored: false, duplicate: true };
  }

  const record: TenantWebhookStatusEvent & {
    id: string;
    eventType: 'status';
    businessId: string;
    receivedAt: number;
  } = {
    ...event,
    id: dedupKey,
    eventType: 'status',
    businessId: event.businessId,
    receivedAt: event.receivedAt || Date.now(),
  };

  recordDedupKey(dedupKey);
  messageStatusStore.set(`${event.businessId}::${event.messageId}`, record);
  if (messageStatusStore.size > 2000) {
    const firstKey = messageStatusStore.keys().next().value;
    if (firstKey) messageStatusStore.delete(firstKey);
  }
  appendTenantEvent(event.businessId, record);
  persistEventsVaultIfConfigured();
  return { stored: true, duplicate: false };
}

export function getTenantWebhookStatus(
  businessId: string,
  messageId: string
): TenantWebhookStatusEvent | null {
  loadEventsVaultIfConfigured();
  if (!isValidBusinessId(businessId)) return null;
  const evt = messageStatusStore.get(`${businessId}::${messageId}`);
  if (!evt || evt.businessId !== businessId) return null;
  return evt;
}

export function listTenantWebhookEvents(
  businessId: string,
  options?: { type?: 'message' | 'status'; limit?: number }
): TenantWebhookEventRecord[] {
  loadEventsVaultIfConfigured();
  if (!isValidBusinessId(businessId)) return [];
  const all = tenantEvents.get(businessId) || [];
  const filtered = options?.type ? all.filter((ev) => ev.eventType === options.type) : all;
  const limit = Math.max(1, Math.min(200, Number(options?.limit) || 50));
  return filtered.slice(0, limit);
}

/**
 * Clears ONLY a test business's webhook events & dedup keys (used by automated isolation tests).
 */
export function purgeTenantWebhookEventsForTest(businessId: string): void {
  loadEventsVaultIfConfigured();
  const list = tenantEvents.get(businessId) || [];
  for (const ev of list) {
    processedEventKeys.delete(ev.id);
    if (ev.eventType === 'status') {
      messageStatusStore.delete(`${businessId}::${ev.messageId}`);
    }
  }
  tenantEvents.delete(businessId);
}

// --- Server-Side Firebase Auth & Business Membership Verification ---
interface FirebaseClientConfig {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId: string;
}

let cachedFirebaseCfg: FirebaseClientConfig | null = null;

function getFirebaseConfig(): FirebaseClientConfig | null {
  if (cachedFirebaseCfg) return cachedFirebaseCfg;
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    const raw = fs.readFileSync(cfgPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<FirebaseClientConfig>;
    if (parsed.projectId && parsed.apiKey && parsed.firestoreDatabaseId) {
      cachedFirebaseCfg = {
        projectId: parsed.projectId,
        apiKey: parsed.apiKey,
        firestoreDatabaseId: parsed.firestoreDatabaseId,
      };
      return cachedFirebaseCfg;
    }
  } catch {
    return null;
  }
  return null;
}

export interface VerifiedBusinessCaller {
  uid: string;
  email: string;
  role: 'owner' | 'staff' | 'rider';
}

export async function verifyBusinessAccess(
  req: Request,
  businessId: string,
  allowedRoles: Array<'owner' | 'staff' | 'rider'>
): Promise<{ caller?: VerifiedBusinessCaller; statusCode?: number; error?: string }> {
  if (!isValidBusinessId(businessId)) {
    return { statusCode: 400, error: 'Invalid business ID.' };
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { statusCode: 401, error: 'Sign in with Google is required to access business WhatsApp settings.' };
  }
  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    return { statusCode: 401, error: 'Missing Firebase ID token.' };
  }

  const fb = getFirebaseConfig();
  if (!fb) {
    return { statusCode: 503, error: 'Firebase project configuration is unavailable on the server.' };
  }

  // 1. Verify Firebase ID Token directly with Google Identity Toolkit
  let uid = '';
  let email = '';
  try {
    const lookupRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(fb.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!lookupRes.ok) {
      return { statusCode: 401, error: 'Invalid or expired authentication session. Please sign in again.' };
    }
    const lookupData = (await lookupRes.json()) as {
      users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
    };
    const user = lookupData.users?.[0];
    if (!user?.localId) {
      return { statusCode: 401, error: 'Unable to verify authenticated account.' };
    }
    uid = user.localId;
    email = user.email || '';
  } catch {
    return { statusCode: 502, error: 'Unable to verify authentication token with Firebase Auth.' };
  }

  // 2. Verify active membership & role inside this EXACT businessId via Firestore REST
  // (Passing the caller's own Bearer ID token enforces firestore.rules!)
  const memberDocUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(fb.projectId)}/databases/${encodeURIComponent(fb.firestoreDatabaseId)}/documents/businesses/${encodeURIComponent(businessId)}/members/${encodeURIComponent(uid)}`;
  try {
    const memRes = await fetch(memberDocUrl, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (memRes.status === 403 || memRes.status === 404) {
      return { statusCode: 403, error: 'You do not have active membership in this business.' };
    }
    if (!memRes.ok) {
      return { statusCode: 502, error: 'Unable to verify business membership permissions.' };
    }
    const memData = (await memRes.json()) as {
      fields?: {
        status?: { stringValue?: string };
        role?: { stringValue?: string };
      };
    };
    const status = memData.fields?.status?.stringValue;
    const role = memData.fields?.role?.stringValue as 'owner' | 'staff' | 'rider' | undefined;
    if (status !== 'active' || !role) {
      return { statusCode: 403, error: 'Your business membership is inactive.' };
    }
    if (!allowedRoles.includes(role)) {
      return {
        statusCode: 403,
        error: `This action requires one of the following roles: ${allowedRoles.join(', ')}.`,
      };
    }
    return { caller: { uid, email, role } };
  } catch {
    return { statusCode: 502, error: 'Network error verifying business membership.' };
  }
}
