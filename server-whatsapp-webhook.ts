/**
 * Meta WhatsApp Cloud API Webhook Handler (Multi-Tenant)
 *
 * Canonical public endpoint:  /webhooks/whatsapp (GET + POST)
 * Compatibility alias:        /api/whatsapp/webhook (GET + POST)
 *
 * Security guarantees:
 * - GET challenge verification fails closed (503) when META_WEBHOOK_VERIFY_TOKEN is unset,
 *   uses timing-safe SHA-256 digest comparison, and returns text/plain challenge on HTTP 200.
 * - POST ingestion fails closed (503) when META_APP_SECRET is unset, requires a valid
 *   `x-hub-signature-256` HMAC-SHA256 signature computed over the raw request body using
 *   `crypto.timingSafeEqual`.
 * - Maps every webhook change strictly by `value.metadata.phone_number_id` -> `businessId`.
 *   Unknown phone numbers are ignored without storing data under any business.
 * - Deduplicates incoming messages (`msg:<businessId>:<messageId>`) and status updates
 *   (`status:<businessId>:<messageId>:<status>:<timestamp>`) to prevent duplicate processing
 *   while preserving distinct lifecycle transitions (sent -> delivered -> read).
 */

import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import {
  findBusinessIdByPhoneNumberId,
  recordTenantIncomingMessage,
  recordTenantWebhookStatus,
} from './server-whatsapp-store';

export interface WebhookRuntimeConfig {
  appSecret: string;
  webhookVerifyToken: string;
}

export interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

function timingSafeEqualString(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function verifyMetaWebhookChallenge(
  query: Request['query'],
  verifyToken: string
): { ok: boolean; statusCode: number; body: string } {
  if (!verifyToken) {
    return {
      ok: false,
      statusCode: 503,
      body: 'META_WEBHOOK_VERIFY_TOKEN not configured',
    };
  }

  const mode = typeof query['hub.mode'] === 'string' ? query['hub.mode'] : '';
  const token = typeof query['hub.verify_token'] === 'string' ? query['hub.verify_token'] : '';
  const challenge = typeof query['hub.challenge'] === 'string' ? query['hub.challenge'] : '';

  if (mode !== 'subscribe' || !token) {
    return { ok: false, statusCode: 403, body: 'Forbidden' };
  }

  if (!timingSafeEqualString(token, verifyToken)) {
    return { ok: false, statusCode: 403, body: 'Forbidden' };
  }

  if (!challenge) {
    return { ok: false, statusCode: 400, body: 'Missing hub.challenge' };
  }

  return { ok: true, statusCode: 200, body: challenge };
}

export function verifyMetaWebhookSignature(
  rawBody: Buffer | undefined,
  signatureHeader: string | string[] | undefined,
  appSecret: string
): { ok: boolean; statusCode?: number; error?: string } {
  if (!appSecret) {
    return {
      ok: false,
      statusCode: 503,
      error: 'META_APP_SECRET not configured',
    };
  }

  if (typeof signatureHeader !== 'string' || !signatureHeader.startsWith('sha256=') || !rawBody) {
    return {
      ok: false,
      statusCode: 401,
      error: 'Missing x-hub-signature-256 header or raw body',
    };
  }

  const providedHex = signatureHeader.slice(7).trim();
  if (!/^[0-9a-fA-F]{64}$/.test(providedHex)) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Malformed webhook signature',
    };
  }

  const expectedHex = crypto
    .createHmac('sha256', appSecret)
    .update(rawBody)
    .digest('hex');

  const providedBuf = Buffer.from(providedHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Invalid webhook signature',
    };
  }

  return { ok: true };
}

interface MetaWebhookMessage {
  id?: string;
  from?: string;
  timestamp?: string;
  type?: string;
  context?: { id?: string };
  text?: { body?: string };
  button?: { text?: string; payload?: string };
  interactive?: {
    type?: string;
    button_reply?: { id?: string; title?: string };
    list_reply?: { id?: string; title?: string };
  };
  location?: {
    latitude?: number;
    longitude?: number;
    name?: string;
    address?: string;
  };
  image?: { id?: string; mime_type?: string; caption?: string };
  document?: { id?: string; mime_type?: string; filename?: string; caption?: string };
  audio?: { id?: string; mime_type?: string };
  video?: { id?: string; mime_type?: string; caption?: string };
}

interface MetaWebhookStatus {
  id?: string;
  recipient_id?: string;
  status?: string;
  timestamp?: string;
  errors?: Array<{ code?: number; title?: string }>;
}

interface MetaWebhookPayload {
  object?: string;
  entry?: Array<{
    id?: string;
    changes?: Array<{
      field?: string;
      value?: {
        messaging_product?: string;
        metadata?: {
          display_phone_number?: string;
          phone_number_id?: string;
        };
        contacts?: Array<{
          wa_id?: string;
          profile?: { name?: string };
        }>;
        messages?: MetaWebhookMessage[];
        statuses?: MetaWebhookStatus[];
      };
    }>;
  }>;
}

function summarizeIncomingMessage(msg: MetaWebhookMessage): {
  textBody: string | null;
  rawSummary: Record<string, unknown>;
} {
  const type = typeof msg.type === 'string' ? msg.type : 'unknown';

  if (type === 'text' && msg.text?.body) {
    const body = String(msg.text.body).slice(0, 4096);
    return { textBody: body, rawSummary: { type: 'text' } };
  }

  if (type === 'button' && msg.button) {
    const text = msg.button.text ? String(msg.button.text).slice(0, 512) : null;
    return {
      textBody: text,
      rawSummary: {
        type: 'button',
        payload: msg.button.payload ? String(msg.button.payload).slice(0, 256) : null,
      },
    };
  }

  if (type === 'interactive' && msg.interactive) {
    const reply = msg.interactive.button_reply || msg.interactive.list_reply;
    return {
      textBody: reply?.title ? String(reply.title).slice(0, 512) : null,
      rawSummary: {
        type: 'interactive',
        interactiveType: msg.interactive.type || null,
        replyId: reply?.id ? String(reply.id).slice(0, 256) : null,
      },
    };
  }

  if (type === 'location' && msg.location) {
    return {
      textBody: msg.location.name || msg.location.address || null,
      rawSummary: {
        type: 'location',
        latitude: typeof msg.location.latitude === 'number' ? msg.location.latitude : null,
        longitude: typeof msg.location.longitude === 'number' ? msg.location.longitude : null,
        name: msg.location.name ? String(msg.location.name).slice(0, 256) : null,
        address: msg.location.address ? String(msg.location.address).slice(0, 512) : null,
      },
    };
  }

  if (type === 'image' && msg.image) {
    return {
      textBody: msg.image.caption ? String(msg.image.caption).slice(0, 1024) : null,
      rawSummary: {
        type: 'image',
        mediaId: msg.image.id ? String(msg.image.id).slice(0, 128) : null,
        mimeType: msg.image.mime_type || null,
      },
    };
  }

  if (type === 'document' && msg.document) {
    return {
      textBody: msg.document.caption ? String(msg.document.caption).slice(0, 1024) : null,
      rawSummary: {
        type: 'document',
        mediaId: msg.document.id ? String(msg.document.id).slice(0, 128) : null,
        mimeType: msg.document.mime_type || null,
        filename: msg.document.filename ? String(msg.document.filename).slice(0, 256) : null,
      },
    };
  }

  if (type === 'video' && msg.video) {
    return {
      textBody: msg.video.caption ? String(msg.video.caption).slice(0, 1024) : null,
      rawSummary: {
        type: 'video',
        mediaId: msg.video.id ? String(msg.video.id).slice(0, 128) : null,
        mimeType: msg.video.mime_type || null,
      },
    };
  }

  if (type === 'audio' && msg.audio) {
    return {
      textBody: null,
      rawSummary: {
        type: 'audio',
        mediaId: msg.audio.id ? String(msg.audio.id).slice(0, 128) : null,
        mimeType: msg.audio.mime_type || null,
      },
    };
  }

  return { textBody: null, rawSummary: { type } };
}

export interface WebhookProcessSummary {
  ignored: boolean;
  storedMessages: number;
  duplicateMessages: number;
  storedStatuses: number;
  duplicateStatuses: number;
  unmatchedEvents: number;
  matchedBusinessIds: string[];
}

export function processMetaWebhookPayload(
  payload: MetaWebhookPayload | null | undefined,
  lookupBusinessByPhoneId: (phoneNumberId: string) => string | null = findBusinessIdByPhoneNumberId
): WebhookProcessSummary {
  const summary: WebhookProcessSummary = {
    ignored: false,
    storedMessages: 0,
    duplicateMessages: 0,
    storedStatuses: 0,
    duplicateStatuses: 0,
    unmatchedEvents: 0,
    matchedBusinessIds: [],
  };

  if (!payload || payload.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) {
    summary.ignored = true;
    return summary;
  }

  const matchedSet = new Set<string>();
  const now = Date.now();

  for (const entry of payload.entry) {
    const wabaId = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : null;
    for (const change of entry.changes || []) {
      if (change.field && change.field !== 'messages') continue;
      const value = change.value;
      if (!value) continue;

      const phoneNumberId =
        typeof value.metadata?.phone_number_id === 'string'
          ? value.metadata.phone_number_id.trim()
          : '';
      const messages = Array.isArray(value.messages) ? value.messages : [];
      const statuses = Array.isArray(value.statuses) ? value.statuses : [];

      if (!phoneNumberId) {
        summary.unmatchedEvents += messages.length + statuses.length;
        continue;
      }

      const ownerBusinessId = lookupBusinessByPhoneId(phoneNumberId);
      if (!ownerBusinessId) {
        // Strict business isolation: never route unknown Phone Number IDs into another tenant
        summary.unmatchedEvents += messages.length + statuses.length;
        continue;
      }

      matchedSet.add(ownerBusinessId);

      // Build wa_id -> profile name lookup for incoming messages
      const contactNames = new Map<string, string>();
      for (const c of value.contacts || []) {
        if (c.wa_id && c.profile?.name) {
          contactNames.set(String(c.wa_id), String(c.profile.name).slice(0, 200));
        }
      }

      // 1. Incoming WhatsApp messages
      for (const msg of messages) {
        const messageId = typeof msg.id === 'string' ? msg.id.trim() : '';
        const from = typeof msg.from === 'string' ? msg.from.trim() : '';
        if (!messageId || !from) continue;

        const tsSeconds = msg.timestamp ? Number(msg.timestamp) : NaN;
        const timestamp = Number.isFinite(tsSeconds) && tsSeconds > 0 ? tsSeconds * 1000 : now;
        const { textBody, rawSummary } = summarizeIncomingMessage(msg);

        const res = recordTenantIncomingMessage({
          id: `msg:${ownerBusinessId}:${messageId}`,
          eventType: 'message',
          businessId: ownerBusinessId,
          wabaId,
          phoneNumberId,
          messageId,
          from,
          senderProfileName: contactNames.get(from) || null,
          messageType: typeof msg.type === 'string' ? msg.type : 'unknown',
          textBody,
          contextMessageId: typeof msg.context?.id === 'string' ? msg.context.id : null,
          timestamp,
          receivedAt: now,
          rawSummary,
        });

        if (res.stored) summary.storedMessages += 1;
        if (res.duplicate) summary.duplicateMessages += 1;
      }

      // 2. Message delivery status updates (sent, delivered, read, failed)
      for (const st of statuses) {
        const messageId = typeof st.id === 'string' ? st.id.trim() : '';
        const status = typeof st.status === 'string' ? st.status.trim() : '';
        if (!messageId || !status) continue;

        const tsSeconds = st.timestamp ? Number(st.timestamp) : NaN;
        const timestamp = Number.isFinite(tsSeconds) && tsSeconds > 0 ? tsSeconds * 1000 : now;
        const err = st.errors?.[0];

        const res = recordTenantWebhookStatus({
          id: `status:${ownerBusinessId}:${messageId}:${status}:${timestamp}`,
          eventType: 'status',
          businessId: ownerBusinessId,
          wabaId,
          phoneNumberId,
          messageId,
          recipientId: typeof st.recipient_id === 'string' ? st.recipient_id : '',
          status,
          timestamp,
          receivedAt: now,
          errorTitle: err?.title ? String(err.title).slice(0, 300) : undefined,
          errorCode: typeof err?.code === 'number' ? err.code : undefined,
        });

        if (res.stored) summary.storedStatuses += 1;
        if (res.duplicate) summary.duplicateStatuses += 1;
      }
    }
  }

  summary.matchedBusinessIds = Array.from(matchedSet);
  return summary;
}

export function registerWhatsAppWebhookRoutes(
  app: Express,
  getConfig: () => WebhookRuntimeConfig
): void {
  const handleGet = (req: Request, res: Response) => {
    const cfg = getConfig();
    const result = verifyMetaWebhookChallenge(req.query, cfg.webhookVerifyToken);
    res.type('text/plain').status(result.statusCode).send(result.body);
  };

  const handlePost = (req: RawBodyRequest, res: Response) => {
    const cfg = getConfig();
    const sigCheck = verifyMetaWebhookSignature(
      req.rawBody,
      req.headers['x-hub-signature-256'],
      cfg.appSecret
    );
    if (!sigCheck.ok) {
      res.status(sigCheck.statusCode || 403).json({
        ok: false,
        error: sigCheck.error || 'Webhook signature verification failed.',
      });
      return;
    }

    const summary = processMetaWebhookPayload(req.body as MetaWebhookPayload);
    res.status(200).json({
      ok: true,
      ...summary,
    });
  };

  // Canonical Meta Cloud API webhook URL requested for DeliverPin
  app.get('/webhooks/whatsapp', handleGet);
  app.post('/webhooks/whatsapp', handlePost);

  // Backwards-compatible alias pointing to the exact same handler
  app.get('/api/whatsapp/webhook', handleGet);
  app.post('/api/whatsapp/webhook', handlePost);
}
