import React from 'react';
import { ArrowLeft } from 'lucide-react';

interface PageLayoutShellProps {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  backLabel?: string;
  actions?: React.ReactNode;
  subHeader?: React.ReactNode;
  maxWidthClass?: string;
  variant?: 'glass' | 'navy';
  children: React.ReactNode;
}

/**
 * Reusable persistent page header shell rendered inside the independent
 * workspace scroll container. Keeps primary title, back affordance, and
 * contextual actions accessible while page body content scrolls beneath.
 */
export const PageLayoutShell: React.FC<PageLayoutShellProps> = ({
  title,
  subtitle,
  onBack,
  backLabel = 'Back',
  actions,
  subHeader,
  maxWidthClass = 'max-w-6xl',
  variant = 'glass',
  children,
}) => {
  const isNavy = variant === 'navy';

  return (
    <div className="flex flex-col min-h-full">
      <div className="sticky top-0 z-20 px-3 pt-2.5 pb-2.5 sm:px-6 lg:px-7 dp-sticky-scrim">
        <div
          className={`${maxWidthClass} w-full mx-auto rounded-[22px] px-4 py-3 sm:px-5 ${
            isNavy ? 'dp-glass-navy text-white' : 'dp-glass-header'
          }`}
        >
          <div className="relative z-10 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              {onBack && (
                <button
                  type="button"
                  onClick={onBack}
                  aria-label={backLabel}
                  className={`min-w-[38px] min-h-[38px] rounded-full flex items-center justify-center shrink-0 transition-colors ${
                    isNavy
                      ? 'bg-white/12 border border-white/20 text-white hover:bg-white/22'
                      : 'dp-glass-control text-[#0A1C3F]'
                  }`}
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
              )}
              <div className="min-w-0">
                <h1
                  className={`text-lg sm:text-xl font-bold tracking-tight break-words leading-tight ${
                    isNavy ? 'text-white' : 'text-[#0A1C3F]'
                  }`}
                >
                  {title}
                </h1>
                {subtitle && (
                  <p
                    className={`text-[0.6875rem] sm:text-xs break-words leading-snug mt-0.5 tabular-nums ${
                      isNavy ? 'text-slate-200/85' : 'text-slate-600'
                    }`}
                  >
                    {subtitle}
                  </p>
                )}
              </div>
            </div>
            {actions && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {actions}
              </div>
            )}
          </div>
          {subHeader && (
            <div className="relative z-10 mt-3 pt-2.5 border-t border-slate-200/50 dark:border-white/12">
              {subHeader}
            </div>
          )}
        </div>
      </div>

      <div className={`flex-1 w-full ${maxWidthClass} mx-auto px-3.5 sm:px-6 lg:px-7 pt-2 pb-8`}>
        {children}
      </div>
    </div>
  );
};
