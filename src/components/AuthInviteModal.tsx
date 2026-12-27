import React from 'react';
import { CheckCircle2, Cloud, ShieldCheck } from 'lucide-react';
import { BRAND } from '../core/branding';
import { DeliverPinIcon } from './BrandMark';
import { ModalSheet } from './ModalSheet';

interface AuthInviteModalProps {
  open: boolean;
  onClose: () => void;
  onSignIn: () => Promise<void>;
  loading?: boolean;
  savedCustomerName?: string;
}

/**
 * Optional post-save Google sign-in invitation (Scenarios B & C).
 * Only shown when online & unauthenticated AFTER a successful local save.
 * Declining never deletes or blocks local data.
 */
export const AuthInviteModal: React.FC<AuthInviteModalProps> = ({
  open,
  onClose,
  onSignIn,
  loading = false,
  savedCustomerName,
}) => {
  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Back up your saved locations"
      subtitle={savedCustomerName ? `${savedCustomerName} is saved on this device` : 'Optional account setup'}
      headerTheme="navy"
      size="sm"
    >
      <div className="space-y-4">
        <div className="flex items-center gap-3 pb-1">
          <DeliverPinIcon size={44} rounded alt={BRAND.name} />
          <div className="min-w-0">
            <p className="text-sm font-bold text-[#0A1C3F]">{BRAND.name}</p>
            <p className="text-xs text-slate-500">{BRAND.slogan}</p>
          </div>
        </div>
        <div className="flex items-start gap-3 p-3.5 rounded-2xl dp-glass-verified">
          <CheckCircle2 className="w-5 h-5 text-[#0D9488] shrink-0 mt-0.5" />
          <div className="text-xs text-[#0A1C3F] dark:text-slate-100">
            <p className="font-semibold">
              {savedCustomerName ? `"${savedCustomerName}" saved safely` : 'Location saved safely'}
            </p>
            <p className="text-slate-600 mt-0.5">
              You can keep working offline or on this device anytime—signing in is optional.
            </p>
          </div>
        </div>

        <p className="text-sm text-slate-700 leading-relaxed">
          Connect your Google account to automatically keep your customer pins, orders, and deliveries backed up across devices, invite staff, and dispatch riders.
        </p>

        <ul className="space-y-2 text-xs text-slate-600">
          <li className="flex items-center gap-2">
            <Cloud className="w-4 h-4 text-[#0A1C3F] shrink-0" />
            <span>Automatic cloud upload when online</span>
          </li>
          <li className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#0A1C3F] shrink-0" />
            <span>Private business data protected by account permissions</span>
          </li>
        </ul>

        <div className="pt-2 flex flex-col gap-2.5">
          <button
            type="button"
            disabled={loading}
            onClick={() => void onSignIn()}
            className="w-full min-h-[46px] px-4 py-2.5 rounded-full dp-glass-orange-cta font-bold text-sm disabled:opacity-60"
          >
            {loading ? 'Connecting Google account...' : 'Sign in with Google'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="w-full min-h-[44px] px-4 py-2.5 rounded-full dp-glass-control font-semibold text-sm"
          >
            Not now, continue on this device
          </button>
        </div>
      </div>
    </ModalSheet>
  );
};
