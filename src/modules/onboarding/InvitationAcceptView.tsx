import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Clock,
  Download,
  Loader2,
  LogOut,
  Mail,
  ShieldCheck,
  X,
} from 'lucide-react';
import { DeliverPinIcon, DeliverPinWordmark } from '../../components/BrandMark';
import { useApp } from '../../core/AppContext';
import {
  fetchInvitationForAuthenticatedUser,
  fetchInvitationPreviewByToken,
} from '../../core/cloudService';
import {
  clearPendingInviteToken,
  getConfiguredAppDownloadUrl,
  isValidInviteTokenFormat,
  savePendingInviteToken,
} from '../../core/invitations';
import type { BusinessInvitation, InvitationPreview } from '../../core/types';

interface InvitationAcceptViewProps {
  rawToken?: string;
  rawCode?: string;
  initialPreview?: InvitationPreview | null;
  onDismiss: () => void;
}

export const InvitationAcceptView: React.FC<InvitationAcceptViewProps> = ({
  rawToken,
  rawCode,
  initialPreview = null,
  onDismiss,
}) => {
  const {
    user,
    authLoading,
    authError,
    signInWithGoogle,
    signOutUser,
    acceptInvitation,
    declineInvitation,
  } = useApp();

  const [loadingPreview, setLoadingPreview] = useState(!initialPreview);
  const [preview, setPreview] = useState<InvitationPreview | null>(initialPreview);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [checkingFull, setCheckingFull] = useState(false);
  const [fullInvitation, setFullInvitation] = useState<BusinessInvitation | null>(null);
  const [emailMismatch, setEmailMismatch] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const [acting, setActing] = useState<'accept' | 'decline' | null>(null);
  const [doneState, setDoneState] = useState<'accepted' | 'declined' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const downloadUrl = getConfiguredAppDownloadUrl();

  const loadPreview = useCallback(async () => {
    if (initialPreview) {
      setPreview(initialPreview);
      setPreviewError(null);
      setLoadingPreview(false);
      return;
    }
    setLoadingPreview(true);
    setPreviewError(null);
    if (!rawToken || !isValidInviteTokenFormat(rawToken)) {
      setPreview(null);
      setPreviewError('This invitation link is invalid or incomplete. Please ask the business owner to send a fresh link.');
      setLoadingPreview(false);
      return;
    }
    try {
      const data = await fetchInvitationPreviewByToken(rawToken);
      if (!data) {
        setPreview(null);
        setPreviewError('This invitation link could not be found. It may have been replaced, revoked, or expired.');
      } else {
        setPreview(data);
        // Save pending token for deferred recovery across sign-in or app install
        if (data.status === 'pending' && data.expiresAt > Date.now()) {
          savePendingInviteToken(rawToken);
        }
      }
    } catch {
      setPreviewError('Unable to verify this invitation right now. Check your internet connection and try again.');
    } finally {
      setLoadingPreview(false);
    }
  }, [rawToken, initialPreview]);

  useEffect(() => {
    void loadPreview();
  }, [loadPreview]);

  // Once authenticated, verify the signed-in email matches the invitation via Firestore RBAC
  useEffect(() => {
    if (!user || !preview) {
      setFullInvitation(null);
      setEmailMismatch(false);
      setVerifyError(null);
      return;
    }
    if (preview.status !== 'pending' || preview.expiresAt <= Date.now()) {
      return;
    }
    let active = true;
    setCheckingFull(true);
    setEmailMismatch(false);
    setVerifyError(null);
    void fetchInvitationForAuthenticatedUser(preview.invitationId).then((res) => {
      if (!active) return;
      setCheckingFull(false);
      if (res.mismatch) {
        setEmailMismatch(true);
        setFullInvitation(null);
      } else if (res.invitation) {
        if (rawCode) {
          if (res.invitation.codeHash && res.invitation.codeHash !== preview.tokenHash) {
            setVerifyError('This invitation code has been replaced by a newer invitation. Ask the business owner for the latest code.');
            setFullInvitation(null);
          } else {
            setFullInvitation(res.invitation);
          }
        } else if (res.invitation.tokenHash && res.invitation.tokenHash !== preview.tokenHash) {
          setVerifyError('This invitation link has been replaced by a newer link. Ask the business owner for the latest invitation.');
          setFullInvitation(null);
        } else {
          setFullInvitation(res.invitation);
        }
      } else {
        setVerifyError(res.error || 'Could not load invitation details.');
      }
    });
    return () => {
      active = false;
    };
  }, [user, preview, rawCode]);

  const isExpired = Boolean(preview && preview.status === 'pending' && preview.expiresAt <= Date.now());
  const effectiveStatus = isExpired ? 'expired' : preview?.status;

  const handleAccept = async () => {
    if (!fullInvitation) return;
    setActing('accept');
    setActionError(null);
    try {
      await acceptInvitation(fullInvitation, rawCode ? { rawCode } : rawToken);
      clearPendingInviteToken();
      setDoneState('accepted');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to accept invitation.');
    } finally {
      setActing(null);
    }
  };

  const handleDecline = async () => {
    if (!fullInvitation) return;
    setActing('decline');
    setActionError(null);
    try {
      await declineInvitation(fullInvitation);
      clearPendingInviteToken();
      setDoneState('declined');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to decline invitation.');
    } finally {
      setActing(null);
    }
  };

  const handleLeave = () => {
    if (effectiveStatus !== 'pending' || doneState) {
      clearPendingInviteToken();
    }
    onDismiss();
  };

  return (
    <div className="h-[100dvh] overflow-y-auto overscroll-contain dp-atmosphere flex flex-col">
      <header className="mx-3 mt-3 px-4 py-3 rounded-[22px] dp-glass-navy text-white flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <DeliverPinIcon size={32} elevated />
          <DeliverPinWordmark onDark size="md" />
        </div>
        <button
          type="button"
          onClick={handleLeave}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-white/90 hover:text-white px-3.5 py-2 rounded-full bg-white/10 hover:bg-white/20 border border-white/20"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to App
        </button>
      </header>

      <main className="flex-1 w-full max-w-lg mx-auto p-4 sm:p-8 flex flex-col justify-center">
        <div className="rounded-[28px] dp-glass-prominent p-6 space-y-5">
          {loadingPreview ? (
            <div className="py-10 flex flex-col items-center justify-center gap-3 text-slate-600">
              <Loader2 className="w-6 h-6 animate-spin text-[#FF6B00]" />
              <p className="text-sm font-medium">Verifying invitation link…</p>
            </div>
          ) : previewError || !preview ? (
            <div className="space-y-4 text-center py-4">
              <div className="w-12 h-12 mx-auto rounded-full dp-glass-amber flex items-center justify-center">
                <AlertTriangle className="w-6 h-6 text-[#FF6B00]" />
              </div>
              <div className="space-y-1.5">
                <h1 className="text-lg font-bold text-[#0A1C3F]">Invitation unavailable</h1>
                <p className="text-sm text-slate-600 leading-relaxed">{previewError}</p>
              </div>
              <button
                type="button"
                onClick={handleLeave}
                className="w-full min-h-[46px] rounded-full dp-glass-navy-cta text-sm font-semibold"
              >
                Open DeliverPin
              </button>
            </div>
          ) : doneState === 'accepted' ? (
            <div className="space-y-4 text-center py-3">
              <div className="w-14 h-14 mx-auto rounded-full bg-teal-50/90 border border-teal-200 flex items-center justify-center shadow-sm">
                <Check className="w-7 h-7 text-[#0D9488]" />
              </div>
              <div className="space-y-1.5">
                <p className="text-[0.6875rem] font-bold uppercase tracking-wider text-[#0D9488]">
                  Invitation Accepted
                </p>
                <h1 className="text-xl font-bold text-[#0A1C3F]">
                  Welcome to {preview.businessName}
                </h1>
                <p className="text-xs text-slate-600">
                  Assigned role: <strong className="text-[#0A1C3F]">{preview.roleLabel}</strong>
                </p>
              </div>
              <div className="rounded-[20px] dp-glass-regular p-4 text-left text-xs text-slate-700 space-y-1.5">
                <p className="font-bold text-[#0A1C3F] flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[#0D9488] shrink-0" />
                  Offline access enabled
                </p>
                <p>
                  DeliverPin downloads your authorized workspace records locally so you can keep working during poor
                  connectivity and upload changes automatically when back online.
                </p>
              </div>
              <div className="space-y-2.5 pt-1">
                <button
                  type="button"
                  onClick={handleLeave}
                  className="w-full min-h-[48px] rounded-full dp-glass-navy-cta text-sm font-bold"
                >
                  Continue to Workspace
                </button>
                {downloadUrl && (
                  <a
                    href={downloadUrl}
                    rel="noopener noreferrer"
                    className="w-full min-h-[46px] rounded-full dp-glass-orange-cta text-sm font-bold inline-flex items-center justify-center gap-2"
                  >
                    <Download className="w-4 h-4" />
                    Download DeliverPin for Android
                  </a>
                )}
              </div>
            </div>
          ) : doneState === 'declined' ? (
            <div className="space-y-4 text-center py-4">
              <div className="w-12 h-12 mx-auto rounded-full dp-glass-regular flex items-center justify-center">
                <X className="w-6 h-6 text-slate-600" />
              </div>
              <div className="space-y-1.5">
                <h1 className="text-lg font-bold text-[#0A1C3F]">Invitation declined</h1>
                <p className="text-sm text-slate-600">
                  You declined the invitation to join <strong>{preview.businessName}</strong>. No membership was created.
                </p>
              </div>
              <button
                type="button"
                onClick={handleLeave}
                className="w-full min-h-[46px] rounded-full dp-glass-navy-cta text-sm font-semibold"
              >
                Continue to DeliverPin
              </button>
            </div>
          ) : (
            <>
              {/* Business identity header */}
              <div className="flex items-start gap-3.5">
                {preview.businessLogoUrl ? (
                  <img
                    src={preview.businessLogoUrl}
                    alt={`${preview.businessName} logo`}
                    className="w-14 h-14 rounded-2xl object-cover border border-white/80 shadow-sm shrink-0"
                  />
                ) : (
                  <div className="w-14 h-14 rounded-2xl dp-glass-navy text-white flex items-center justify-center shrink-0">
                    <Mail className="w-6 h-6 text-[#FF8A33]" />
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-[0.6875rem] font-bold uppercase tracking-wider text-[#FF6B00]">
                    Team Invitation
                  </p>
                  <h1 className="text-xl font-bold text-[#0A1C3F] truncate">
                    {preview.businessName}
                  </h1>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Invited by <span className="font-semibold text-[#0A1C3F]">{preview.invitedByName}</span>
                  </p>
                </div>
              </div>

              {/* Invitation summary card */}
              <div className="rounded-[20px] dp-glass-regular p-4 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-600">Assigned Role</span>
                  <span className="font-bold text-[#0A1C3F]">{preview.roleLabel}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-600">Invited Account</span>
                  <span className="font-mono font-semibold text-[#0A1C3F]">{preview.maskedEmail}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-600 flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" />
                    Expires
                  </span>
                  <span className="font-medium text-slate-800">
                    {new Date(preview.expiresAt).toLocaleString('en-KE', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-600">Status</span>
                  <span
                    className={`px-2.5 py-0.5 rounded-full font-bold capitalize ${
                      effectiveStatus === 'pending'
                        ? 'bg-amber-50/90 text-amber-800 border border-amber-300/80'
                        : effectiveStatus === 'accepted'
                          ? 'bg-teal-50/90 text-[#0F766E] border border-teal-300/80'
                          : 'bg-slate-200/80 text-slate-700'
                    }`}
                  >
                    {effectiveStatus === 'rejected' ? 'declined' : effectiveStatus}
                  </span>
                </div>
              </div>

              {effectiveStatus !== 'pending' ? (
                <div className="p-3.5 rounded-[20px] dp-glass-regular text-xs text-slate-700 space-y-1">
                  <p className="font-bold text-[#0A1C3F]">
                    {effectiveStatus === 'expired'
                      ? 'This invitation has expired.'
                      : effectiveStatus === 'revoked'
                        ? 'This invitation has been revoked or replaced.'
                        : effectiveStatus === 'accepted'
                          ? 'This invitation has already been accepted.'
                          : 'This invitation has already been declined.'}
                  </p>
                  <p>Contact {preview.invitedByName} at {preview.businessName} if you need a new invitation link.</p>
                </div>
              ) : !user ? (
                <div className="space-y-3">
                  <div className="p-3.5 rounded-[20px] dp-glass-verified text-xs text-slate-700 flex items-start gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#0D9488] shrink-0 mt-0.5" />
                    <span>
                      Sign in with <strong>{preview.maskedEmail}</strong> to verify your identity and respond. No membership is activated until you tap <strong>Accept Invitation</strong>.
                    </span>
                  </div>
                  {authError && (
                    <p className="text-xs text-red-700 bg-red-50/90 border border-red-200 rounded-2xl px-3.5 py-2">
                      {authError}
                    </p>
                  )}
                  <button
                    type="button"
                    disabled={authLoading}
                    onClick={() => void signInWithGoogle()}
                    className="w-full min-h-[48px] rounded-full dp-glass-orange-cta text-sm font-bold disabled:opacity-60"
                  >
                    {authLoading ? 'Signing in…' : 'Sign in with Google to Respond'}
                  </button>
                  {downloadUrl && (
                    <a
                      href={downloadUrl}
                      rel="noopener noreferrer"
                      className="w-full min-h-[44px] rounded-full dp-glass-control text-[#0A1C3F] text-xs font-semibold inline-flex items-center justify-center gap-2"
                    >
                      <Download className="w-4 h-4" />
                      Download DeliverPin for Android
                    </a>
                  )}
                </div>
              ) : checkingFull ? (
                <div className="py-4 flex items-center justify-center gap-2 text-xs text-slate-600">
                  <Loader2 className="w-4 h-4 animate-spin text-[#FF6B00]" />
                  Checking your account eligibility…
                </div>
              ) : emailMismatch ? (
                <div className="space-y-3">
                  <div className="p-3.5 rounded-[20px] dp-glass-amber text-xs text-amber-900 space-y-1">
                    <p className="font-bold flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                      Signed-in email does not match
                    </p>
                    <p>
                      You are signed in as <strong>{user.email}</strong>, but this invitation was sent to{' '}
                      <strong>{preview.maskedEmail}</strong>. Sign out and sign in with the invited email address to accept.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void signOutUser()}
                    className="w-full min-h-[46px] rounded-full dp-glass-control text-[#0A1C3F] text-sm font-semibold inline-flex items-center justify-center gap-2"
                  >
                    <LogOut className="w-4 h-4" />
                    Sign Out &amp; Switch Account
                  </button>
                </div>
              ) : verifyError ? (
                <div className="p-3.5 rounded-[20px] bg-red-50/90 border border-red-200 text-xs text-red-800">
                  {verifyError}
                </div>
              ) : fullInvitation ? (
                <div className="space-y-3">
                  {fullInvitation.message && (
                    <div className="p-3.5 rounded-[20px] dp-glass-amber text-xs text-slate-700">
                      <p className="font-semibold text-[#0A1C3F] mb-0.5">
                        Note from {preview.invitedByName}:
                      </p>
                      <p className="whitespace-pre-wrap">{fullInvitation.message}</p>
                    </div>
                  )}
                  {actionError && (
                    <p className="text-xs text-red-700 bg-red-50/90 border border-red-200 rounded-2xl px-3.5 py-2 font-medium">
                      {actionError}
                    </p>
                  )}
                  <button
                    type="button"
                    disabled={Boolean(acting)}
                    onClick={() => void handleAccept()}
                    className="w-full min-h-[48px] rounded-full dp-glass-orange-cta text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    {acting === 'accept' ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Check className="w-4 h-4" />
                    )}
                    Accept Invitation
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(acting)}
                    onClick={() => void handleDecline()}
                    className="w-full min-h-[44px] rounded-full dp-glass-control text-slate-700 text-xs font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    {acting === 'decline' ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <X className="w-4 h-4" />
                    )}
                    Decline Invitation
                  </button>
                </div>
              ) : null}

              {effectiveStatus !== 'pending' && (
                <button
                  type="button"
                  onClick={handleLeave}
                  className="w-full min-h-[46px] rounded-full dp-glass-navy-cta text-sm font-semibold"
                >
                  Continue to DeliverPin
                </button>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
};
