import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Mail,
  Paperclip,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  buildSupportMailtoUrl,
  collectSanitizedDiagnostics,
  generateErrorCode,
  getConfiguredSupportEmail,
  sanitizeDiagnosticText,
} from '../core/errorReporting';
import { localDb } from '../core/localDb';
import type { SupportAttachmentMeta, SupportReport } from '../core/types';
import { generateId } from '../core/validation';
import { GlassSelect } from './GlassSelect';
import { ModalSheet } from './ModalSheet';

const MAX_ATTACHMENTS = 3;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

async function compressAttachment(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read selected image.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Unsupported or corrupted image file.'));
      img.onload = () => {
        const maxSide = 1024;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Image compression unavailable.'));
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const out = canvas.toDataURL('image/jpeg', 0.72);
        resolve(out.length > 260_000 ? canvas.toDataURL('image/jpeg', 0.5) : out);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export interface SupportReportModalProps {
  open: boolean;
  onClose: () => void;
  initialErrorCode?: string;
  initialCategory?: SupportReport['category'];
  initialScreen?: string;
  initialDescription?: string;
  businessId?: string | null;
  userUid?: string | null;
  userName?: string;
  role?: string | null;
  isOnline?: boolean;
  pendingSyncCount?: number;
}

export const SupportReportModal: React.FC<SupportReportModalProps> = ({
  open,
  onClose,
  initialErrorCode,
  initialCategory = 'bug',
  initialScreen = 'app',
  initialDescription = '',
  businessId = null,
  userUid = null,
  userName,
  role = null,
  isOnline,
  pendingSyncCount = 0,
}) => {
  const [category, setCategory] = useState<SupportReport['category']>(initialCategory);
  const [description, setDescription] = useState(initialDescription);
  const [attachments, setAttachments] = useState<SupportAttachmentMeta[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedReport, setSavedReport] = useState<SupportReport | null>(null);

  const supportEmail = getConfiguredSupportEmail();

  const diagnostics = useMemo(
    () =>
      collectSanitizedDiagnostics({
        role,
        businessLoaded: Boolean(businessId && businessId !== 'local'),
        isOnline,
        pendingSyncCount,
        screen: initialScreen,
      }),
    [role, businessId, isOnline, pendingSyncCount, initialScreen]
  );

  const handleAttachFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    setError(null);

    if (attachments.length + files.length > MAX_ATTACHMENTS) {
      setError(`You can attach up to ${MAX_ATTACHMENTS} screenshots.`);
      return;
    }

    const added: SupportAttachmentMeta[] = [];
    for (const f of files) {
      if (!ALLOWED_TYPES.includes(f.type)) {
        setError('Only PNG, JPEG, or WebP screenshots are supported.');
        return;
      }
      if (f.size > MAX_IMAGE_BYTES) {
        setError(`"${f.name}" exceeds the 8 MB limit.`);
        return;
      }
      try {
        const previewDataUrl = await compressAttachment(f);
        added.push({
          id: generateId('att'),
          name: f.name.slice(0, 80),
          mimeType: 'image/jpeg',
          sizeBytes: Math.round(previewDataUrl.length * 0.75),
          previewDataUrl,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to process image attachment.');
        return;
      }
    }
    setAttachments((prev) => [...prev, ...added]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    const cleanDesc = description.trim();
    if (cleanDesc.length < 8) {
      setError('Please describe what happened (at least 8 characters).');
      return;
    }
    const now = Date.now();
    const errorCode = initialErrorCode || generateErrorCode();
    const report: SupportReport = {
      id: generateId('sup'),
      errorCode,
      businessId,
      userUid,
      userName,
      category,
      description: sanitizeDiagnosticText(cleanDesc),
      diagnostics,
      attachments,
      status: 'saved_locally',
      createdAt: now,
      updatedAt: now,
    };

    setSaving(true);
    try {
      await localDb.putSupportReport(report);
      setSavedReport(report);
    } catch {
      setError('Unable to save your report locally. You can still copy the reference code below.');
    } finally {
      setSaving(false);
    }
  };

  const handleClose = () => {
    setError(null);
    setSavedReport(null);
    setAttachments([]);
    setDescription(initialDescription);
    onClose();
  };

  const mailtoUrl =
    savedReport && supportEmail
      ? buildSupportMailtoUrl({
          supportEmail,
          errorCode: savedReport.errorCode,
          description: savedReport.description,
          category: savedReport.category,
          diagnostics: savedReport.diagnostics,
        })
      : null;

  return (
    <ModalSheet
      open={open}
      onClose={handleClose}
      title={savedReport ? 'Report Saved' : 'Report a Problem'}
      subtitle={
        savedReport
          ? `Reference: ${savedReport.errorCode}`
          : 'Saved privately on this device with sanitized diagnostics'
      }
      size="md"
      footer={
        savedReport ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {mailtoUrl && (
              <a
                href={mailtoUrl}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-full dp-glass-orange-cta text-xs font-bold"
              >
                <Mail className="w-3.5 h-3.5" />
                Open Email Draft
              </a>
            )}
            <button
              type="button"
              onClick={handleClose}
              className="px-5 py-2.5 rounded-full dp-glass-navy-cta text-xs font-bold"
            >
              Done
            </button>
          </div>
        ) : (
          <button
            type="submit"
            form="support-report-form"
            disabled={saving}
            className="w-full min-h-[46px] rounded-full dp-glass-orange-cta text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-50"
          >
            <Send className="w-4 h-4" />
            {saving ? 'Saving report…' : 'Save Problem Report'}
          </button>
        )
      }
    >
      {savedReport ? (
        <div className="space-y-4 text-xs">
          <div className="rounded-2xl bg-teal-50/90 border border-teal-200 p-4 flex items-start gap-2.5 text-[#0F766E]">
            <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-bold text-sm">Saved on this device</p>
              <p>
                Your report and {savedReport.attachments.length} attachment(s) are stored locally under reference{' '}
                <strong className="font-mono">{savedReport.errorCode}</strong>.
              </p>
            </div>
          </div>

          {mailtoUrl ? (
            <div className="rounded-2xl bg-amber-50/90 border border-amber-200 p-3.5 text-amber-900 space-y-1">
              <p className="font-bold">Sending via email</p>
              <p>
                Tapping <strong>Open Email Draft</strong> opens your email app with subject{' '}
                <span className="font-mono">Re: [{savedReport.errorCode}]</span>. Email links cannot attach files
                automatically — please attach any screenshots manually before sending.
              </p>
            </div>
          ) : (
            <div className="rounded-2xl bg-slate-100 border border-slate-200 p-3.5 text-slate-700 space-y-1">
              <p className="font-bold">No support email configured</p>
              <p>
                Direct email delivery is not configured in this build. Share reference{' '}
                <strong className="font-mono">{savedReport.errorCode}</strong> with your DeliverPin administrator when
                requesting assistance.
              </p>
            </div>
          )}
        </div>
      ) : (
        <form id="support-report-form" onSubmit={handleSubmit} className="space-y-3.5 text-xs">
          {error && (
            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 font-medium flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {initialErrorCode && (
            <div className="rounded-xl bg-slate-100 border border-slate-200 px-3 py-2 flex items-center justify-between">
              <span className="text-slate-600 font-medium">Error reference</span>
              <span className="font-mono font-bold text-[#0A1C3F]">{initialErrorCode}</span>
            </div>
          )}

          <div>
            <label className="block font-semibold text-[#0A1C3F] mb-1">Category</label>
            <GlassSelect
              size="sm"
              value={category}
              onChange={(val) => setCategory(val as SupportReport['category'])}
              ariaLabel="Problem category"
              options={[
                { value: 'bug', label: 'App bug / screen issue' },
                { value: 'sync', label: 'Offline / upload problem' },
                { value: 'pos', label: 'POS / sales / receipts' },
                { value: 'delivery', label: 'Deliveries / map / routing' },
                { value: 'account', label: 'Account / permissions / invite' },
                { value: 'other', label: 'Other' },
              ]}
            />
          </div>

          <div>
            <label className="block font-semibold text-[#0A1C3F] mb-1">What happened? *</label>
            <textarea
              rows={4}
              required
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe the steps you took and what went wrong..."
              className="w-full p-3.5 rounded-2xl dp-glass-input text-sm"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="font-semibold text-[#0A1C3F]">Screenshots (optional, max {MAX_ATTACHMENTS})</label>
              <label className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full dp-glass-control text-[0.6875rem] font-semibold cursor-pointer">
                <Paperclip className="w-3.5 h-3.5" />
                Attach image
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  multiple
                  onChange={handleAttachFiles}
                  className="hidden"
                />
              </label>
            </div>
            {attachments.length > 0 && (
              <div className="grid grid-cols-3 gap-2">
                {attachments.map((att) => (
                  <div key={att.id} className="relative rounded-xl overflow-hidden border border-slate-200 bg-white">
                    {att.previewDataUrl && (
                      <img src={att.previewDataUrl} alt={att.name} className="w-full h-20 object-cover" />
                    )}
                    <button
                      type="button"
                      onClick={() => setAttachments((prev) => prev.filter((a) => a.id !== att.id))}
                      className="absolute top-1 right-1 p-1 rounded-full bg-slate-900/70 text-white"
                      aria-label={`Remove ${att.name}`}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3 space-y-1.5">
            <p className="font-semibold text-[#0A1C3F] flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[#0D9488]" />
              Sanitized diagnostics included
            </p>
            <p className="text-[0.6875rem] text-slate-600">
              No passwords, PINs, auth tokens, or personal email addresses are collected.
            </p>
            <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[0.625rem] font-mono text-slate-600 pt-1">
              <span>version: {String(diagnostics.appVersion)}</span>
              <span>platform: {String(diagnostics.platform)}</span>
              <span>online: {String(diagnostics.online)}</span>
              <span>role: {String(diagnostics.role)}</span>
              <span>viewport: {String(diagnostics.viewport)}</span>
              <span>pendingSync: {String(diagnostics.pendingSyncCount)}</span>
            </div>
          </div>
        </form>
      )}
    </ModalSheet>
  );
};
