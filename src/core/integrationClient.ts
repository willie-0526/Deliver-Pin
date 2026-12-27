/**
 * Real server-side integration client for:
 * - Team invitation emails (Resend)
 * - Multi-tenant per-business Meta WhatsApp Business Platform (Embedded Signup + Cloud API)
 *
 * Security notes:
 * - Never embeds API keys, Meta App Secret, or permanent WhatsApp access tokens in client code.
 * - Attaches the signed-in user's Firebase ID token as Authorization: Bearer <token>
 *   for every per-business WhatsApp route so the server enforces role & tenant isolation.
 */
import { auth } from './firebase';
import { resolveApiUrl, resolvePublicAppBaseUrl } from './apiConfig';
import type { InvitationPreview } from './types';

export interface IntegrationHealthResponse {
  email: {
    provider: string;
    configured: boolean;
    hasApiKey: boolean;
    hasFromAddress: boolean;
    hasAppUrl: boolean;
    missingEnvVars: string[];
  };
  whatsappPlatform: {
    architecture: 'multi_tenant_per_business';
    provider: string;
    embeddedSignupConfigured: boolean;
    hasAppId: boolean;
    hasEmbeddedSignupConfigId: boolean;
    hasAppSecret: boolean;
    hasWebhookVerifyToken: boolean;
    hasEncryptionKey: boolean;
    persistenceMode: 'encrypted_disk' | 'memory_only';
    missingPlatformEnvVars: string[];
  };
  appLinks?: {
    configured: boolean;
    endpoint: string;
    packageName: string;
    publicAppHostConfigured: boolean;
    hasSha256Fingerprints: boolean;
    missingEnvVars: string[];
  };
}

export interface WhatsAppPlatformConfig {
  embeddedSignupConfigured: boolean;
  metaAppId: string | null;
  embeddedSignupConfigId: string | null;
  missingPlatformEnvVars: string[];
}

export interface TenantWhatsAppConnection {
  businessId: string;
  connected: boolean;
  connectionMethod: 'embedded_signup' | 'byo_meta_credentials' | null;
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

export interface TenantWhatsAppWebhookEvent {
  businessId: string;
  phoneNumberId: string | null;
  messageId: string;
  recipientId: string;
  status: string;
  timestamp: number;
  errorTitle?: string;
}

async function getBearerHeaders(includeJson = false): Promise<HeadersInit | null> {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    const idToken = await user.getIdToken();
    return {
      Authorization: `Bearer ${idToken}`,
      Accept: 'application/json',
      ...(includeJson ? { 'Content-Type': 'application/json' } : {}),
    };
  } catch {
    return null;
  }
}

export async function fetchIntegrationHealth(): Promise<IntegrationHealthResponse | null> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;
  const resolved = resolveApiUrl('/api/health/integrations');
  if (!resolved.url) return null;
  try {
    const res = await fetch(resolved.url, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    return (await res.json()) as IntegrationHealthResponse;
  } catch {
    return null;
  }
}

export async function fetchWhatsAppPlatformConfig(): Promise<WhatsAppPlatformConfig | null> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;
  const resolved = resolveApiUrl('/api/whatsapp/platform-config');
  if (!resolved.url) return null;
  try {
    const res = await fetch(resolved.url, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    return (await res.json()) as WhatsAppPlatformConfig;
  } catch {
    return null;
  }
}

export async function fetchTenantWhatsAppConnection(businessId: string): Promise<{
  ok: boolean;
  connection: TenantWhatsAppConnection | null;
  error?: string;
}> {
  if (!businessId) return { ok: false, connection: null, error: 'Missing business workspace ID.' };
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { ok: false, connection: null, error: 'Offline — reconnect to verify business WhatsApp status.' };
  }
  const resolved = resolveApiUrl(`/api/businesses/${encodeURIComponent(businessId)}/whatsapp/connection`);
  if (!resolved.url) {
    return { ok: false, connection: null, error: resolved.error || 'DeliverPin backend API URL is not configured.' };
  }
  const headers = await getBearerHeaders(false);
  if (!headers) {
    return { ok: false, connection: null, error: 'Sign in with Google to view this business’s WhatsApp connection.' };
  }
  try {
    const res = await fetch(resolved.url, { headers });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      connection?: TenantWhatsAppConnection;
      error?: string;
    };
    if (!res.ok || !data.ok || !data.connection) {
      return {
        ok: false,
        connection: null,
        error: data.error || `Unable to load WhatsApp connection (HTTP ${res.status}).`,
      };
    }
    return { ok: true, connection: data.connection };
  } catch (err) {
    return {
      ok: false,
      connection: null,
      error: err instanceof Error ? err.message : 'Unable to reach DeliverPin server.',
    };
  }
}

export async function exchangeEmbeddedSignupCode(
  businessId: string,
  payload: { code: string; wabaId: string; phoneNumberId: string }
): Promise<{
  ok: boolean;
  connection: TenantWhatsAppConnection | null;
  missingPlatformEnvVars?: string[];
  error?: string;
}> {
  const resolved = resolveApiUrl(
    `/api/businesses/${encodeURIComponent(businessId)}/whatsapp/embedded-signup/exchange`
  );
  if (!resolved.url) {
    return { ok: false, connection: null, error: resolved.error || 'DeliverPin backend API URL is not configured.' };
  }
  const headers = await getBearerHeaders(true);
  if (!headers) {
    return { ok: false, connection: null, error: 'Owner sign-in session is required.' };
  }
  try {
    const res = await fetch(resolved.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      connection?: TenantWhatsAppConnection;
      missingPlatformEnvVars?: string[];
      error?: string;
    };
    if (!res.ok || !data.ok || !data.connection) {
      return {
        ok: false,
        connection: null,
        missingPlatformEnvVars: data.missingPlatformEnvVars,
        error: data.error || `Meta Embedded Signup exchange failed (HTTP ${res.status}).`,
      };
    }
    return { ok: true, connection: data.connection };
  } catch (err) {
    return {
      ok: false,
      connection: null,
      error: err instanceof Error ? err.message : 'Unable to reach DeliverPin server.',
    };
  }
}

export async function connectTenantWhatsAppManual(
  businessId: string,
  payload: { wabaId: string; phoneNumberId: string; accessToken: string }
): Promise<{
  ok: boolean;
  connection: TenantWhatsAppConnection | null;
  error?: string;
}> {
  const resolved = resolveApiUrl(
    `/api/businesses/${encodeURIComponent(businessId)}/whatsapp/connect-manual`
  );
  if (!resolved.url) {
    return { ok: false, connection: null, error: resolved.error || 'DeliverPin backend API URL is not configured.' };
  }
  const headers = await getBearerHeaders(true);
  if (!headers) {
    return { ok: false, connection: null, error: 'Owner sign-in session is required.' };
  }
  try {
    const res = await fetch(resolved.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      connection?: TenantWhatsAppConnection;
      error?: string;
    };
    if (!res.ok || !data.ok || !data.connection) {
      return {
        ok: false,
        connection: null,
        error: data.error || `Could not verify and save credentials (HTTP ${res.status}).`,
      };
    }
    return { ok: true, connection: data.connection };
  } catch (err) {
    return {
      ok: false,
      connection: null,
      error: err instanceof Error ? err.message : 'Unable to reach DeliverPin server.',
    };
  }
}

export async function disconnectTenantWhatsApp(businessId: string): Promise<{
  ok: boolean;
  connection: TenantWhatsAppConnection | null;
  error?: string;
}> {
  const resolved = resolveApiUrl(
    `/api/businesses/${encodeURIComponent(businessId)}/whatsapp/connection`
  );
  if (!resolved.url) {
    return { ok: false, connection: null, error: resolved.error || 'DeliverPin backend API URL is not configured.' };
  }
  const headers = await getBearerHeaders(false);
  if (!headers) {
    return { ok: false, connection: null, error: 'Owner sign-in session is required.' };
  }
  try {
    const res = await fetch(resolved.url, {
      method: 'DELETE',
      headers,
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      connection?: TenantWhatsAppConnection;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        connection: null,
        error: data.error || `Failed to disconnect WhatsApp account (HTTP ${res.status}).`,
      };
    }
    return { ok: true, connection: data.connection ?? null };
  } catch (err) {
    return {
      ok: false,
      connection: null,
      error: err instanceof Error ? err.message : 'Unable to reach DeliverPin server.',
    };
  }
}

export interface SendInvitationEmailResponse {
  ok: boolean;
  emailStatus: 'accepted_by_provider' | 'not_configured' | 'failed';
  provider?: string;
  providerMessageId?: string | null;
  providerStatus?: number;
  acceptedAt?: number;
  missingEnvVars?: string[];
  error?: string;
}

export async function requestInvitationEmail(payload: {
  invitationId: string;
  businessName: string;
  invitedByName: string;
  inviteeName?: string;
  inviteeEmail: string;
  roleLabel: string;
  message?: string;
  expiresAt?: number;
}): Promise<SendInvitationEmailResponse> {
  const resolved = resolveApiUrl('/api/invitations/send-email');
  if (!resolved.url) {
    return {
      ok: false,
      emailStatus: 'not_configured',
      error: resolved.error || 'DeliverPin backend API URL is not configured.',
    };
  }
  try {
    const origin = resolvePublicAppBaseUrl();
    const res = await fetch(resolved.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...payload,
        inviteUrl: origin ? `${origin}/?invite=${encodeURIComponent(payload.invitationId)}` : undefined,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as SendInvitationEmailResponse;
    return {
      ok: Boolean(data.ok),
      emailStatus: data.emailStatus || (res.ok ? 'accepted_by_provider' : 'failed'),
      provider: data.provider,
      providerMessageId: data.providerMessageId ?? null,
      providerStatus: data.providerStatus ?? res.status,
      acceptedAt: data.acceptedAt,
      missingEnvVars: data.missingEnvVars,
      error: data.error,
    };
  } catch (err) {
    return {
      ok: false,
      emailStatus: 'failed',
      error: err instanceof Error ? err.message : 'Unable to reach the invitation email server.',
    };
  }
}

export type InviteCodeErrorReason =
  | 'invalid_code'
  | 'invalid_format'
  | 'expired'
  | 'already_used'
  | 'revoked'
  | 'email_mismatch'
  | 'email_unverified'
  | 'unauthenticated'
  | 'rate_limited'
  | 'not_configured'
  | 'network_error';

export interface ValidateInvitationCodeResponse {
  ok: boolean;
  preview?: InvitationPreview;
  invitationSummary?: {
    invitationId: string;
    businessId: string;
    role: 'staff' | 'rider';
    hasRiderAccess: boolean;
    expiresAt: number;
  };
  reason?: InviteCodeErrorReason;
  maskedEmail?: string;
  error?: string;
}

export async function validateInvitationCode(rawCode: string): Promise<ValidateInvitationCodeResponse> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      ok: false,
      reason: 'network_error',
      error: 'An internet connection is required to validate an invitation code.',
    };
  }
  const resolved = resolveApiUrl('/api/invitations/validate-code');
  if (!resolved.url) {
    return {
      ok: false,
      reason: 'not_configured',
      error: resolved.error || 'DeliverPin backend API URL is not configured.',
    };
  }
  const headers = await getBearerHeaders(true);
  if (!headers) {
    return {
      ok: false,
      reason: 'unauthenticated',
      error: 'Sign in with Google before entering an invitation code.',
    };
  }
  try {
    const res = await fetch(resolved.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ code: rawCode }),
    });
    const data = (await res.json().catch(() => ({}))) as ValidateInvitationCodeResponse;
    if (!res.ok || !data.ok || !data.preview) {
      return {
        ok: false,
        reason: data.reason || (res.status === 401 ? 'unauthenticated' : res.status === 429 ? 'rate_limited' : 'invalid_code'),
        maskedEmail: data.maskedEmail,
        error: data.error || `Unable to validate invitation code (HTTP ${res.status}).`,
      };
    }
    return {
      ok: true,
      preview: data.preview,
      invitationSummary: data.invitationSummary,
    };
  } catch (err) {
    return {
      ok: false,
      reason: 'network_error',
      error: err instanceof Error ? err.message : 'Unable to reach DeliverPin server.',
    };
  }
}

export interface SendWhatsAppCloudResponse {
  ok: boolean;
  status: 'accepted_by_provider' | 'not_connected' | 'not_configured' | 'failed';
  provider?: string;
  senderPhoneNumber?: string | null;
  providerMessageId?: string | null;
  providerCode?: number;
  acceptedAt?: number;
  error?: string;
}

export async function requestTenantWhatsAppSend(
  businessId: string,
  payload: {
    to: string;
    message?: string;
    templateName?: string;
    templateLanguage?: string;
    consentConfirmed: boolean;
  }
): Promise<SendWhatsAppCloudResponse> {
  const resolved = resolveApiUrl(
    `/api/businesses/${encodeURIComponent(businessId)}/whatsapp/send`
  );
  if (!resolved.url) {
    return {
      ok: false,
      status: 'not_configured',
      error: resolved.error || 'DeliverPin backend API URL is not configured.',
    };
  }
  const headers = await getBearerHeaders(true);
  if (!headers) {
    return {
      ok: false,
      status: 'failed',
      error: 'Please sign in with Google to send via this business’s WhatsApp Cloud API.',
    };
  }
  try {
    const res = await fetch(resolved.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as SendWhatsAppCloudResponse;
    return {
      ok: Boolean(data.ok),
      status: data.status || (res.ok ? 'accepted_by_provider' : 'failed'),
      provider: data.provider,
      senderPhoneNumber: data.senderPhoneNumber ?? null,
      providerMessageId: data.providerMessageId ?? null,
      providerCode: data.providerCode,
      acceptedAt: data.acceptedAt,
      error: data.error,
    };
  } catch (err) {
    return {
      ok: false,
      status: 'failed',
      error: err instanceof Error ? err.message : 'Unable to reach the WhatsApp Business API server.',
    };
  }
}

export async function fetchTenantWhatsAppMessageStatus(
  businessId: string,
  messageId: string
): Promise<{ ok: boolean; event: TenantWhatsAppWebhookEvent | null; error?: string }> {
  const resolved = resolveApiUrl(
    `/api/businesses/${encodeURIComponent(businessId)}/whatsapp/status/${encodeURIComponent(messageId)}`
  );
  if (!resolved.url) {
    return { ok: false, event: null, error: resolved.error || 'DeliverPin backend API URL is not configured.' };
  }
  const headers = await getBearerHeaders(false);
  if (!headers) return { ok: false, event: null, error: 'Authentication required.' };
  try {
    const res = await fetch(resolved.url, { headers });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      event?: TenantWhatsAppWebhookEvent;
      error?: string;
    };
    if (!res.ok || !data.ok || !data.event) {
      return { ok: false, event: null, error: data.error || 'Status not found.' };
    }
    return { ok: true, event: data.event };
  } catch (err) {
    return {
      ok: false,
      event: null,
      error: err instanceof Error ? err.message : 'Network error.',
    };
  }
}
