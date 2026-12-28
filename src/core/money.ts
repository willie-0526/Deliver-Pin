/**
 * Exact integer minor-unit financial helpers (KES cents = 1/100 KES).
 * Avoids floating-point rounding drift in sales, discounts, and order totals.
 */

export function toMinorUnits(majorAmount: number | string): number {
  const raw = typeof majorAmount === 'string' ? majorAmount.replace(/,/g, '').trim() : String(majorAmount);
  if (!raw) return 0;
  const match = raw.match(/^(-?)(\d*)(?:\.(\d*))?/);
  if (!match || (!match[2] && !match[3])) return 0;
  const sign = match[1] === '-' ? -1 : 1;
  const whole = match[2] ? parseInt(match[2], 10) : 0;
  const fracStr = (match[3] || '').slice(0, 2).padEnd(2, '0');
  const frac = parseInt(fracStr, 10);
  return sign * (whole * 100 + frac);
}

/**
 * Strictly parses a user-entered monetary string into integer minor units.
 * Returns null when empty, non-numeric, or malformed.
 */
export function parseMoneyToMinor(raw: string): number | null {
  const cleaned = raw.replace(/,/g, '').trim();
  if (!cleaned) return null;
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return null;
  return toMinorUnits(cleaned);
}

export function fromMinorUnits(minorAmount: number): number {
  return Math.round(minorAmount) / 100;
}

export function formatMoney(minorAmount: number, currency = 'KES'): string {
  const safe = Number.isFinite(minorAmount) ? Math.round(minorAmount) : 0;
  const negative = safe < 0;
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const cents = abs % 100;
  const formattedWhole = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const formatted = cents === 0 ? formattedWhole : `${formattedWhole}.${cents.toString().padStart(2, '0')}`;
  return `${negative ? '-' : ''}${currency} ${formatted}`;
}

export function multiplyMinor(unitPriceMinor: number, quantity: number): number {
  if (!Number.isFinite(unitPriceMinor) || !Number.isFinite(quantity) || quantity < 0) return 0;
  // Support fractional quantities up to 3 decimal places safely in integer math
  const scaledQty = Math.round(quantity * 1000);
  return Math.round((Math.round(unitPriceMinor) * scaledQty) / 1000);
}

export function computePaymentStatus(totalMinor: number, amountPaidMinor: number): 'paid' | 'partial' | 'unpaid' {
  const safeTotal = Math.max(0, Math.round(totalMinor));
  const safePaid = Math.max(0, Math.round(amountPaidMinor));
  if (safeTotal > 0 && safePaid >= safeTotal) return 'paid';
  if (safePaid > 0) return 'partial';
  return 'unpaid';
}
