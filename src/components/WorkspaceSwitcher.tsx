import React, { useEffect, useRef, useState } from 'react';
import { Building2, Check, ChevronDown } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useApp } from '../core/AppContext';
import { appNavigationManager } from '../core/navigation/hierarchicalNavigation';
import type { MemberRole } from '../core/types';

function formatRoleBadge(role: MemberRole, hasRiderAccess?: boolean): string {
  if (role === 'owner') return 'Owner';
  if (role === 'rider') return 'Rider';
  return hasRiderAccess ? 'Staff · Rider' : 'Staff';
}

interface WorkspaceSwitcherProps {
  variant: 'sidebar' | 'mobile';
}

export const WorkspaceSwitcher: React.FC<WorkspaceSwitcherProps> = ({ variant }) => {
  const { activeBusiness, activeMembership, memberships, selectBusiness, user, posLockActive } = useApp();
  const [open, setOpen] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number; openUp: boolean }>({
    top: 0,
    left: 12,
    width: 240,
    openUp: false,
  });

  useEffect(() => {
    if (!open) return;
    const unregisterOverlay = appNavigationManager.registerOverlay('menu', () => {
      setOpen(false);
      return true;
    });
    const updatePos = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (!rect) return;
      const estimatedHeight = Math.min(320, memberships.length * 60 + 56);
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUp = variant === 'sidebar' || spaceBelow < estimatedHeight;
      const width = Math.max(232, Math.min(300, window.innerWidth - 24));
      let left = variant === 'sidebar' ? rect.left : rect.right - width;
      left = Math.max(12, Math.min(left, window.innerWidth - width - 12));
      setMenuPos({
        top: openUp ? rect.top - 8 : rect.bottom + 8,
        left,
        width,
        openUp,
      });
    };
    updatePos();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('resize', updatePos);
    window.addEventListener('keydown', onKey);
    return () => {
      unregisterOverlay();
      window.removeEventListener('resize', updatePos);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, memberships.length, variant]);

  if (!activeBusiness || !user) return null;

  const canSwitch = memberships.length > 1;
  const roleLabel = activeMembership
    ? formatRoleBadge(activeMembership.role, activeMembership.hasRiderAccess)
    : 'Local';

  const handleSelect = async (businessId: string) => {
    if (posLockActive) {
      return;
    }
    if (businessId === activeBusiness.id) {
      setOpen(false);
      return;
    }
    setSwitchingId(businessId);
    try {
      await selectBusiness(businessId);
    } finally {
      setSwitchingId(null);
      setOpen(false);
    }
  };

  if (variant === 'mobile' && !canSwitch) {
    return null;
  }

  return (
    <>
      {variant === 'sidebar' ? (
        <button
          ref={buttonRef}
          type="button"
          onClick={() => canSwitch && setOpen((p) => !p)}
          disabled={!canSwitch}
          aria-expanded={canSwitch ? open : undefined}
          aria-haspopup={canSwitch ? 'listbox' : undefined}
          className={`w-full px-3 py-2 rounded-2xl border transition-colors flex items-center justify-between gap-2 text-left ${
            canSwitch
              ? 'bg-white/10 hover:bg-white/16 border-white/18 text-white cursor-pointer'
              : 'bg-white/6 border-white/10 text-slate-200 cursor-default'
          }`}
        >
          <div className="min-w-0 flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-teal-400 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-xs font-bold truncate leading-tight">{activeBusiness.name}</p>
              <p className="text-[0.625rem] text-slate-300/80 font-medium leading-tight mt-0.5">
                {roleLabel}
                {canSwitch ? ` · ${memberships.length} workspaces` : ''}
              </p>
            </div>
          </div>
          {canSwitch && (
            <ChevronDown
              className={`w-3.5 h-3.5 text-slate-300 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
            />
          )}
        </button>
      ) : (
        <button
          ref={buttonRef}
          type="button"
          onClick={() => setOpen((p) => !p)}
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-label="Switch business workspace"
          className="relative z-10 min-h-[34px] max-w-[165px] px-2.5 rounded-full bg-white/12 hover:bg-white/20 border border-white/20 text-white inline-flex items-center gap-1.5 text-[0.6875rem] font-semibold"
        >
          <Building2 className="w-3.5 h-3.5 text-[#FF8A33] shrink-0" />
          <span className="truncate">{activeBusiness.name}</span>
          <ChevronDown className={`w-3 h-3 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      )}

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[9990]"
            onClick={() => setOpen(false)}
            aria-hidden="false"
          >
            <div
              role="listbox"
              aria-label="Switch business workspace"
              onClick={(e) => e.stopPropagation()}
              className="fixed dp-glass-dropdown rounded-2xl p-1.5 overflow-y-auto max-h-[60dvh]"
              style={{
                left: menuPos.left,
                width: menuPos.width,
                ...(menuPos.openUp
                  ? { bottom: window.innerHeight - menuPos.top }
                  : { top: menuPos.top }),
              }}
            >
              <div className="px-2.5 py-1.5 border-b border-slate-200/60 dark:border-white/10 mb-1">
                <p className="text-[0.625rem] font-bold uppercase tracking-wider text-slate-500">
                  Switch Workspace
                </p>
                {posLockActive && (
                  <p className="text-[0.6875rem] text-amber-700 dark:text-amber-300 mt-1 leading-snug">
                    Unlock POS before switching businesses.
                  </p>
                )}
              </div>
              <div className="space-y-1">
                {memberships.map((m) => {
                  const isActive = m.businessId === activeBusiness.id;
                  const isBusy = switchingId === m.businessId;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      disabled={isBusy || (posLockActive && !isActive)}
                      onClick={() => void handleSelect(m.businessId)}
                      className={`w-full px-2.5 py-2 rounded-xl text-left flex items-center justify-between gap-2 transition-colors disabled:opacity-50 ${
                        isActive
                          ? 'bg-[#0A1C3F] text-white'
                          : 'hover:bg-slate-100/80 dark:hover:bg-white/10 text-[#0A1C3F]'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className={`text-xs font-bold truncate ${isActive ? 'text-white' : 'text-[#0A1C3F]'}`}>
                          {m.businessName}
                        </p>
                        <p className={`text-[0.625rem] mt-0.5 ${isActive ? 'text-slate-200' : 'text-slate-500'}`}>
                          {formatRoleBadge(m.role, m.hasRiderAccess)}
                        </p>
                      </div>
                      {isActive && <Check className="w-4 h-4 text-[#FF8A33] shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
