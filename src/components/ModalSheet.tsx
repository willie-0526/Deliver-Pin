import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { appNavigationManager } from '../core/navigation/hierarchicalNavigation';

interface ModalSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  headerTheme?: 'navy' | 'white';
  size?: 'sm' | 'md' | 'lg' | 'xl';
  footer?: React.ReactNode;
  children: React.ReactNode;
}

export const ModalSheet: React.FC<ModalSheetProps> = ({
  open,
  onClose,
  title,
  subtitle,
  headerTheme = 'navy',
  size = 'md',
  footer,
  children,
}) => {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const unregisterOverlay = appNavigationManager.registerOverlay('modal', () => {
      onCloseRef.current();
      return true;
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      unregisterOverlay();
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!open) return null;

  const widthClass =
    size === 'sm'
      ? 'sm:max-w-md'
      : size === 'lg'
        ? 'sm:max-w-2xl'
        : size === 'xl'
          ? 'sm:max-w-4xl'
          : 'sm:max-w-lg';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center dp-glass-backdrop sm:p-4 animate-dp-fade"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className={`w-full ${widthClass} dp-glass-modal rounded-t-[28px] sm:rounded-[28px] overflow-hidden flex flex-col max-h-[92dvh] animate-dp-sheet`}
      >
        <div
          className={`relative flex items-start justify-between gap-3 px-5 py-4 shrink-0 overflow-hidden ${
            headerTheme === 'navy'
              ? 'dp-glass-modal-header text-white'
              : 'dp-glass-regular text-[#0A1C3F] border-b border-slate-200/60'
          }`}
        >
          {headerTheme === 'navy' && (
            <span aria-hidden="true" className="dp-refract-layer dp-refract-layer-soft opacity-45" />
          )}
          <div className="min-w-0 relative z-10">
            <h2 className="text-base font-bold tracking-tight break-words leading-snug">{title}</h2>
            {subtitle && (
              <p
                className={`text-xs mt-0.5 break-words leading-snug ${
                  headerTheme === 'navy' ? 'text-slate-200/85' : 'text-slate-500'
                }`}
              >
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className={`relative z-10 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-full transition-all shrink-0 active:scale-95 ${
              headerTheme === 'navy'
                ? 'bg-white/12 text-white border border-white/22 hover:bg-white/22 shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]'
                : 'dp-glass-control'
            }`}
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>

        {footer && (
          <div className="px-5 py-3.5 dp-glass-modal-footer shrink-0 pb-safe">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
};
