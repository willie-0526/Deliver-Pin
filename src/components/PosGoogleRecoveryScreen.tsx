import React, { useEffect, useState } from 'react';
import { AlertTriangle, HardDrive, Loader2, ShieldAlert, WifiOff } from 'lucide-react';
import { DeliverPinIcon, DeliverPinWordmark } from './BrandMark';
import { formatLockoutRemaining } from '../core/posSecurity/posAccessService';
import {
  getRecoveryCooldownRemainingMs,
  type PosRecoveryState,
} from '../core/posSecurity/posRecovery';

interface PosGoogleRecoveryScreenProps {
  recoveryState: PosRecoveryState;
  isOnline: boolean;
  busy: boolean;
  errorMessage: string | null;
  onContinueWithGoogle: () => void;
}

function maskEmailHint(email: string): string {
  const trimmed = email.trim();
  const at = trimmed.indexOf('@');
  if (at <= 1) return trimmed;
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}•••@${domain}`;
}

function getReasonCopy(reason: PosRecoveryState['reason']): { title: string; detail: string } {
  switch (reason) {
    case 'failed_attempts_exceeded':
      return {
        title: 'Security Verification Required',
        detail:
          'Too many incorrect POS passcode attempts were entered. Access to POS and DeliverPin is paused until the originally linked Google account verifies this device.',
      };
    case 'recovery_required':
      return {
        title: 'Security Verification Required',
        detail:
          'Local POS lock data needs recovery. Sign in with the originally linked Google account to revalidate your access before resetting the lock.',
      };
    case 'forced_reauth':
    default:
      return {
        title: 'Google Verification Required',
        detail:
          'To protect this workspace, sign in freshly with the originally linked Google account before returning to DeliverPin.',
      };
  }
}

/**
 * Mandatory full-screen Google-only recovery gate.
 * Renders above all ordinary DeliverPin routes, login screens, and tabs.
 * Contains NO email/password inputs, NO alternative providers, and NO bypass/close controls.
 */
export const PosGoogleRecoveryScreen: React.FC<PosGoogleRecoveryScreenProps> = ({
  recoveryState,
  isOnline,
  busy,
  errorMessage,
  onContinueWithGoogle,
}) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const cooldownRemainingMs = getRecoveryCooldownRemainingMs(recoveryState, nowMs);
  const inCooldown = cooldownRemainingMs > 0;
  const displayError = errorMessage || recoveryState.lastError;
  const copy = getReasonCopy(recoveryState.reason);

  useEffect(() => {
    if (!inCooldown) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [inCooldown]);

  const hint = recoveryState.expectedEmail ? maskEmailHint(recoveryState.expectedEmail) : '';

  return (
    <div
      className="fixed inset-0 z-[200] flex flex-col items-center justify-center p-4 dp-atmosphere overflow-y-auto"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="dp-pos-recovery-title"
      aria-describedby="dp-pos-recovery-desc"
    >
      <div className="w-full max-w-md rounded-[28px] dp-glass-prominent p-6 space-y-5 text-[#0A1C3F] dark:text-slate-100">
        <div className="flex items-center justify-between gap-3">
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full dp-glass-navy">
            <DeliverPinIcon size={22} />
            <DeliverPinWordmark onDark size="sm" />
          </div>
          <span className="text-[0.6875rem] font-bold uppercase tracking-wide text-red-700 dark:text-red-300">
            Locked
          </span>
        </div>

        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-2xl bg-[#0A1C3F] text-white flex items-center justify-center shrink-0 shadow-md">
            <ShieldAlert className="w-5 h-5 text-[#FF8A33]" />
          </div>
          <div className="min-w-0 space-y-1">
            <h1
              id="dp-pos-recovery-title"
              className="text-lg font-bold leading-tight text-[#0A1C3F] dark:text-white"
            >
              {copy.title}
            </h1>
            <p className="text-xs font-semibold text-slate-600 dark:text-slate-300 truncate">
              {recoveryState.businessName}
            </p>
          </div>
        </div>

        <p
          id="dp-pos-recovery-desc"
          className="text-xs leading-relaxed text-slate-700 dark:text-slate-200"
        >
          {copy.detail}
        </p>

        <div className="rounded-2xl border border-slate-200/80 dark:border-white/15 bg-white/60 dark:bg-white/5 p-3.5 text-xs space-y-1.5 text-slate-700 dark:text-slate-200">
          {hint && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 dark:text-slate-400">Linked Google account</span>
              <span className="font-mono font-semibold text-[#0A1C3F] dark:text-white truncate">
                {hint}
              </span>
            </div>
          )}
          {recoveryState.failedAttempts > 0 && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 dark:text-slate-400">Failed POS attempts</span>
              <span className="font-bold tabular-nums text-red-700 dark:text-red-300">
                {recoveryState.failedAttempts}
              </span>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400">Sign-in method</span>
            <span className="font-semibold text-[#0A1C3F] dark:text-white">Google only</span>
          </div>
        </div>

        {!isOnline && (
          <div
            role="status"
            className="p-3.5 rounded-2xl border border-amber-300/80 dark:border-amber-500/40 bg-amber-50/95 dark:bg-amber-950/50 text-xs text-amber-950 dark:text-amber-100 flex items-start gap-2.5 leading-relaxed"
          >
            <WifiOff className="w-4 h-4 shrink-0 mt-0.5 text-amber-700 dark:text-amber-300" />
            <div>
              <p className="font-bold">Internet connection required</p>
              <p className="mt-0.5">
                Offline cached sessions cannot clear security recovery. Reconnect to the internet to continue with Google Sign-In.
              </p>
            </div>
          </div>
        )}

        {inCooldown && (
          <div
            role="status"
            className="p-3 rounded-2xl dp-glass-amber text-xs text-amber-950 dark:text-amber-100 flex items-start gap-2"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="tabular-nums">
              Too many recovery attempts. Wait <strong>{formatLockoutRemaining(cooldownRemainingMs)}</strong> before trying again.
            </span>
          </div>
        )}

        {displayError && (
          <p
            role="alert"
            className="text-xs font-medium text-red-800 dark:text-red-200 bg-red-50/95 dark:bg-red-950/50 border border-red-200/80 dark:border-red-500/35 rounded-2xl px-3.5 py-2.5 leading-relaxed"
          >
            {displayError}
          </p>
        )}

        <button
          type="button"
          disabled={!isOnline || busy || inCooldown}
          onClick={onContinueWithGoogle}
          className="w-full min-h-[50px] rounded-full dp-glass-orange-cta text-sm font-bold inline-flex items-center justify-center gap-2.5 disabled:opacity-50"
        >
          {busy ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Verifying Google Account...
            </>
          ) : (
            <>
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="w-4 h-4 shrink-0"
              >
                <path
                  fill="currentColor"
                  d="M21.35 11.1h-9.18v2.92h5.27c-.23 1.24-.92 2.29-1.96 2.99v2.48h3.17c1.86-1.71 2.93-4.23 2.93-7.24 0-.39-.04-.78-.23-1.15z"
                />
                <path
                  fill="currentColor"
                  d="M12.17 21c2.65 0 4.88-.88 6.5-2.38l-3.17-2.48c-.88.59-2 .94-3.33.94-2.56 0-4.73-1.73-5.51-4.05H3.38v2.55C4.99 18.78 8.32 21 12.17 21z"
                />
                <path
                  fill="currentColor"
                  d="M6.66 13.03a5.98 5.98 0 0 1 0-3.82V6.66H3.38a9.99 9.99 0 0 0 0 8.92l3.28-2.55z"
                />
                <path
                  fill="currentColor"
                  d="M12.17 6.92c1.44 0 2.74.5 3.76 1.47l2.82-2.82C17.04 3.98 14.82 3 12.17 3 8.32 3 4.99 5.22 3.38 8.45l3.28 2.55c.78-2.32 2.95-4.08 5.51-4.08z"
                />
              </svg>
              Continue with Google
            </>
          )}
        </button>

        <div className="space-y-2 pt-2 border-t border-slate-200/70 dark:border-white/12 text-[0.6875rem] text-slate-600 dark:text-slate-300 leading-relaxed">
          <div className="flex items-start gap-2">
            <HardDrive className="w-3.5 h-3.5 text-[#0F766E] dark:text-teal-400 shrink-0 mt-0.5" />
            <span>
              Your business records and pending uploads remain safely stored on this device.
            </span>
          </div>
          <p className="text-slate-500 dark:text-slate-400">
            Google manages password, passkey, and 2-Step Verification prompts. DeliverPin never asks for or stores your Google password.
          </p>
        </div>
      </div>
    </div>
  );
};
