import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Loader2,
  Mail,
  MessageCircle,
  MessageSquare,
  Send,
  Share2,
} from 'lucide-react';
import { ModalSheet } from './ModalSheet';
import { useApp } from '../core/AppContext';
import {
  fetchTenantWhatsAppConnection,
  requestTenantWhatsAppSend,
  type TenantWhatsAppConnection,
} from '../core/integrationClient';
import {
  buildDeliveryAssignmentMessage,
  buildEmailHref,
  buildSmsShareHref,
  buildWhatsAppHref,
  getAvailableWhatsAppApps,
  normalizeKenyaE164,
  openWhatsAppUrl,
} from '../core/phone';
import type {
  BusinessMembership,
  CommunicationChannel,
  CommunicationStatus,
  Customer,
  Delivery,
  DeliveryCommunicationLog,
} from '../core/types';

interface SendDeliveryDetailsModalProps {
  open: boolean;
  onClose: () => void;
  delivery: Delivery | null;
  customer?: Customer | null;
  riderMember?: BusinessMembership | null;
  offlinePendingSync?: boolean;
}

const STATUS_LABEL: Record<CommunicationStatus, string> = {
  prepared: 'Prepared',
  app_opened: 'External app opened',
  returned_from_share: 'Returned from share sheet',
  submitted: 'Submitted to server',
  accepted_by_provider: 'Accepted by provider',
  provider_confirmed: 'Provider confirmed',
  delivered: 'Delivered',
  read: 'Read',
  failed: 'Failed',
};

const CHANNEL_LABEL: Record<CommunicationChannel, string> = {
  sms: 'SMS',
  whatsapp: 'WhatsApp',
  email: 'Email',
  share_sheet: 'Share Sheet',
  other: 'Copy',
};

export const SendDeliveryDetailsModal: React.FC<SendDeliveryDetailsModalProps> = ({
  open,
  onClose,
  delivery,
  customer,
  riderMember,
  offlinePendingSync = false,
}) => {
  const {
    activeBusiness,
    businessProfile,
    orders,
    user,
    cachedUserDisplay,
    isOnline,
    settings,
    recordCommunicationLog,
    getDeliveryCommunications,
  } = useApp();

  const [messageText, setMessageText] = useState('');
  const [history, setHistory] = useState<DeliveryCommunicationLog[]>([]);
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [feedbackTone, setFeedbackTone] = useState<'ok' | 'warn' | 'error'>('ok');
  const [waChooserOpen, setWaChooserOpen] = useState(false);

  // Per-business isolated Meta WhatsApp Cloud API state
  const [tenantWa, setTenantWa] = useState<TenantWhatsAppConnection | null>(null);
  const [tenantWaError, setTenantWaError] = useState<string | null>(null);
  const [tenantWaLoading, setTenantWaLoading] = useState(false);
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [sendingCloudWa, setSendingCloudWa] = useState(false);

  const linkedOrder = useMemo(() => {
    if (!delivery?.orderId) return null;
    return orders.find((o) => o.id === delivery.orderId) || null;
  }, [delivery?.orderId, orders]);

  const riderPhoneRaw = riderMember?.phone || '';
  const riderPhoneE164 = riderPhoneRaw ? normalizeKenyaE164(riderPhoneRaw) : null;
  const riderEmail = riderMember?.email || '';
  const riderName = delivery?.assignedToName || riderMember?.displayName || 'Assigned Rider';
  const canUseShareSheet = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  useEffect(() => {
    if (!open || !delivery) return;
    const snap = delivery.destinationSnapshot;
    const businessName = businessProfile?.businessName || activeBusiness?.name || 'DeliverPin';
    const generated = buildDeliveryAssignmentMessage({
      businessName,
      deliveryNumber: delivery.deliveryNumber,
      orderReference: linkedOrder?.orderNumber || null,
      customerName: delivery.customerName,
      customerPhone: delivery.customerPhone || customer?.phone || null,
      address: snap?.address || customer?.physicalAddress || null,
      neighbourhood: snap?.neighbourhood || customer?.neighbourhood || null,
      landmark: snap?.landmark || customer?.landmark || null,
      locationDescription: snap?.locationDescription || customer?.locationDescription || null,
      latitude: snap?.latitude ?? customer?.latitude ?? null,
      longitude: snap?.longitude ?? customer?.longitude ?? null,
      instructions: delivery.instructions || customer?.notes || null,
      amountToCollectMinor: delivery.amountToCollectMinor,
      offlinePendingSync,
    });
    setMessageText(generated);
    setFeedback(null);
    setCopied(false);
    setConsentConfirmed(false);
    void getDeliveryCommunications(delivery.id).then(setHistory);
    if (activeBusiness?.id && isOnline) {
      setTenantWaLoading(true);
      setTenantWaError(null);
      void fetchTenantWhatsAppConnection(activeBusiness.id).then((res) => {
        setTenantWa(res.ok ? res.connection : null);
        setTenantWaError(res.ok ? null : res.error || null);
        setTenantWaLoading(false);
      });
    } else {
      setTenantWa(null);
      setTenantWaError(null);
      setTenantWaLoading(false);
    }
  }, [
    open,
    delivery,
    customer,
    linkedOrder,
    activeBusiness?.id,
    activeBusiness?.name,
    businessProfile?.businessName,
    isOnline,
    offlinePendingSync,
    getDeliveryCommunications,
  ]);

  if (!open || !delivery) return null;

  const actorUid = user?.uid || cachedUserDisplay?.uid || 'local';
  const actorName = user?.displayName || user?.email || cachedUserDisplay?.displayName || 'Owner';
  const cloudConnected = Boolean(tenantWa?.connected);
  const activeSenderLabel = tenantWa?.displayPhoneNumber || tenantWa?.phoneNumberId || null;

  const appendLog = async (
    channel: CommunicationChannel,
    recipientContact: string,
    status: CommunicationStatus,
    extra?: {
      method?: 'app_share' | 'cloud_api';
      providerMessageId?: string | null;
      errorMessage?: string | null;
    }
  ) => {
    const entry = await recordCommunicationLog({
      deliveryId: delivery.id,
      recipientName: riderName,
      recipientContact,
      channel,
      method: extra?.method,
      providerMessageId: extra?.providerMessageId ?? null,
      errorMessage: extra?.errorMessage ?? null,
      initiatedByUid: actorUid,
      initiatedByName: actorName,
      messagePreview: messageText.slice(0, 500),
      status,
      offlinePendingSync,
    });
    setHistory((prev) => [entry, ...prev]);
  };

  const handleSms = async () => {
    const target = riderPhoneE164 || '';
    const href = buildSmsShareHref(messageText, target || undefined);
    await appendLog('sms', target || 'No rider phone saved', 'app_opened', { method: 'app_share' });
    setFeedbackTone('ok');
    setFeedback(
      target
        ? 'SMS app opened with delivery details ready. Confirm sending inside your SMS app.'
        : 'SMS app opened without a recipient number — enter the rider phone before sending.'
    );
    window.location.href = href;
  };

  // Method A: Device WhatsApp App Share (sender controlled by the device's WhatsApp app)
  const launchWhatsAppTarget = async (targetApp: 'whatsapp' | 'whatsapp_business' | 'auto') => {
    const target = riderPhoneE164 || '';
    const href = target
      ? buildWhatsAppHref(target, messageText)
      : `https://wa.me/?text=${encodeURIComponent(messageText)}`;
    const result = openWhatsAppUrl(href, targetApp);
    await appendLog('whatsapp', target || 'Contact picker', 'app_opened', {
      method: 'app_share',
    });
    setWaChooserOpen(false);
    setFeedbackTone(result.fallbackNotice ? 'warn' : 'ok');
    setFeedback(
      result.fallbackNotice ||
        'WhatsApp opened on your device. Note: the sender account is controlled by your device WhatsApp app — not the saved Business Profile number.'
    );
  };

  const handleWhatsAppAppShare = async () => {
    const pref = settings?.preferredWhatsAppApp || 'ask';
    const apps = getAvailableWhatsAppApps();
    if (pref === 'ask' && apps.isAndroidHost) {
      setWaChooserOpen((v) => !v);
      return;
    }
    await launchWhatsAppTarget(pref === 'ask' ? 'auto' : pref);
  };

  // Method B: This Business's Own Isolated Meta WhatsApp Cloud API Connection
  const handleWhatsAppCloudApi = async () => {
    if (!activeBusiness?.id) {
      setFeedbackTone('error');
      setFeedback('A signed-in business workspace is required for Cloud API sending.');
      return;
    }
    if (!isOnline) {
      setFeedbackTone('warn');
      setFeedback('Internet connection is required to send via Official Business WhatsApp Cloud API.');
      return;
    }
    if (!cloudConnected) {
      setFeedbackTone('warn');
      setFeedback(
        'This business has not connected its own WhatsApp Business Account yet. Connect it in Account → Business Profile → Communication Settings.'
      );
      return;
    }
    if (!riderPhoneE164) {
      setFeedbackTone('error');
      setFeedback('A valid rider mobile number in E.164 format is required for Cloud API sending.');
      return;
    }
    if (!consentConfirmed) {
      setFeedbackTone('warn');
      setFeedback('Please confirm the recipient has opted in / consented to receive WhatsApp messages.');
      return;
    }
    setSendingCloudWa(true);
    setFeedback(null);
    const result = await requestTenantWhatsAppSend(activeBusiness.id, {
      to: riderPhoneE164,
      message: messageText,
      consentConfirmed: true,
    });
    setSendingCloudWa(false);

    if (result.ok && result.status === 'accepted_by_provider') {
      await appendLog('whatsapp', riderPhoneE164, 'accepted_by_provider', {
        method: 'cloud_api',
        providerMessageId: result.providerMessageId,
      });
      setFeedbackTone('ok');
      setFeedback(
        `Accepted by Meta WhatsApp Cloud API from ${result.senderPhoneNumber || activeSenderLabel || 'this business’s number'}${result.providerMessageId ? ` (ID: ${result.providerMessageId})` : ''}. Final delivery status updates arrive via webhook.`
      );
    } else {
      await appendLog('whatsapp', riderPhoneE164, 'failed', {
        method: 'cloud_api',
        errorMessage: result.error || 'WhatsApp Cloud API request failed.',
      });
      setFeedbackTone(result.status === 'not_connected' || result.status === 'not_configured' ? 'warn' : 'error');
      setFeedback(result.error || 'WhatsApp Business Cloud API could not send this message.');
    }
  };

  const handleEmail = async () => {
    if (!riderEmail) return;
    const subject = `Delivery Assignment ${delivery.deliveryNumber} — ${delivery.customerName}`;
    const href = buildEmailHref(riderEmail, subject, messageText);
    await appendLog('email', riderEmail, 'app_opened', { method: 'app_share' });
    setFeedbackTone('ok');
    setFeedback('Email app opened with the delivery message ready. Confirm sending in your email app.');
    window.location.href = href;
  };

  const handleShareSheet = async () => {
    if (!canUseShareSheet) return;
    try {
      await navigator.share({
        title: `Delivery ${delivery.deliveryNumber}`,
        text: messageText,
      });
      await appendLog('share_sheet', riderName, 'returned_from_share', { method: 'app_share' });
      setFeedbackTone('ok');
      setFeedback('Returned from share sheet. Message delivery is controlled by the chosen app.');
    } catch {
      // User dismissed share sheet — do not record false send status
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(messageText);
      setCopied(true);
      await appendLog('other', riderName, 'prepared', { method: 'app_share' });
      setFeedbackTone('ok');
      setFeedback('Delivery details copied to clipboard.');
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setFeedbackTone('warn');
      setFeedback('Unable to copy automatically — select the text above to copy manually.');
    }
  };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={`Send Delivery Details — ${delivery.deliveryNumber}`}
      subtitle={`Recipient: ${riderName}${riderPhoneE164 ? ` · ${riderPhoneE164}` : ''}`}
      size="lg"
    >
      <div className="space-y-4">
        {offlinePendingSync && (
          <div className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-900">
            <AlertTriangle className="w-4 h-4 text-[#FF6B00] shrink-0 mt-0.5" />
            <p>
              <strong>Offline assignment warning:</strong> This assignment has not finished uploading to the cloud yet.
              The message includes a note so the rider knows it is waiting to upload.
            </p>
          </div>
        )}

        {/* Rider contact summary */}
        <div className="p-3.5 rounded-2xl dp-glass-regular grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
          <div>
            <p className="text-[0.6875rem] font-semibold uppercase tracking-wide text-slate-600">Rider</p>
            <p className="font-bold text-[#0A1C3F] mt-0.5">{riderName}</p>
          </div>
          <div>
            <p className="text-[0.6875rem] font-semibold uppercase tracking-wide text-slate-600">Phone</p>
            <p className="font-medium text-[#0A1C3F] mt-0.5 tabular-nums">
              {riderPhoneE164 || (riderPhoneRaw ? `${riderPhoneRaw} (invalid format)` : 'Not saved')}
            </p>
          </div>
          <div>
            <p className="text-[0.6875rem] font-semibold uppercase tracking-wide text-slate-600">Email</p>
            <p className="font-medium text-[#0A1C3F] mt-0.5 truncate">{riderEmail || 'Not saved'}</p>
          </div>
        </div>

        {/* Editable pre-filled message */}
        <div>
          <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5">
            Message Preview (Editable)
          </label>
          <textarea
            rows={7}
            value={messageText}
            onChange={(e) => setMessageText(e.target.value)}
            className="w-full p-3.5 rounded-2xl dp-glass-input text-xs leading-relaxed font-mono"
          />
        </div>

        {feedback && (
          <div
            className={`p-3 rounded-lg border text-xs font-medium ${
              feedbackTone === 'error'
                ? 'bg-red-50 border-red-300 text-red-800'
                : feedbackTone === 'warn'
                  ? 'bg-amber-50 border-amber-300 text-amber-900'
                  : 'bg-teal-50 border-teal-300 text-[#0F766E]'
            }`}
          >
            {feedback}
          </div>
        )}

        {/* Method A: Device App Share */}
        <div className="p-4 rounded-[22px] dp-glass-prominent space-y-2.5">
          <div>
            <p className="text-xs font-bold text-[#0A1C3F]">Method A — Share via Device App</p>
            <p className="text-[0.6875rem] text-slate-600 mt-0.5">
              Opens the messaging app installed on your phone or computer. For WhatsApp App Share, the <strong>sender account is controlled by your device&apos;s WhatsApp app</strong>, not the saved Business Profile number.
            </p>
          </div>

          {waChooserOpen && (
            <div className="p-3 rounded-2xl dp-glass-regular space-y-2">
              <p className="text-xs font-semibold text-[#0A1C3F] dark:text-slate-100">Open with:</p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void launchWhatsAppTarget('whatsapp')}
                  className="min-h-[38px] px-3 rounded-full dp-glass-control text-xs font-semibold"
                >
                  Standard WhatsApp
                </button>
                <button
                  type="button"
                  onClick={() => void launchWhatsAppTarget('whatsapp_business')}
                  className="min-h-[38px] px-3 rounded-full dp-glass-control text-xs font-semibold"
                >
                  WhatsApp Business
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <button
              type="button"
              onClick={() => void handleSms()}
              className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3 rounded-full dp-glass-navy-cta text-xs font-semibold"
            >
              <MessageSquare className="w-4 h-4" />
              SMS
            </button>

            <button
              type="button"
              onClick={() => void handleWhatsAppAppShare()}
              className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3 rounded-full bg-gradient-to-b from-[#14B8A6] to-[#0D9488] text-white border border-white/40 text-xs font-semibold hover:brightness-105"
            >
              <MessageCircle className="w-4 h-4" />
              WhatsApp App
            </button>

            <button
              type="button"
              disabled={!riderEmail}
              onClick={() => void handleEmail()}
              className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3 rounded-full dp-glass-control text-xs font-semibold disabled:opacity-40"
            >
              <Mail className="w-4 h-4" />
              Email App
            </button>

            {canUseShareSheet ? (
              <button
                type="button"
                onClick={() => void handleShareSheet()}
                className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3 rounded-full dp-glass-orange-cta text-xs font-bold"
              >
                <Share2 className="w-4 h-4" />
                Share
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3 rounded-full dp-glass-control text-xs font-semibold"
              >
                {copied ? <Check className="w-4 h-4 text-[#0D9488]" /> : <Copy className="w-4 h-4" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            )}
          </div>

          {canUseShareSheet && (
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="w-full inline-flex items-center justify-center gap-1.5 min-h-[38px] rounded-full dp-glass-control text-xs font-semibold"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-[#0D9488]" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied to clipboard' : 'Copy message text'}
            </button>
          )}
        </div>

        {/* Method B: Per-Business Isolated Meta WhatsApp Cloud API */}
        <div className="p-4 rounded-[22px] dp-glass-regular space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-xs font-bold text-[#0A1C3F]">
                Method B — Business WhatsApp Cloud API
              </p>
              <p className="text-[0.6875rem] text-slate-600 mt-0.5">
                {cloudConnected && activeSenderLabel
                  ? `Sends exclusively from ${activeBusiness?.name || 'this business'}’s verified sender: ${activeSenderLabel}${tenantWa?.verifiedName ? ` (${tenantWa.verifiedName})` : ''}.`
                  : 'Sends exclusively from this business’s own connected Meta WhatsApp Business Account. Credentials are never shared across businesses.'}
              </p>
            </div>
            <span
              className={`px-2 py-0.5 rounded text-[0.625rem] font-bold uppercase tracking-wide shrink-0 ${
                tenantWaLoading
                  ? 'bg-slate-100 text-slate-600 border border-slate-300'
                  : cloudConnected
                    ? 'bg-teal-50 text-[#0F766E] border border-teal-300'
                    : 'bg-amber-50 text-amber-900 border border-amber-300'
              }`}
            >
              {tenantWaLoading ? 'Checking…' : cloudConnected ? 'Connected' : 'Not Connected'}
            </span>
          </div>

          {!tenantWaLoading && !cloudConnected && (
            <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-[0.6875rem] text-amber-900 space-y-1">
              <p className="font-semibold">
                {tenantWaError
                  ? tenantWaError
                  : 'No WhatsApp Business Account connected for this business yet'}
              </p>
              <p>
                Open <strong>Account → Business Profile → Communication Settings</strong> to connect {activeBusiness?.name || 'this business'}&apos;s own WhatsApp Business Account via Meta Embedded Signup or BYO credentials. Use Method A (WhatsApp App) in the meantime.
              </p>
            </div>
          )}

          <label className="flex items-start gap-2 text-[0.6875rem] text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={consentConfirmed}
              onChange={(e) => setConsentConfirmed(e.target.checked)}
              className="mt-0.5 rounded shrink-0"
            />
            <span>
              I confirm this recipient has opted in / consented to receive operational WhatsApp messages from this business.
            </span>
          </label>

          <button
            type="button"
            disabled={sendingCloudWa || !isOnline || !cloudConnected || !riderPhoneE164 || !consentConfirmed}
            onClick={() => void handleWhatsAppCloudApi()}
            className="w-full min-h-[42px] rounded-full dp-glass-navy-cta text-xs font-bold inline-flex items-center justify-center gap-2 disabled:opacity-45"
          >
            {sendingCloudWa ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Sending via Cloud API…
              </>
            ) : (
              <>
                <Send className="w-3.5 h-3.5" />
                {activeSenderLabel ? `Send from ${activeSenderLabel}` : 'Send from Business WhatsApp (Cloud API)'}
              </>
            )}
          </button>
        </div>

        {/* Communication History */}
        <div className="pt-3 border-t border-slate-200 space-y-2">
          <h3 className="text-xs font-bold uppercase tracking-wide text-slate-600">
            Communication History ({history.length})
          </h3>
          {history.length === 0 ? (
            <p className="text-xs text-slate-600">
              No communication attempts recorded for this delivery yet.
            </p>
          ) : (
            <div className="space-y-2 max-h-44 overflow-y-auto">
              {history.map((item) => (
                <div
                  key={item.id}
                  className="p-2.5 rounded-lg border border-slate-300 bg-white flex items-start justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-[#0A1C3F] flex items-center gap-1.5 flex-wrap">
                      <span>
                        {CHANNEL_LABEL[item.channel]}
                        {item.method === 'cloud_api' ? ' (Cloud API)' : item.method === 'app_share' ? ' (App)' : ''} → {item.recipientName}
                      </span>
                      {item.status === 'accepted_by_provider' && (
                        <CheckCircle2 className="w-3.5 h-3.5 text-[#0D9488]" />
                      )}
                    </p>
                    <p className="text-[0.6875rem] text-slate-600">
                      {STATUS_LABEL[item.status]} · {item.recipientContact} · by {item.initiatedByName}
                    </p>
                    {item.providerMessageId && (
                      <p className="text-[0.625rem] font-mono text-slate-500">ID: {item.providerMessageId}</p>
                    )}
                    {item.errorMessage && (
                      <p className="text-[0.6875rem] text-red-700 mt-0.5">{item.errorMessage}</p>
                    )}
                  </div>
                  <span className="inline-flex items-center gap-1 text-[0.6875rem] text-slate-500 whitespace-nowrap shrink-0">
                    <Clock className="w-3 h-3" />
                    {new Date(item.timestamp).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </ModalSheet>
  );
};
