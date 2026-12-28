import React from 'react';
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import {
  buildDatePeriod,
  isCurrentPeriod,
  jumpToCurrentPeriod,
  shiftDatePeriod,
  type DatePeriod,
  type PeriodMode,
} from '../core/datePeriods';

interface DatePeriodFilterProps {
  period: DatePeriod;
  onChange: (next: DatePeriod) => void;
  /** Compact variant hides the timezone hint line */
  compact?: boolean;
  /** Optional right-side slot (e.g. export buttons) */
  trailing?: React.ReactNode;
}

const MODE_OPTIONS: { id: PeriodMode; label: string }[] = [
  { id: 'daily', label: 'Daily' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'custom', label: 'Custom' },
];

export const DatePeriodFilter: React.FC<DatePeriodFilterProps> = ({
  period,
  onChange,
  compact = false,
  trailing,
}) => {
  const atCurrent = isCurrentPeriod(period);
  const resetLabel =
    period.mode === 'daily'
      ? 'Today'
      : period.mode === 'weekly'
        ? 'This week'
        : 'This month';

  const handleModeChange = (nextMode: PeriodMode) => {
    if (nextMode === period.mode) return;
    if (nextMode === 'custom') {
      onChange(
        buildDatePeriod('custom', period.startDateKey, period.startDateKey, period.endDateKey)
      );
      return;
    }
    onChange(buildDatePeriod(nextMode, period.anchorDateKey));
  };

  return (
    <div className="rounded-[22px] dp-glass-prominent p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="inline-flex items-center gap-1 p-1 rounded-full dp-glass-regular max-w-full overflow-x-auto dp-no-scrollbar"
          role="group"
          aria-label="Date range mode"
        >
          {MODE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={period.mode === opt.id}
              onClick={() => handleModeChange(opt.id)}
              className={`px-3 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition-colors ${
                period.mode === opt.id ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {!atCurrent && (
            <button
              type="button"
              onClick={() => onChange(jumpToCurrentPeriod(period.mode))}
              className="px-3 py-1.5 rounded-full dp-glass-control text-[0.6875rem] font-semibold text-[#0A1C3F] dark:text-slate-100 whitespace-nowrap"
            >
              {resetLabel}
            </button>
          )}
          {trailing}
        </div>
      </div>

      {/* Period Navigation Bar */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => onChange(shiftDatePeriod(period, -1))}
          aria-label="Previous period"
          className="w-8 h-8 rounded-full dp-glass-control flex items-center justify-center text-[#0A1C3F] dark:text-slate-100 shrink-0"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>

        <div className="min-w-0 text-center flex items-center justify-center gap-1.5">
          <Calendar className="w-3.5 h-3.5 text-[#FF6B00] shrink-0" />
          <span className="text-xs sm:text-sm font-bold text-[#0A1C3F] dark:text-slate-100 truncate tabular-nums">
            {period.label}
          </span>
          {!compact && (
            <span className="hidden sm:inline text-[0.625rem] text-slate-500 dark:text-slate-400 font-medium">
              (EAT)
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => onChange(shiftDatePeriod(period, 1))}
          aria-label="Next period"
          className="w-8 h-8 rounded-full dp-glass-control flex items-center justify-center text-[#0A1C3F] dark:text-slate-100 shrink-0"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      {period.mode === 'custom' && (
        <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200/60 dark:border-white/10">
          <div>
            <label className="block text-[0.625rem] font-semibold text-slate-500 dark:text-slate-400 mb-1">
              From (Nairobi)
            </label>
            <input
              type="date"
              value={period.startDateKey}
              aria-label="Custom start date"
              onChange={(e) => {
                if (!e.target.value) return;
                onChange(buildDatePeriod('custom', e.target.value, e.target.value, period.endDateKey));
              }}
              className="w-full h-9 px-3 rounded-full dp-glass-input text-xs tabular-nums"
            />
          </div>
          <div>
            <label className="block text-[0.625rem] font-semibold text-slate-500 dark:text-slate-400 mb-1">
              To (Nairobi)
            </label>
            <input
              type="date"
              value={period.endDateKey}
              aria-label="Custom end date"
              onChange={(e) => {
                if (!e.target.value) return;
                onChange(buildDatePeriod('custom', period.startDateKey, period.startDateKey, e.target.value));
              }}
              className="w-full h-9 px-3 rounded-full dp-glass-input text-xs tabular-nums"
            />
          </div>
        </div>
      )}
    </div>
  );
};
