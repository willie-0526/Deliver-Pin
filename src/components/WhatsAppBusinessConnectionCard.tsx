import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  KeyRound,
  Loader2,
  ShieldCheck,
  Unlink,
} from 'lucide-react';
import {
  connectTenantWhatsAppManual,
  disconnectTenantWhatsApp,
  exchangeEmbeddedSignupCode,
  fetchTenantWhatsAppConnection,
  fetchWhatsAppPlatformConfig,
  type TenantWhatsAppConnection,
  type WhatsAppPlatformConfig,
} from '../core/integrationClient';

declare global {
  interface Window {
    FB?: {
      init: (params: {
        appId: string;
        autoLogAppEvents?: boolean;
        xfbml?: boolean;
        version: string;
      }) => void;
      login: (
        callback: (response: { authResponse?: { code?: string }; status?: string }) => void,
        options: Record<string, unknown>
      ) => void;
    };
    fbAsyncInit?: () => void;
  }
}

function isTrustedFacebookOrigin(origin: string): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'https:') return false;
    return parsed.hostname === 'www.facebook.com' || parsed.hostname.endsWith('.facebook.com');
  } catch {
    return false;
  }
}

function loadFacebookSdk(appId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.FB) {
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: true, version: 'v21.0' });
      resolve();
      return;
    }

    const existing = document.getElementById('facebook-jssdk') as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener('load', () => {
        if (window.FB) {
          window.FB.init({ appId, autoLogAppEvents: true, xfbml: true, version: 'v21.0' });
          resolve();
        } else {
          reject(new Error('Meta JavaScript SDK loaded without initializing FB.'));
        }
      });
      existing.addEventListener('error', () => reject(new Error('Failed to load Meta JavaScript SDK.')));
      return;
    }

    window.fbAsyncInit = () => {
      if (window.FB) {
        window.FB.init({ appId, autoLogAppEvents: true, xfbml: true, version: 'v21.0' });
        resolve();
      } else {
        reject(new Error('Meta JavaScript SDK failed to initialize.'));
      }
    };

    const script = document.createElement('script');
    script.id = 'facebook-jssdk';
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.async = true;
    script.defer = true;
    script.crossOrigin = 'anonymous';
    script.onerror = () => reject(new Error('Unable to load Meta Embedded Signup SDK (connect.facebook.net).'));
    document.head.appendChild(script);
  });
}

interface WhatsAppBusinessConnectionCardProps {
  businessId: string | null;
  businessName: string;
  isOwner: boolean;
  isOnline: boolean;
  onConnectionChange?: (conn: TenantWhatsAppConnection | null) => void;
}

export const WhatsAppBusinessConnectionCard: React.FC<WhatsAppBusinessConnectionCardProps> = ({
  businessId,
  businessName,
  isOwner,
  isOnline,
  onConnectionChange,
}) => {
  const [platformCfg, setPlatformCfg] = useState<WhatsAppPlatformConfig | null>(null);
  const [connection, setConnection] = useState<TenantWhatsAppConnection | null>(null);
  const [loading, setLoading] = useState(false);
  const [signupBusy, setSignupBusy] = useState(false);
  const [manualBusy, setManualBusy] = useState(false);
  const [disconnectBusy, setDisconnectBusy] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [showManual, setShowManual] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // BYO Meta credentials form state (access token cleared immediately after submit)
  const [manualWabaId, setManualWabaId] = useState('');
  const [manualPhoneId, setManualPhoneId] = useState('');
  const [manualToken, setManualToken] = useState('');

  // Refs holding latest Embedded Signup handshake pieces across async callbacks
  const sessionRef = useRef<{ wabaId: string | null; phoneNumberId: string | null }>({
    wabaId: null,
    phoneNumberId: null,
  });
  const codeRef = useRef<string | null>(null);
  const completingRef = useRef(false);

  const loadStatus = useCallback(async () => {
    if (!businessId || !isOnline) return;
    setLoading(true);
    setError(null);
    const [cfgRes, connRes] = await Promise.all([
      fetchWhatsAppPlatformConfig(),
      fetchTenantWhatsAppConnection(businessId),
    ]);
    setPlatformCfg(cfgRes);
    if (connRes.ok) {
      setConnection(connRes.connection);
      onConnectionChange?.(connRes.connection);
    } else if (connRes.error) {
      setConnection(null);
      onConnectionChange?.(null);
      setError(connRes.error);
    }
    setLoading(false);
  }, [businessId, isOnline, onConnectionChange]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const finalizeEmbeddedSignup = useCallback(async () => {
    if (!businessId || completingRef.current) return;
    const code = codeRef.current;
    const { wabaId, phoneNumberId } = sessionRef.current;
    if (!code || !wabaId || !phoneNumberId) return;

    completingRef.current = true;
    setSignupBusy(true);
    setError(null);
    setNotice('Exchanging Meta authorization code and verifying your WhatsApp Business number…');

    const res = await exchangeEmbeddedSignupCode(businessId, {
      code,
      wabaId,
      phoneNumberId,
    });
    codeRef.current = null;
    sessionRef.current = { wabaId: null, phoneNumberId: null };
    completingRef.current = false;
    setSignupBusy(false);

    if (res.ok && res.connection) {
      setConnection(res.connection);
      onConnectionChange?.(res.connection);
      setNotice(
        `Connected ${res.connection.displayPhoneNumber || res.connection.phoneNumberId} exclusively to ${businessName}.`
      );
    } else {
      setNotice(null);
      setError(res.error || 'Could not complete Meta Embedded Signup.');
    }
  }, [businessId, businessName, onConnectionChange]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedFacebookOrigin(event.origin)) return;
      let parsed: {
        type?: string;
        event?: string;
        data?: { waba_id?: string; phone_number_id?: string; error_message?: string };
      } | null = null;
      if (typeof event.data === 'string') {
        try {
          parsed = JSON.parse(event.data);
        } catch {
          return;
        }
      } else if (event.data && typeof event.data === 'object') {
        parsed = event.data;
      }
      if (!parsed || parsed.type !== 'WA_EMBEDDED_SIGNUP') return;

      if (parsed.event === 'FINISH' || parsed.event === 'FINISH_ONLY_WABA') {
        sessionRef.current = {
          wabaId: parsed.data?.waba_id ? String(parsed.data.waba_id) : null,
          phoneNumberId: parsed.data?.phone_number_id ? String(parsed.data.phone_number_id) : null,
        };
        if (parsed.event === 'FINISH_ONLY_WABA' && !sessionRef.current.phoneNumberId) {
          setSignupBusy(false);
          setError('Your WABA was selected, but no registered Phone Number ID was returned. Please finish adding a phone number in Meta and try again.');
          return;
        }
        void finalizeEmbeddedSignup();
      } else if (parsed.event === 'CANCEL') {
        setSignupBusy(false);
        setNotice('Meta Embedded Signup was cancelled before connecting.');
      } else if (parsed.event === 'ERROR') {
        setSignupBusy(false);
        setError(parsed.data?.error_message || 'Meta Embedded Signup reported an error.');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [finalizeEmbeddedSignup]);

  const startEmbeddedSignup = async () => {
    if (!businessId || !platformCfg?.embeddedSignupConfigured || !platformCfg.metaAppId || !platformCfg.embeddedSignupConfigId) {
      return;
    }
    setError(null);
    setNotice(null);
    setSignupBusy(true);
    codeRef.current = null;
    sessionRef.current = { wabaId: null, phoneNumberId: null };
    completingRef.current = false;

    try {
      await loadFacebookSdk(platformCfg.metaAppId);
      if (!window.FB) {
        throw new Error('Meta SDK is unavailable in this browser.');
      }
      window.FB.login(
        (response) => {
          const authCode = response?.authResponse?.code;
          if (!authCode) {
            setSignupBusy(false);
            return;
          }
          codeRef.current = authCode;
          void finalizeEmbeddedSignup();
        },
        {
          config_id: platformCfg.embeddedSignupConfigId,
          response_type: 'code',
          override_default_response_type: true,
          extras: {
            setup: {},
            featureType: '',
            sessionInfoVersion: '3',
          },
        }
      );
    } catch (err) {
      setSignupBusy(false);
      setError(err instanceof Error ? err.message : 'Unable to launch Meta Embedded Signup.');
    }
  };

  const handleManualConnect = async () => {
    if (!businessId) return;
    setError(null);
    setNotice(null);
    const tokenToSend = manualToken.trim();
    const wabaToSend = manualWabaId.trim();
    const phoneToSend = manualPhoneId.trim();
    // Clear raw token from component memory immediately
    setManualToken('');

    setManualBusy(true);
    const res = await connectTenantWhatsAppManual(businessId, {
      wabaId: wabaToSend,
      phoneNumberId: phoneToSend,
      accessToken: tokenToSend,
    });
    setManualBusy(false);

    if (res.ok && res.connection) {
      setConnection(res.connection);
      onConnectionChange?.(res.connection);
      setManualWabaId('');
      setManualPhoneId('');
      setShowManual(false);
      setNotice(
        `Verified and connected ${res.connection.displayPhoneNumber || res.connection.phoneNumberId} exclusively to ${businessName}.`
      );
    } else {
      setError(res.error || 'Could not verify these WhatsApp Business credentials.');
    }
  };

  const handleDisconnect = async () => {
    if (!businessId) return;
    setDisconnectBusy(true);
    setError(null);
    setNotice(null);
    const res = await disconnectTenantWhatsApp(businessId);
    setDisconnectBusy(false);
    setConfirmDisconnect(false);

    if (res.ok) {
      setConnection(res.connection);
      onConnectionChange?.(res.connection);
      setNotice(`Disconnected WhatsApp Business credentials for ${businessName}.`);
    } else {
      setError(res.error || 'Failed to disconnect WhatsApp Business account.');
    }
  };

  if (!businessId) {
    return (
      <div className="p-3 rounded-xl border border-slate-300 bg-slate-50 text-xs text-slate-700">
        Sign in with Google and select a business workspace to connect its own isolated WhatsApp Business Account.
      </div>
    );
  }

  const isConnected = Boolean(connection?.connected);
  const embeddedReady = Boolean(platformCfg?.embeddedSignupConfigured);
  const missingVars = platformCfg?.missingPlatformEnvVars || [
    'META_APP_ID',
    'META_EMBEDDED_SIGNUP_CONFIG_ID',
    'META_APP_SECRET',
  ];

  return (
    <div className="p-4 rounded-[22px] dp-glass-prominent space-y-3 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-0.5 min-w-0">
          <p className="font-bold text-[#0A1C3F] flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-[#0D9488] shrink-0" />
            <span>Business WhatsApp Connection</span>
          </p>
          <p className="text-[0.6875rem] text-slate-600">
            Isolated per business. Credentials belong exclusively to <strong>{businessName}</strong> and are encrypted server-side — never shared across businesses.
          </p>
        </div>
        <span
          className={`px-2 py-0.5 rounded text-[0.625rem] font-bold uppercase tracking-wide shrink-0 ${
            loading
              ? 'bg-slate-100 text-slate-600 border border-slate-300'
              : isConnected
                ? 'bg-teal-50 text-[#0F766E] border border-teal-300'
                : 'bg-slate-100 text-slate-700 border border-slate-300'
          }`}
        >
          {loading ? 'Checking…' : isConnected ? 'Connected' : 'Not Connected'}
        </span>
      </div>

      {!isOnline && (
        <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-[0.6875rem] text-slate-600">
          Reconnect to the internet to check or modify this business&apos;s WhatsApp Business connection.
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 p-2.5 rounded-lg bg-red-50 border border-red-200 text-[0.6875rem] text-red-800">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="flex items-start gap-2 p-2.5 rounded-lg bg-teal-50 border border-teal-200 text-[0.6875rem] text-[#0F766E]">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{notice}</span>
        </div>
      )}

      {/* Connected Readout */}
      {isConnected && connection && (
        <div className="p-3 rounded-lg bg-teal-50/50 border border-teal-200 space-y-2">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[0.6875rem]">
            <div>
              <p className="text-slate-600 font-semibold">Verified Sender Number</p>
              <p className="text-[#0A1C3F] font-bold tabular-nums">
                {connection.displayPhoneNumber || connection.phoneNumberId}
              </p>
            </div>
            <div>
              <p className="text-slate-600 font-semibold">Verified Business Name</p>
              <p className="text-[#0A1C3F] font-bold">{connection.verifiedName || '—'}</p>
            </div>
            <div>
              <p className="text-slate-600 font-semibold">WABA ID</p>
              <p className="text-[#0A1C3F] font-mono tabular-nums">{connection.wabaId}</p>
            </div>
            <div>
              <p className="text-slate-600 font-semibold">Phone Number ID</p>
              <p className="text-[#0A1C3F] font-mono tabular-nums">{connection.phoneNumberId}</p>
            </div>
            <div>
              <p className="text-slate-600 font-semibold">Connection Method</p>
              <p className="text-[#0A1C3F]">
                {connection.connectionMethod === 'embedded_signup'
                  ? 'Meta Embedded Signup'
                  : 'Existing Meta Credentials'}
              </p>
            </div>
            <div>
              <p className="text-slate-600 font-semibold">Webhook &amp; Quality</p>
              <p className="text-[#0A1C3F]">
                {connection.webhookSubscribed ? 'Webhook subscribed' : 'Webhook pending'}
                {connection.qualityRating ? ` · ${connection.qualityRating}` : ''}
              </p>
            </div>
          </div>

          {connection.persistenceMode === 'memory_only' && (
            <p className="text-[0.6875rem] text-amber-900 bg-amber-50 border border-amber-200 rounded p-2">
              Stored in encrypted server memory for this session only. Set{' '}
              <span className="font-mono">WHATSAPP_TOKEN_ENCRYPTION_KEY</span> on the server so this connection persists across restarts.
            </p>
          )}

          {isOwner && (
            <div className="pt-1 flex items-center justify-end gap-2">
              {confirmDisconnect ? (
                <>
                  <button
                    type="button"
                    disabled={disconnectBusy}
                    onClick={() => setConfirmDisconnect(false)}
                    className="px-2.5 py-1.5 rounded border border-slate-300 bg-white text-[0.6875rem] font-semibold text-slate-700"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={disconnectBusy || !isOnline}
                    onClick={() => void handleDisconnect()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-red-600 text-white text-[0.6875rem] font-bold hover:bg-red-700 disabled:opacity-50"
                  >
                    {disconnectBusy && <Loader2 className="w-3 h-3 animate-spin" />}
                    Confirm Disconnect
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={!isOnline}
                  onClick={() => setConfirmDisconnect(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-red-200 bg-white text-[0.6875rem] font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  <Unlink className="w-3 h-3" />
                  Disconnect
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Owner Connection Actions */}
      {isOwner && !isConnected && (
        <div className="space-y-2.5">
          {/* Option 1: Meta Embedded Signup */}
          <div className="space-y-1.5">
            <button
              type="button"
              disabled={!embeddedReady || signupBusy || !isOnline}
              onClick={() => void startEmbeddedSignup()}
              className="w-full min-h-[42px] px-4 rounded-full dp-glass-navy-cta text-xs font-bold inline-flex items-center justify-center gap-2 disabled:opacity-45"
            >
              {signupBusy ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Connecting with Meta…
                </>
              ) : (
                <>
                  <ExternalLink className="w-3.5 h-3.5" />
                  Connect with Meta Embedded Signup
                </>
              )}
            </button>

            {!embeddedReady && (
              <p className="text-[0.6875rem] text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-2">
                Platform-level Meta Embedded Signup requires{' '}
                <span className="font-mono">{missingVars.join(', ')}</span> on the server.
                Once configured, business owners can connect their own WhatsApp Business Account here with one click.
              </p>
            )}
          </div>

          {/* Option 2: BYO Meta System User Credentials */}
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => setShowManual((v) => !v)}
              className="w-full px-3 py-2 bg-slate-50 flex items-center justify-between text-[0.6875rem] font-semibold text-[#0A1C3F] hover:bg-slate-100"
            >
              <span className="inline-flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-[#FF6B00]" />
                Connect existing Meta Business credentials (WABA ID + Token)
              </span>
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showManual ? 'rotate-180' : ''}`} />
            </button>

            {showManual && (
              <div className="p-3 space-y-2.5 bg-white border-t border-slate-200">
                <p className="text-[0.6875rem] text-slate-600">
                  Credentials are verified live against Meta Graph API, encrypted with AES-256-GCM on the server, and isolated exclusively to this business.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[0.6875rem] font-semibold text-[#0A1C3F] mb-1">WABA ID</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={manualWabaId}
                      onChange={(e) => setManualWabaId(e.target.value)}
                      placeholder="e.g. 123456789012345"
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-300 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[0.6875rem] font-semibold text-[#0A1C3F] mb-1">Phone Number ID</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={manualPhoneId}
                      onChange={(e) => setManualPhoneId(e.target.value)}
                      placeholder="e.g. 109876543210987"
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-300 font-mono text-xs"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[0.6875rem] font-semibold text-[#0A1C3F] mb-1">
                    System User Access Token
                  </label>
                  <input
                    type="password"
                    autoComplete="off"
                    value={manualToken}
                    onChange={(e) => setManualToken(e.target.value)}
                    placeholder="EAAG..."
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 font-mono text-xs"
                  />
                </div>
                <button
                  type="button"
                  disabled={
                    manualBusy ||
                    !isOnline ||
                    !/^\d{5,25}$/.test(manualWabaId.trim()) ||
                    !/^\d{5,25}$/.test(manualPhoneId.trim()) ||
                    manualToken.trim().length < 20
                  }
                  onClick={() => void handleManualConnect()}
                  className="w-full min-h-[42px] rounded-full dp-glass-orange-cta text-xs font-bold inline-flex items-center justify-center gap-2 disabled:opacity-45"
                >
                  {manualBusy ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Verifying with Meta…
                    </>
                  ) : (
                    'Verify & Connect This Business'
                  )}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {!isOwner && !isConnected && (
        <p className="text-[0.6875rem] text-slate-600">
          Only the business Owner can connect or disconnect this business&apos;s WhatsApp Business Account.
        </p>
      )}
    </div>
  );
};
