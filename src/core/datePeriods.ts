/**
 * Africa/Nairobi (EAT, UTC+3, zero DST) Date Period Engine
 *
 * All calendar day, Monday–Sunday week, calendar month, and custom range
 * boundaries are computed deterministically in Africa/Nairobi (+03:00)
 * regardless of the device or server timezone.
 */

import type { Expense, Order, PaymentRecord, Sale } from './types';

export const BUSINESS_TIMEZONE = 'Africa/Nairobi';
export const EAT_OFFSET_MS = 3 * 60 * 60 * 1000; // UTC+03:00, Kenya has no DST
const DAY_MS = 86_400_000;

export type PeriodMode = 'daily' | 'weekly' | 'monthly' | 'custom';

export interface DatePeriod {
  mode: PeriodMode;
  /** YYYY-MM-DD in Africa/Nairobi used as navigation anchor */
  anchorDateKey: string;
  /** Inclusive start YYYY-MM-DD in Africa/Nairobi */
  startDateKey: string;
  /** Inclusive end YYYY-MM-DD in Africa/Nairobi */
  endDateKey: string;
  /** Inclusive epoch ms (00:00:00.000 EAT) */
  fromMs: number;
  /** Inclusive epoch ms (23:59:59.999 EAT) */
  toMs: number;
  /** Human-readable period label (e.g. "28 Dec 2026", "28 Dec 2026 – 3 Jan 2027", "December 2026") */
  label: string;
}

const DATE_KEY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function isValidDateKey(raw: string | null | undefined): raw is string {
  if (!raw || typeof raw !== 'string') return false;
  const m = DATE_KEY_REGEX.exec(raw.trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12) return false;
  const maxDay = getDaysInMonth(year, month);
  return day >= 1 && day <= maxDay;
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function getDaysInMonth(year: number, month1To12: number): number {
  switch (month1To12) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

function parseDateKeyParts(dateKey: string): { year: number; month: number; day: number } {
  const m = DATE_KEY_REGEX.exec(dateKey.trim());
  if (!m) {
    throw new Error(`Invalid date key: "${dateKey}". Expected YYYY-MM-DD.`);
  }
  return {
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3]),
  };
}

function formatDateKeyParts(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Converts an epoch ms timestamp to its YYYY-MM-DD calendar date in Africa/Nairobi (UTC+3).
 */
export function getNairobiDateKey(epochMs: number): string {
  const shifted = new Date(epochMs + EAT_OFFSET_MS);
  return formatDateKeyParts(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    shifted.getUTCDate()
  );
}

/**
 * Returns today's YYYY-MM-DD key in Africa/Nairobi.
 */
export function getTodayNairobiDateKey(nowMs: number = Date.now()): string {
  return getNairobiDateKey(nowMs);
}

/**
 * Returns inclusive 00:00:00.000 Africa/Nairobi epoch ms for a YYYY-MM-DD key.
 */
export function getNairobiStartOfDayMs(dateKey: string): number {
  const { year, month, day } = parseDateKeyParts(dateKey);
  return Date.UTC(year, month - 1, day, 0, 0, 0, 0) - EAT_OFFSET_MS;
}

/**
 * Returns inclusive 23:59:59.999 Africa/Nairobi epoch ms for a YYYY-MM-DD key.
 */
export function getNairobiEndOfDayMs(dateKey: string): number {
  const { year, month, day } = parseDateKeyParts(dateKey);
  return Date.UTC(year, month - 1, day, 23, 59, 59, 999) - EAT_OFFSET_MS;
}

/**
 * Adds a signed integer number of calendar days to a YYYY-MM-DD date key.
 */
export function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const { year, month, day } = parseDateKeyParts(dateKey);
  const d = new Date(Date.UTC(year, month - 1, day + Math.trunc(deltaDays)));
  return formatDateKeyParts(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/**
 * Returns the signed day difference (endKey - startKey) as an exact integer.
 */
export function diffDaysBetweenKeys(startKey: string, endKey: string): number {
  const a = parseDateKeyParts(startKey);
  const b = parseDateKeyParts(endKey);
  const utcA = Date.UTC(a.year, a.month - 1, a.day);
  const utcB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((utcB - utcA) / DAY_MS);
}

/**
 * Adds a signed integer number of calendar months to a YYYY-MM-DD date key,
 * clamping the day to the target month's last valid day (handles Feb 28/29 & month-end).
 */
export function addMonthsToDateKey(dateKey: string, deltaMonths: number): string {
  const { year, month, day } = parseDateKeyParts(dateKey);
  const totalMonths = year * 12 + (month - 1) + Math.trunc(deltaMonths);
  const nextYear = Math.floor(totalMonths / 12);
  const nextMonth = ((totalMonths % 12) + 12) % 12 + 1;
  const maxDay = getDaysInMonth(nextYear, nextMonth);
  return formatDateKeyParts(nextYear, nextMonth, Math.min(day, maxDay));
}

/**
 * Returns the Monday (start) and Sunday (end) YYYY-MM-DD keys for the week containing dateKey.
 */
export function getWeekBoundsMondaySunday(dateKey: string): { startKey: string; endKey: string } {
  const { year, month, day } = parseDateKeyParts(dateKey);
  const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const daysSinceMonday = (utcDay + 6) % 7;
  const startKey = addDaysToDateKey(dateKey, -daysSinceMonday);
  const endKey = addDaysToDateKey(startKey, 6);
  return { startKey, endKey };
}

/**
 * Returns the first and last YYYY-MM-DD keys for the calendar month containing dateKey.
 */
export function getMonthBounds(dateKey: string): { startKey: string; endKey: string } {
  const { year, month } = parseDateKeyParts(dateKey);
  const lastDay = getDaysInMonth(year, month);
  return {
    startKey: formatDateKeyParts(year, month, 1),
    endKey: formatDateKeyParts(year, month, lastDay),
  };
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const MONTH_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export function formatShortDateKey(dateKey: string, includeYear = true): string {
  const { year, month, day } = parseDateKeyParts(dateKey);
  return includeYear ? `${day} ${MONTH_SHORT[month - 1]} ${year}` : `${day} ${MONTH_SHORT[month - 1]}`;
}

export function formatPeriodLabel(
  mode: PeriodMode,
  startDateKey: string,
  endDateKey: string
): string {
  const start = parseDateKeyParts(startDateKey);
  const end = parseDateKeyParts(endDateKey);

  if (mode === 'daily') {
    return `${start.day} ${MONTH_SHORT[start.month - 1]} ${start.year}`;
  }
  if (mode === 'monthly') {
    return `${MONTH_LONG[start.month - 1]} ${start.year}`;
  }
  if (startDateKey === endDateKey) {
    return `${start.day} ${MONTH_SHORT[start.month - 1]} ${start.year}`;
  }
  if (start.year === end.year) {
    if (start.month === end.month) {
      return `${start.day} – ${end.day} ${MONTH_SHORT[end.month - 1]} ${end.year}`;
    }
    return `${start.day} ${MONTH_SHORT[start.month - 1]} – ${end.day} ${MONTH_SHORT[end.month - 1]} ${end.year}`;
  }
  return `${start.day} ${MONTH_SHORT[start.month - 1]} ${start.year} – ${end.day} ${MONTH_SHORT[end.month - 1]} ${end.year}`;
}

/**
 * Constructs a canonical DatePeriod in Africa/Nairobi.
 * Automatically swaps custom start/end if entered in reverse order.
 */
export function buildDatePeriod(
  mode: PeriodMode,
  anchorDateKey: string,
  customStartKey?: string,
  customEndKey?: string
): DatePeriod {
  const safeAnchor = isValidDateKey(anchorDateKey) ? anchorDateKey.trim() : getTodayNairobiDateKey();
  let startDateKey = safeAnchor;
  let endDateKey = safeAnchor;

  if (mode === 'weekly') {
    const bounds = getWeekBoundsMondaySunday(safeAnchor);
    startDateKey = bounds.startKey;
    endDateKey = bounds.endKey;
  } else if (mode === 'monthly') {
    const bounds = getMonthBounds(safeAnchor);
    startDateKey = bounds.startKey;
    endDateKey = bounds.endKey;
  } else if (mode === 'custom') {
    const rawStart = isValidDateKey(customStartKey) ? customStartKey.trim() : safeAnchor;
    const rawEnd = isValidDateKey(customEndKey) ? customEndKey.trim() : rawStart;
    if (rawStart <= rawEnd) {
      startDateKey = rawStart;
      endDateKey = rawEnd;
    } else {
      startDateKey = rawEnd;
      endDateKey = rawStart;
    }
  }

  return {
    mode,
    anchorDateKey: mode === 'custom' ? startDateKey : safeAnchor,
    startDateKey,
    endDateKey,
    fromMs: getNairobiStartOfDayMs(startDateKey),
    toMs: getNairobiEndOfDayMs(endDateKey),
    label: formatPeriodLabel(mode, startDateKey, endDateKey),
  };
}

/**
 * Shifts a DatePeriod backward (-1) or forward (+1).
 * For custom ranges, shifts by the exact inclusive span in days.
 */
export function shiftDatePeriod(period: DatePeriod, direction: -1 | 1): DatePeriod {
  if (period.mode === 'daily') {
    const nextAnchor = addDaysToDateKey(period.startDateKey, direction);
    return buildDatePeriod('daily', nextAnchor);
  }
  if (period.mode === 'weekly') {
    const nextAnchor = addDaysToDateKey(period.startDateKey, direction * 7);
    return buildDatePeriod('weekly', nextAnchor);
  }
  if (period.mode === 'monthly') {
    const firstOfMonth = getMonthBounds(period.startDateKey).startKey;
    const nextAnchor = addMonthsToDateKey(firstOfMonth, direction);
    return buildDatePeriod('monthly', nextAnchor);
  }
  // Custom: shift by exact inclusive span
  const spanDays = diffDaysBetweenKeys(period.startDateKey, period.endDateKey) + 1;
  const nextStart = addDaysToDateKey(period.startDateKey, direction * spanDays);
  const nextEnd = addDaysToDateKey(period.endDateKey, direction * spanDays);
  return buildDatePeriod('custom', nextStart, nextStart, nextEnd);
}

/**
 * Returns the immediately preceding comparable period (used for deltas in Reports).
 */
export function getPreviousComparisonPeriod(period: DatePeriod): DatePeriod {
  return shiftDatePeriod(period, -1);
}

/**
 * Quick jump to today (daily), this Mon–Sun week (weekly), or current calendar month (monthly).
 */
export function jumpToCurrentPeriod(mode: PeriodMode, nowMs: number = Date.now()): DatePeriod {
  const today = getTodayNairobiDateKey(nowMs);
  if (mode === 'custom') {
    const bounds = getMonthBounds(today);
    return buildDatePeriod('custom', today, bounds.startKey, bounds.endKey);
  }
  return buildDatePeriod(mode, today);
}

export function isCurrentPeriod(period: DatePeriod, nowMs: number = Date.now()): boolean {
  const today = getTodayNairobiDateKey(nowMs);
  return today >= period.startDateKey && today <= period.endDateKey;
}

export function isTimestampInPeriod(timestampMs: number, period: DatePeriod | null | undefined): boolean {
  if (!period) return true;
  if (!Number.isFinite(timestampMs)) return false;
  return timestampMs >= period.fromMs && timestampMs <= period.toMs;
}

/**
 * Formats an epoch timestamp for display in Africa/Nairobi (date + optional time).
 */
export function formatNairobiDateTime(
  timestampMs: number,
  options?: { includeTime?: boolean; includeYear?: boolean }
): string {
  if (!Number.isFinite(timestampMs)) return '—';
  const includeTime = options?.includeTime ?? true;
  const includeYear = options?.includeYear ?? true;
  const key = getNairobiDateKey(timestampMs);
  const datePart = formatShortDateKey(key, includeYear);
  if (!includeTime) return datePart;
  const shifted = new Date(timestampMs + EAT_OFFSET_MS);
  const hh = pad2(shifted.getUTCHours());
  const mm = pad2(shifted.getUTCMinutes());
  return `${datePart}, ${hh}:${mm}`;
}

/**
 * Parses a YYYY-MM-DD date string from an input field as midday EAT (12:00:00 EAT)
 * or start-of-day EAT (00:00:00 EAT) so it always maps to the exact intended Nairobi calendar day.
 */
export function parseDateInputToNairobiMs(dateStr: string, anchor: 'start' | 'midday' = 'midday'): number {
  if (!isValidDateKey(dateStr)) return Date.now();
  const start = getNairobiStartOfDayMs(dateStr);
  return anchor === 'midday' ? start + 12 * 3_600_000 : start;
}

/**
 * Authoritative transaction-date accessors.
 * Always use actual business transaction date (never last-modified `updatedAt`).
 */
export function getSaleTransactionDate(sale: Pick<Sale, 'saleDate' | 'createdAt'>): number {
  return typeof sale.saleDate === 'number' && Number.isFinite(sale.saleDate)
    ? sale.saleDate
    : sale.createdAt;
}

export function getOrderTransactionDate(order: Pick<Order, 'orderDate' | 'createdAt'>): number {
  return typeof order.orderDate === 'number' && Number.isFinite(order.orderDate)
    ? order.orderDate
    : order.createdAt;
}

export function getExpenseTransactionDate(expense: Pick<Expense, 'expenseDate' | 'createdAt'>): number {
  return typeof expense.expenseDate === 'number' && Number.isFinite(expense.expenseDate)
    ? expense.expenseDate
    : expense.createdAt;
}

export function getPaymentTransactionDate(
  payment: Pick<PaymentRecord, 'recordedAt'>,
  fallbackTimestamp: number
): number {
  return typeof payment.recordedAt === 'number' && Number.isFinite(payment.recordedAt)
    ? payment.recordedAt
    : fallbackTimestamp;
}

export function getPeriodRangeMs(period: DatePeriod): { fromMs: number; toMs: number } {
  return { fromMs: period.fromMs, toMs: period.toMs };
}

/**
 * Generates an ordered list of YYYY-MM-DD keys (inclusive) for charting daily series.
 */
export function enumerateDateKeys(startDateKey: string, endDateKey: string, maxDays = 62): string[] {
  const keys: string[] = [];
  const total = diffDaysBetweenKeys(startDateKey, endDateKey) + 1;
  if (total <= 0) return keys;
  const count = Math.min(total, maxDays);
  for (let i = 0; i < count; i++) {
    keys.push(addDaysToDateKey(startDateKey, i));
  }
  return keys;
}

/**
 * Generates a short bucket label for Nairobi dates in compact charts.
 */
export function formatBucketLabel(dateKey: string, mode: PeriodMode): string {
  const { month, day } = parseDateKeyParts(dateKey);
  if (mode === 'daily') return `${day} ${MONTH_SHORT[month - 1]}`;
  return `${day}/${month}`;
}
