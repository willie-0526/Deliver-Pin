import React, { useState } from 'react';
import { Eye, EyeOff, Lock } from 'lucide-react';
import { ModalSheet } from './ModalSheet';
import {
  changePosCredential,
  configurePosCredential,
  disablePosCredential,
  getPosSecurityAssurancePreview,
  resetPosSecurityAsOwner,
  type PosSecurityStatus,
} from '../core/posSecurity/posAccessService';
import { POS_CREDENTIAL_LIMITS, type PosCredentialMode } from '../core/posSecurity/pinPolicy';

export type PosSecurityModalAction = 'setup' | 'change' | 'disable' | 'recover';

interface PosSecurityModalProps {
  open: boolean;
  action: PosSecurityModalAction;
  businessId: string;
  businessName: string;
  businessPhones?: string[];
  isOwner: boolean;
  isStandaloneLocalWorkspace: boolean;
  currentStatus: PosSecurityStatus;
  onClose: () => void;
  onCompleted: (status: PosSecurityStatus, message: string) => void;
}

export const PosSecurityModal: React.FC<PosSecurityModalProps> = ({
  open,
  action,
  businessId,
  businessName,
  businessPhones,
  isOwner,
  isStandaloneLocalWorkspace,
  currentStatus,
  onClose,
  onCompleted,
}) => {
  const [mode, setMode] = useState<PosCredentialMode>(currentStatus.mode || 'pin');
  const [currentCred, setCurrentCred] = useState('');
  const [newCred, setNewCred] = useState('');
  const [confirmCred, setConfirmCred] = useState('');
  const [showText, setShowText] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const canManage = isOwner || isStandaloneLocalWorkspace;
  const assurancePreview = getPosSecurityAssurancePreview();

  const clearFields = () => {
    setCurrentCred('');
    setNewCred('');
    setConfirmCred('');
    setConfirmReset(false);
    setErrorMsg(null);
  };

  const handleClose = () => {
    clearFields();
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      if (action === 'setup') {
        const res = await configurePosCredential({
          businessId,
          mode,
          credential: newCred,
          confirmCredential: confirmCred,
          canManage,
          businessPhones,
        });
        if (!res.ok) {
          setErrorMsg(res.message);
          return;
        }
        clearFields();
        onCompleted(res.status, res.message);
        return;
      }

      if (action === 'change') {
        const res = await changePosCredential({
          businessId,
          currentCredential: currentCred,
          nextMode: mode,
          nextCredential: newCred,
          confirmNextCredential: confirmCred,
          canManage,
          businessPhones,
        });
        if (!res.ok) {
          setErrorMsg(res.message);
          return;
        }
        clearFields();
        onCompleted(res.status, res.message);
        return;
      }

      if (action === 'disable') {
        const res = await disablePosCredential({
          businessId,
          currentCredential: currentCred,
          canManage,
        });
        if (!res.ok) {
          setErrorMsg(res.message);
          return;
        }
        clearFields();
        onCompleted(res.status, res.message);
        return;
      }

      const res = resetPosSecurityAsOwner({
        businessId,
        isOwner,
        isStandaloneLocalWorkspace,
        confirmedConsequences: confirmReset,
      });
      if (!res.ok) {
        setErrorMsg(res.message);
        return;
      }
      clearFields();
      onCompleted(res.status, res.message);
    } finally {
      setBusy(false);
    }
  };

  const titleMap: Record<PosSecurityModalAction, string> = {
    setup: 'Set Up POS Lock',
    change: 'Change POS Credential',
    disable: 'Disable POS Lock',
    recover: 'Owner Local POS Recovery',
  };

  const minLenNote =
    mode === 'pin'
      ? `${POS_CREDENTIAL_LIMITS.PIN_MIN_LENGTH}–${POS_CREDENTIAL_LIMITS.PIN_MAX_LENGTH} digits (no repeating, sequential, common, date, or business phone patterns).`
      : assurancePreview.tier === 'web_lower_assurance'
        ? 'At least 12 characters with 4+ distinct characters.'
        : 'At least 10 characters with 4+ distinct characters.';

  return (
    <ModalSheet
      open={open}
      onClose={handleClose}
      title={titleMap[action]}
      subtitle={`${businessName} · This device only`}
      size="sm"
    >
      <form onSubmit={handleSubmit} className="space-y-4 text-xs text-[#0A1C3F] dark:text-slate-100">
        {!canManage && (
          <div className="p-3 rounded-2xl dp-glass-amber text-amber-900 dark:text-amber-100">
            Only the business Owner can manage POS lock credentials.
          </div>
        )}

        {(action === 'change' || action === 'disable') && (
          <div className="space-y-1.5">
            <label htmlFor="dp-pos-cur-cred" className="block font-semibold">
              Current POS {currentStatus.mode === 'passphrase' ? 'passphrase' : 'PIN'}
            </label>
            <div className="relative">
              <input
                id="dp-pos-cur-cred"
                type={showText ? 'text' : 'password'}
                inputMode={currentStatus.mode === 'passphrase' ? 'text' : 'numeric'}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                value={currentCred}
                onChange={(e) => setCurrentCred(e.target.value)}
                className="w-full h-11 pl-4 pr-11 rounded-full dp-glass-input font-mono"
                placeholder="Enter current credential"
              />
              <button
                type="button"
                onClick={() => setShowText((s) => !s)}
                aria-label={showText ? 'Hide credential' : 'Show credential'}
                className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full flex items-center justify-center text-slate-500"
              >
                {showText ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>
        )}

        {(action === 'setup' || action === 'change') && (
          <>
            <div className="space-y-1.5">
              <span className="block font-semibold">Credential type</span>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: 'pin', label: 'Numeric PIN' },
                    { id: 'passphrase', label: 'Passphrase' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={mode === opt.id}
                    onClick={() => {
                      setMode(opt.id);
                      setNewCred('');
                      setConfirmCred('');
                    }}
                    className={`min-h-[42px] rounded-full font-semibold transition-colors ${
                      mode === opt.id ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300 leading-snug">
                {minLenNote}
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="dp-pos-new-cred" className="block font-semibold">
                New {mode === 'passphrase' ? 'passphrase' : 'PIN'}
              </label>
              <div className="relative">
                <input
                  id="dp-pos-new-cred"
                  type={showText ? 'text' : 'password'}
                  inputMode={mode === 'passphrase' ? 'text' : 'numeric'}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={newCred}
                  onChange={(e) => setNewCred(e.target.value)}
                  className="w-full h-11 pl-4 pr-11 rounded-full dp-glass-input font-mono"
                  placeholder={mode === 'passphrase' ? 'Choose a strong passphrase' : '8–16 digits'}
                />
                <button
                  type="button"
                  onClick={() => setShowText((s) => !s)}
                  aria-label={showText ? 'Hide credential' : 'Show credential'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full flex items-center justify-center text-slate-500"
                >
                  {showText ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="dp-pos-confirm-cred" className="block font-semibold">
                Confirm {mode === 'passphrase' ? 'passphrase' : 'PIN'}
              </label>
              <input
                id="dp-pos-confirm-cred"
                type={showText ? 'text' : 'password'}
                inputMode={mode === 'passphrase' ? 'text' : 'numeric'}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={confirmCred}
                onChange={(e) => setConfirmCred(e.target.value)}
                className="w-full h-11 px-4 rounded-full dp-glass-input font-mono"
                placeholder="Re-enter to confirm"
              />
            </div>

            <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300 leading-relaxed">
              Your credential is never stored in plain text, uploaded to the cloud, or displayed again. Repeated wrong guesses trigger progressive lockouts up to 24 hours.
            </p>
          </>
        )}

        {action === 'disable' && (
          <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
            Disabling removes the local POS lock for <strong>{businessName}</strong> on this device only. Anyone with access to this workspace session will be able to open POS without a credential.
          </p>
        )}

        {action === 'recover' && (
          <div className="space-y-3">
            <div className="p-3.5 rounded-2xl dp-glass-amber text-amber-950 dark:text-amber-100 leading-relaxed space-y-1">
              <p className="font-bold">Local-Only Recovery Scope</p>
              <p>
                This clears the stored POS credential and lockout counter for <strong>{businessName}</strong> on this device only. It does not affect sales records, inventory, cloud backups, or other devices.
              </p>
            </div>
            <label className="flex items-start gap-2.5 cursor-pointer text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={confirmReset}
                onChange={(e) => setConfirmReset(e.target.checked)}
                className="mt-0.5 rounded border-slate-300"
              />
              <span>I confirm I am the business Owner and want to reset this device&apos;s POS lock.</span>
            </label>
          </div>
        )}

        {errorMsg && (
          <p
            role="alert"
            className="text-xs font-medium text-red-700 dark:text-red-300 bg-red-50/90 dark:bg-red-950/50 border border-red-200/80 dark:border-red-500/30 rounded-2xl px-3.5 py-2"
          >
            {errorMsg}
          </p>
        )}

        <div className="flex items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={handleClose}
            className="flex-1 min-h-[44px] rounded-full dp-glass-control font-semibold"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={
              !canManage ||
              busy ||
              (action === 'recover' && !confirmReset) ||
              (action === 'disable' && !currentCred)
            }
            className={`flex-1 min-h-[44px] rounded-full font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 ${
              action === 'disable' || action === 'recover'
                ? 'bg-red-600 hover:bg-red-700 text-white'
                : 'dp-glass-orange-cta'
            }`}
          >
            <Lock className="w-3.5 h-3.5" />
            {busy
              ? 'Saving...'
              : action === 'setup'
                ? 'Enable POS Lock'
                : action === 'change'
                  ? 'Save Changes'
                  : action === 'disable'
                    ? 'Disable Lock'
                    : 'Reset Lock'}
          </button>
        </div>
      </form>
    </ModalSheet>
  );
};
