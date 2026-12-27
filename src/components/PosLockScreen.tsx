import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  ShieldAlert,
  Smartphone,
} from 'lucide-react';
import {
  formatLockoutRemaining,
  getAndroidPosSecurityBridge,
  getPosSecurityStatus,
  getRecoveryReasonMessage,
  POS_FAILED_ATTEMPT_ESCALATION_THRESHOLD,
  resetPosSecurityAsOwner,
  verifyPosCredential,
  type PosSecurityStatus,
} from '../core/posSecurity/posAccessService';

interface PosLockScreenProps {
  businessId: string;
  businessName: string;
  purpose: 'enter' | 'exit' | 'locked';
  isOwner: boolean;
  isStandaloneLocalWorkspace: boolean;
  hasLinkedGoogleAccount?: boolean;
  status: PosSecurityStatus;
  onStatusChange: (status: PosSecurityStatus) => void;
  onUnlocked: () => void;
  onCancel?: () => void;
  onEscalate?: (info: {
    failedAttempts: number;
    reason: 'failed_attempts_exceeded' | 'recovery_required' | 'forced_reauth';
  }) => void;
}

export const PosLockScreen: React.FC<PosLockScreenProps> = ({
  businessId,
  businessName,
  purpose,
  isOwner,
  isStandaloneLocalWorkspace,
  hasLinkedGoogleAccount = false,
  status,
  onStatusChange,
  onUnlocked,
  onCancel,
  onEscalate,
}) => {
  const [credential, setCredential] = useState('');
  const [showText, setShowText] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [recoveryChecked, setRecoveryChecked] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const androidBridge = getAndroidPosSecurityBridge();
  const canUseNativeKeypad = Boolean(
    androidBridge?.openNativeUnlockKeypad && status.mode === 'pin'
  );
  const canRecover = isOwner || isStandaloneLocalWorkspace;

  // Live countdown ticker while temporarily locked
  useEffect(() => {
    if (status.state !== 'TEMPORARILY_LOCKED') return;
    const timer = window.setInterval(() => {
      setNowTick(Date.now());
      const refreshed = getPosSecurityStatus(businessId);
      onStatusChange(refreshed);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [status.state, businessId, onStatusChange]);

  // Listen for native Android secure keypad unlock result
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ ok?: boolean; message?: string }>).detail;
      const refreshed = getPosSecurityStatus(businessId);
      onStatusChange(refreshed);
      if (detail?.ok) {
        setCredential('');
        setErrorMsg(null);
        onUnlocked();
      } else {
        const shouldEscalate =
          Boolean(onEscalate) &&
          hasLinkedGoogleAccount &&
          (refreshed.state === 'RECOVERY_REQUIRED' ||
            refreshed.failedAttempts >= POS_FAILED_ATTEMPT_ESCALATION_THRESHOLD);
        if (shouldEscalate && onEscalate) {
          onEscalate({
            failedAttempts: refreshed.failedAttempts,
            reason:
              refreshed.state === 'RECOVERY_REQUIRED'
                ? 'recovery_required'
                : 'failed_attempts_exceeded',
          });
          return;
        }
        if (detail?.message) {
          setErrorMsg(detail.message);
        }
      }
    };
    window.addEventListener('deliverpin:pos-native-unlock', handler);
    return () => window.removeEventListener('deliverpin:pos-native-unlock', handler);
  }, [businessId, hasLinkedGoogleAccount, onEscalate, onStatusChange, onUnlocked]);

  const isLockedOut = status.state === 'TEMPORARILY_LOCKED';
  const needsRecovery = status.state === 'RECOVERY_REQUIRED';
  const remainingMs = Math.max(0, status.remainingLockoutMs);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!credential || verifying || isLockedOut || needsRecovery) return;
    setVerifying(true);
    setErrorMsg(null);
    const candidate = credential;
    setCredential('');
    try {
      const res = await verifyPosCredential({
        businessId,
        credential: candidate,
        unlockSession: true,
      });
      onStatusChange(res.status);
      if (res.ok) {
        onUnlocked();
      } else if (res.escalated && hasLinkedGoogleAccount && onEscalate) {
        onEscalate({
          failedAttempts: res.status.failedAttempts,
          reason: res.escalationReason || 'failed_attempts_exceeded',
        });
      } else {
        setErrorMsg(res.message);
      }
    } finally {
      setVerifying(false);
    }
  };

  const handleOpenNativeKeypad = () => {
    setErrorMsg(null);
    const launched = androidBridge?.openNativeUnlockKeypad?.(businessId);
    if (!launched) {
      setErrorMsg('Could not open the Android secure keypad. You can enter your credential below.');
    }
  };

  const handleOwnerRecovery = () => {
    const res = resetPosSecurityAsOwner({
      businessId,
      isOwner,
      isStandaloneLocalWorkspace,
      confirmedConsequences: recoveryChecked,
    });
    onStatusChange(res.status);
    if (res.ok) {
      setRecoveryOpen(false);
      setRecoveryChecked(false);
      setErrorMsg(null);
      onUnlocked();
    } else {
      setErrorMsg(res.message);
    }
  };

  const heading =
    purpose === 'exit'
      ? 'Verify to Exit POS'
      : purpose === 'enter'
        ? 'Unlock Point of Sale'
        : 'POS Locked';

  return (
    <div
      className="fixed inset-0 z-[120] flex flex-col items-center justify-center p-4 dp-atmosphere overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dp-pos-lock-title"
      data-tick={nowTick}
    >
      <div className="w-full max-w-md rounded-[28px] dp-glass-prominent p-6 space-y-5 text-[#0A1C3F] dark:text-slate-100">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-[#0A1C3F] text-white flex items-center justify-center shrink-0 shadow-md">
              {needsRecovery ? (
                <ShieldAlert className="w-5 h-5 text-amber-400" />
              ) : (
                <Lock className="w-5 h-5 text-[#FF8A33]" />
              )}
            </div>
            <div className="min-w-0">
              <h1
                id="dp-pos-lock-title"
                className="text-lg font-bold leading-tight text-[#0A1C3F] dark:text-white"
              >
                {heading}
              </h1>
              <p className="text-xs text-slate-600 dark:text-slate-300 truncate mt-0.5">
                {businessName}
              </p>
            </div>
          </div>
          {onCancel && purpose !== 'locked' && (
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full dp-glass-control text-xs font-semibold shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back
            </button>
          )}
        </div>

        {status.clockRollbackDetected && (
          <div className="p-3 rounded-2xl dp-glass-amber text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Device clock moved backward. Active lockout timing is not shortened until the clock advances normally.
            </span>
          </div>
        )}

        {needsRecovery ? (
          <div className="space-y-3">
            <div className="p-3.5 rounded-2xl border border-red-200/80 dark:border-red-500/40 bg-red-50/90 dark:bg-red-950/50 text-xs text-red-900 dark:text-red-100 leading-relaxed space-y-1.5">
              <p className="font-bold">Recovery Required</p>
              <p>{getRecoveryReasonMessage(status.recoveryReason)}</p>
            </div>
            {hasLinkedGoogleAccount && onEscalate ? (
              <button
                type="button"
                onClick={() =>
                  onEscalate({
                    failedAttempts: status.failedAttempts,
                    reason: 'recovery_required',
                  })
                }
                className="w-full min-h-[46px] rounded-full dp-glass-orange-cta text-sm font-bold"
              >
                Verify with Google Account
              </button>
            ) : canRecover ? (
              <div className="space-y-3">
                <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={recoveryChecked}
                    onChange={(e) => setRecoveryChecked(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300"
                  />
                  <span>
                    I understand this resets only the local POS lock on this device for {businessName}. It does not change cloud data or other devices.
                  </span>
                </label>
                <button
                  type="button"
                  disabled={!recoveryChecked}
                  onClick={handleOwnerRecovery}
                  className="w-full min-h-[46px] rounded-full dp-glass-orange-cta text-sm font-bold disabled:opacity-50"
                >
                  Reset Local POS Lock (Owner)
                </button>
              </div>
            ) : (
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                Ask the business Owner to sign in on this device and reset the POS lock. Staff and Rider accounts cannot bypass recovery.
              </p>
            )}
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3.5">
            {isLockedOut && (
              <div
                role="alert"
                className="p-3.5 rounded-2xl border border-amber-300/80 dark:border-amber-500/40 bg-amber-50/90 dark:bg-amber-950/50 text-xs text-amber-900 dark:text-amber-100 space-y-1"
              >
                <p className="font-bold">Too many failed attempts</p>
                <p className="tabular-nums">
                  Try again in <strong>{formatLockoutRemaining(remainingMs)}</strong>.
                </p>
              </div>
            )}

            {canUseNativeKeypad && !isLockedOut && (
              <button
                type="button"
                onClick={handleOpenNativeKeypad}
                className="w-full min-h-[46px] rounded-full dp-glass-navy-cta text-sm font-semibold inline-flex items-center justify-center gap-2"
              >
                <Smartphone className="w-4 h-4 text-[#FF8A33]" />
                Use Android Secure Keypad
              </button>
            )}

            <div className="space-y-1.5">
              <label
                htmlFor="dp-pos-unlock-input"
                className="block text-xs font-semibold text-[#0A1C3F] dark:text-slate-100"
              >
                {status.mode === 'passphrase' ? 'POS Passphrase' : 'POS PIN'}
              </label>
              <div className="relative">
                <input
                  id="dp-pos-unlock-input"
                  type={showText ? 'text' : 'password'}
                  inputMode={status.mode === 'passphrase' ? 'text' : 'numeric'}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={verifying || isLockedOut}
                  value={credential}
                  onChange={(e) => {
                    setCredential(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  placeholder={
                    status.mode === 'passphrase'
                      ? 'Enter POS passphrase'
                      : 'Enter POS PIN digits'
                  }
                  className="w-full h-12 pl-4 pr-12 rounded-full dp-glass-input text-sm font-mono tracking-wider disabled:opacity-50"
                />
                <button
                  type="button"
                  onClick={() => setShowText((s) => !s)}
                  aria-label={showText ? 'Hide credential' : 'Show credential'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/10"
                >
                  {showText ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {errorMsg && (
              <p
                role="alert"
                className="text-xs font-medium text-red-700 dark:text-red-300 bg-red-50/90 dark:bg-red-950/50 border border-red-200/80 dark:border-red-500/30 rounded-2xl px-3.5 py-2"
              >
                {errorMsg}
              </p>
            )}

            <button
              type="submit"
              disabled={!credential || verifying || isLockedOut}
              className="w-full min-h-[48px] rounded-full dp-glass-orange-cta text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <KeyRound className="w-4 h-4" />
              {verifying
                ? 'Verifying...'
                : purpose === 'exit'
                  ? 'Verify & Exit POS'
                  : 'Unlock POS'}
            </button>

            <div className="pt-2 border-t border-slate-200/70 dark:border-white/12 flex flex-col gap-2">
              {hasLinkedGoogleAccount && onEscalate ? (
                <button
                  type="button"
                  onClick={() =>
                    onEscalate({
                      failedAttempts: status.failedAttempts,
                      reason: 'forced_reauth',
                    })
                  }
                  className="text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-[#0A1C3F] dark:hover:text-white underline-offset-2 hover:underline self-center py-1"
                >
                  Forgot POS credential? Verify with Google Account
                </button>
              ) : canRecover ? (
                !recoveryOpen ? (
                  <button
                    type="button"
                    onClick={() => setRecoveryOpen(true)}
                    className="text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-[#0A1C3F] dark:hover:text-white underline-offset-2 hover:underline self-center py-1"
                  >
                    Forgot POS credential? Owner local reset
                  </button>
                ) : (
                  <div className="p-3.5 rounded-2xl border border-amber-300/70 dark:border-amber-500/40 bg-amber-50/80 dark:bg-amber-950/40 space-y-2.5 text-xs text-amber-950 dark:text-amber-100">
                    <p className="font-bold">Local-Only Owner Reset</p>
                    <p className="leading-relaxed">
                      Because this project uses no paid cloud key service, resetting clears only this device&apos;s POS lock for {businessName}. Sales, products, and other devices are not affected.
                    </p>
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={recoveryChecked}
                        onChange={(e) => setRecoveryChecked(e.target.checked)}
                        className="mt-0.5 rounded border-amber-400"
                      />
                      <span>I confirm I am the business Owner and want to clear this device&apos;s POS lock.</span>
                    </label>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setRecoveryOpen(false);
                          setRecoveryChecked(false);
                        }}
                        className="flex-1 min-h-[40px] rounded-full dp-glass-control font-semibold"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={!recoveryChecked}
                        onClick={handleOwnerRecovery}
                        className="flex-1 min-h-[40px] rounded-full bg-red-600 hover:bg-red-700 text-white font-bold disabled:opacity-50"
                      >
                        Reset Lock
                      </button>
                    </div>
                  </div>
                )
              ) : (
                <p className="text-[0.6875rem] text-center text-slate-600 dark:text-slate-300">
                  Forgot the credential? Only the business Owner can reset this device&apos;s POS lock.
                </p>
              )}
            </div>
          </form>
        )}

        <p className="text-[0.6875rem] text-center text-slate-500 dark:text-slate-400 leading-relaxed">
          Works completely offline. Verifies locally on this device — never sends your PIN or passphrase over the internet.
        </p>
      </div>
    </div>
  );
};
