import React, { useEffect, useState } from 'react';
import { Check, Copy, MessageCircle, MessageSquare, Share2 } from 'lucide-react';
import { ModalSheet } from './ModalSheet';
import { useApp } from '../core/AppContext';
import {
  buildSmsShareHref,
  buildStructuredShareMessage,
  buildWhatsAppShareTextHref,
  getAvailableWhatsAppApps,
  openWhatsAppUrl,
} from '../core/phone';
import type { Customer } from '../core/types';

interface ShareLocationModalProps {
  open: boolean;
  customer: Customer | null;
  onClose: () => void;
}

/**
 * Interactive location-sharing sheet matching the demonstrated DeliverPin workflow:
 * - Toggle Phone, Landmark, and Notes inclusion live
 * - Editable message preview containing Google Maps directions URL (no API key needed)
 * - 2x2 actions: WhatsApp, SMS, Copy, Native Android/System Share
 * Never simulates sending or claims a message was sent.
 */
export const ShareLocationModal: React.FC<ShareLocationModalProps> = ({
  open,
  customer,
  onClose,
}) => {
  const { settings } = useApp();
  const [includePhone, setIncludePhone] = useState(true);
  const [includeLandmark, setIncludeLandmark] = useState(true);
  const [includeNotes, setIncludeNotes] = useState(false);
  const [message, setMessage] = useState('');
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [waChooserOpen, setWaChooserOpen] = useState(false);

  const landmarkText =
    customer?.landmark || customer?.locationDescription || customer?.physicalAddress || customer?.neighbourhood || '';
  const notesText = customer?.notes || '';

  useEffect(() => {
    if (!open || !customer || customer.latitude === null || customer.longitude === null) return;
    setMessage(
      buildStructuredShareMessage({
        name: customer.name,
        latitude: customer.latitude,
        longitude: customer.longitude,
        phone: customer.phone,
        landmark: landmarkText,
        notes: notesText,
        includePhone,
        includeLandmark,
        includeNotes,
      })
    );
  }, [open, customer, includePhone, includeLandmark, includeNotes, landmarkText, notesText]);

  useEffect(() => {
    if (open) {
      setCopied(false);
      setFeedback(null);
      setWaChooserOpen(false);
    }
  }, [open, customer?.id]);

  if (!customer || !customer.hasPin || customer.latitude === null || customer.longitude === null) {
    return null;
  }

  const copyToClipboard = async (notice: string) => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(message);
        setCopied(true);
        setFeedback(notice);
        window.setTimeout(() => setCopied(false), 2200);
        return true;
      }
    } catch {
      // Clipboard may be blocked in some contexts
    }
    setFeedback('Select and copy the message text manually.');
    return false;
  };

  const handleNativeShare = async () => {
    setFeedback(null);
    try {
      if (typeof navigator.share === 'function') {
        await navigator.share({
          title: `Delivery to ${customer.name}`,
          text: message,
        });
        // Never claim message was sent — user completes send in the external app
        return;
      }
      await copyToClipboard('System share is unavailable here — location message copied.');
    } catch (err) {
      // Ignore AbortError when user cancels share sheet
      if (err instanceof DOMException && err.name === 'AbortError') return;
      await copyToClipboard('Select and copy the message text manually.');
    }
  };

  const toggleClass = (active: boolean) =>
    `px-3.5 py-2 rounded-full text-xs font-semibold transition-all ${
      active
        ? 'dp-glass-pill-active'
        : 'dp-glass-pill-idle'
    }`;

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Share location"
      subtitle={`${customer.name} · ${customer.pinLabel}`}
      size="sm"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setIncludePhone((v) => !v)}
            className={toggleClass(includePhone)}
          >
            Phone: {includePhone ? 'On' : 'Off'}
          </button>
          <button
            type="button"
            onClick={() => setIncludeLandmark((v) => !v)}
            className={toggleClass(includeLandmark)}
          >
            Landmark: {includeLandmark ? 'On' : 'Off'}
          </button>
          <button
            type="button"
            onClick={() => setIncludeNotes((v) => !v)}
            className={toggleClass(includeNotes)}
          >
            Notes: {includeNotes ? 'On' : 'Off'}
          </button>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-semibold text-[#0A1C3F]">
            Editable message preview
          </label>
          <textarea
            rows={5}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="w-full p-3.5 rounded-2xl dp-glass-input text-xs font-mono leading-relaxed"
          />
          <p className="text-[0.6875rem] text-slate-500">
            Opens in any phone&apos;s Google Maps without a DeliverPin account or API key. Complete sending in your chosen app.
          </p>
        </div>

        {feedback && (
          <div className="px-3.5 py-2.5 rounded-2xl dp-glass-verified text-xs font-medium">
            {feedback}
          </div>
        )}

        {waChooserOpen && (
          <div className="p-3 rounded-2xl dp-glass-regular space-y-2">
            <p className="text-xs font-semibold text-[#0A1C3F] dark:text-slate-100">Open with:</p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  const res = openWhatsAppUrl(buildWhatsAppShareTextHref(message), 'whatsapp');
                  if (res.fallbackNotice) setFeedback(res.fallbackNotice);
                  setWaChooserOpen(false);
                }}
                className="min-h-[40px] px-3 rounded-full dp-glass-control text-xs font-semibold"
              >
                WhatsApp
              </button>
              <button
                type="button"
                onClick={() => {
                  const res = openWhatsAppUrl(buildWhatsAppShareTextHref(message), 'whatsapp_business');
                  if (res.fallbackNotice) setFeedback(res.fallbackNotice);
                  setWaChooserOpen(false);
                }}
                className="min-h-[40px] px-3 rounded-full dp-glass-control text-xs font-semibold"
              >
                WhatsApp Business
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => {
              const pref = settings?.preferredWhatsAppApp || 'ask';
              const apps = getAvailableWhatsAppApps();
              if (pref === 'ask' && apps.isAndroidHost) {
                setWaChooserOpen((v) => !v);
                return;
              }
              const res = openWhatsAppUrl(
                buildWhatsAppShareTextHref(message),
                pref === 'ask' ? 'auto' : pref
              );
              if (res.fallbackNotice) setFeedback(res.fallbackNotice);
            }}
            className="min-h-[44px] px-4 rounded-full bg-gradient-to-b from-[#14B8A6] to-[#0D9488] text-white border border-white/40 shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_10px_22px_-8px_rgba(13,148,136,0.5)] text-sm font-bold flex items-center justify-center gap-2 hover:brightness-105 active:scale-[0.98] transition-all"
          >
            <MessageCircle className="w-4 h-4 shrink-0" />
            WhatsApp
          </button>

          <a
            href={buildSmsShareHref(message)}
            onClick={() => {
              // Helpful fallback because some Android SMS apps clear body text on deep link
              if (navigator.clipboard?.writeText) {
                void navigator.clipboard.writeText(message).catch(() => {});
              }
            }}
            className="min-h-[44px] px-4 rounded-full dp-glass-navy-cta text-sm font-bold flex items-center justify-center gap-2"
          >
            <MessageSquare className="w-4 h-4 shrink-0" />
            SMS
          </a>

          <button
            type="button"
            onClick={() => void copyToClipboard('Location message copied to clipboard.')}
            className="min-h-[44px] px-4 rounded-full dp-glass-control text-sm font-semibold flex items-center justify-center gap-2"
          >
            {copied ? <Check className="w-4 h-4 text-[#0D9488]" /> : <Copy className="w-4 h-4" />}
            {copied ? 'Copied' : 'Copy'}
          </button>

          <button
            type="button"
            onClick={() => void handleNativeShare()}
            className="min-h-[44px] px-4 rounded-full dp-glass-orange-cta text-sm font-bold flex items-center justify-center gap-2"
          >
            <Share2 className="w-4 h-4 shrink-0" />
            Share
          </button>
        </div>
      </div>
    </ModalSheet>
  );
};
