/**
 * Exact Minor-Unit Financial Reporting Engine
 *
 * Single source of truth for Sales, Orders, Financial Records, and Reports.
 * Strictly separates:
 *  - Accounting Profitability (Net Sales, COGS, Gross Profit, Expenses, Net/Operating Profit)
 *  - Cash Flow / Collections (Cash Collected, M-Pesa, Bank, Receivables / Unpaid Credit)
 *  - Customer Advances (Unconverted order deposits — NEVER counted as Sales Revenue)
 *  - Balance Sheet Asset Estimate (Inventory Value at recorded purchase cost)
 *
 * Safeguards:
 *  - Zero floating-point drift (integer minor units / KES cents)
 *  - Prevents double-counting linked orders & sales (computes revenue strictly from Sales)
 *  - Never treats unpaid credit as collected cash
 *  - Never treats missing historical costs as 0 (excludes uncosted lines from confirmed profit)
 *  - Historical COGS adjustments never mutate current product costs, sale revenue, payments, or inventory
 */

import {
  enumerateDateKeys,
  formatBucketLabel,
  getExpenseTransactionDate,
  getNairobiDateKey,
  getOrderTransactionDate,
  getPaymentTransactionDate,
  getPreviousComparisonPeriod,
  getSaleTransactionDate,
  type DatePeriod,
} from './datePeriods';
import type {
  Expense,
  ExpenseScope,
  HistoricalCostAdjustment,
  HistoricalCostStatus,
  InventoryMovement,
  Order,
  PaymentMethod,
  PaymentRecord,
  Product,
  Sale,
  SaleLineItem,
} from './types';
import { generateId } from './validation';

export interface DateRangeFilter {
  fromMs?: number | null;
  toMs?: number | null;
}

export interface MissingCostLineDetail {
  id: string;
  name: string;
  lineTotalMinor: number;
  netRevenueAfterSaleDiscountMinor: number;
}

export interface MissingCostSaleDetail {
  saleId: string;
  saleNumber: string;
  affectedRevenueMinor: number;
  lineItems: MissingCostLineDetail[];
}

export interface SaleLineProfitBreakdown {
  lineItemId: string;
  productId: string | null;
  sku?: string;
  name: string;
  unit: string;
  quantity: number;
  unitPriceMinor: number;
  lineGrossMinor: number;
  lineDiscountMinor: number;
  allocatedSaleDiscountMinor: number;
  netRevenueMinor: number;
  originalUnitCostMinor: number | null;
  effectiveUnitCostMinor: number | null;
  totalCostMinor: number | null;
  grossProfitMinor: number | null;
  costStatus: HistoricalCostStatus;
  costAdjustedAt?: number | null;
  costAdjustedByName?: string | null;
  costAdjustmentReason?: string | null;
}

export interface SaleProfitBreakdown {
  saleId: string;
  saleNumber: string;
  lineBreakdowns: SaleLineProfitBreakdown[];
  grossSalesMinor: number;
  discountsMinor: number;
  netSalesMinor: number;
  confirmedRevenueMinor: number;
  confirmedCogsMinor: number;
  confirmedGrossProfitMinor: number;
  missingCostItemCount: number;
  missingCostRevenueMinor: number;
  adjustedItemCount: number;
  hasMissingCost: boolean;
  isComplete: boolean;
}

export interface HistoricalCostAdjustmentInput {
  lineItemId: string;
  newUnitCostMinor: number;
  reason: string;
}

export interface HistoricalCostAdjustmentActor {
  uid: string;
  name: string;
  nowMs?: number;
}

export interface FinancialReportSummary {
  // Top-line sales (Accounting basis — strictly from Sale records)
  grossSalesMinor: number; // Sum of pre-discount line subtotals
  discountsMinor: number; // Sale-level + line-level discounts
  netSalesMinor: number; // Gross sales - Discounts (equals sum of sale.totalMinor)

  // Cost & Profitability
  cogsKnownMinor: number; // COGS computed ONLY from items with recorded/adjusted historical unit cost
  costedRevenueMinor: number; // Net revenue (after proportional sale-level discount) for costed items
  grossProfitOnKnownCostMinor: number; // costedRevenueMinor - cogsKnownMinor (confirmed gross profit)
  grossProfitHeadlineMinor: number; // Net sales - known COGS (unverified when hasMissingCostData is true)
  expensesMinor: number; // Total recorded BUSINESS operating expenses in period (excludes personal & inventory purchases)
  personalExpensesMinor: number; // Personal expenses tracked separately — NEVER deducted from business profit
  operatingProfitHeadlineMinor: number; // grossProfitHeadlineMinor - expensesMinor
  operatingProfitOnKnownCostMinor: number; // grossProfitOnKnownCostMinor - expensesMinor (confirmed GP - business expenses)
  isProfitabilityComplete: boolean; // True only when zero cost snapshots are missing

  // Cash Flow on Sales (strictly separate from profit!)
  cashCollectedTotalMinor: number; // Reconciled net collected on sales (always === cash+mpesa+bank+other)
  collectedCashMinor: number;
  collectedMpesaMinor: number;
  collectedBankMinor: number;
  collectedOtherMinor: number;
  refundsMinor: number; // Total refunded amounts deducted from sales collections
  overpaymentMinor: number; // Excess payments beyond sale.totalMinor (never inflated into sales cash)
  receivablesMinor: number; // Unpaid credit & partial balances owed on sales

  // Customer Advances / Unconverted Orders (NOT counted as Sales Revenue!)
  orderAdvancesCollectedMinor: number;
  orderAdvancesCashMinor: number;
  orderAdvancesMpesaMinor: number;
  orderAdvancesBankMinor: number;
  orderAdvancesOtherMinor: number;
  unconvertedOrderCount: number;
  unconvertedOrderValueMinor: number; // Informational pipeline total (not yet converted to sale)
  unconvertedOrderBalanceMinor: number; // Remaining balance on unconverted active orders
  totalCashInflowIncludingAdvancesMinor: number; // cashCollectedTotalMinor + orderAdvancesCollectedMinor

  // Unified Cash Flow Summary (Sales collections + advances vs business/personal/inventory/refund outflows)
  cashInTotalMinor: number;
  cashOutTotalMinor: number;
  netCashFlowMinor: number;

  // Inventory valuation & period stock purchases (purchases are NEVER double-counted as operating expenses)
  inventoryValueMinor: number;
  inventoryProductsMissingCostCount: number;
  trackedProductCount: number;
  inventoryPurchasesMinor: number;
  inventoryPurchaseCount: number;
  inventoryPurchasesMissingCostCount: number;

  // Data quality & transparency
  saleCount: number;
  expenseCount: number; // Business expense count
  personalExpenseCount: number;
  missingCostSaleCount: number;
  missingCostLineCount: number;
  missingCostRevenueMinor: number;
  missingCostSales: MissingCostSaleDetail[];
  hasMissingCostData: boolean;
  linkedOrderCount: number; // Orders already linked to a sale (not double-counted)
  unlinkedOrderValueMinor: number; // Alias kept for compatibility with unconvertedOrderValueMinor

  // Category breakdowns
  expensesByCategory: { category: string; amountMinor: number }[];
  personalExpensesByCategory: { category: string; amountMinor: number }[];
}

function isValidUnitCost(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0;
}

/**
 * Resolves an expense's scope safely; legacy records without expenseScope default to 'business'.
 */
export function getExpenseScope(expense: Pick<Expense, 'expenseScope'>): ExpenseScope {
  return expense.expenseScope === 'personal' ? 'personal' : 'business';
}

/**
 * Returns the effective historical unit cost for a sale line item:
 *  - Prefers accounting-adjusted historical unit cost when present
 *  - Otherwise falls back to the original snapshot at time of sale
 *  - Returns null when missing (NEVER silently substitutes 0)
 */
export function getLineItemEffectiveUnitCost(item: SaleLineItem): number | null {
  if (isValidUnitCost(item.adjustedUnitCostMinor)) {
    return Math.round(item.adjustedUnitCostMinor);
  }
  if (isValidUnitCost(item.unitCostMinorSnapshot)) {
    return Math.round(item.unitCostMinorSnapshot);
  }
  return null;
}

/**
 * Returns the originally captured unit cost snapshot prior to any manual historical adjustment.
 */
export function getLineItemOriginalUnitCost(item: SaleLineItem): number | null {
  if (item.originalUnitCostMinorSnapshot !== undefined) {
    return isValidUnitCost(item.originalUnitCostMinorSnapshot)
      ? Math.round(item.originalUnitCostMinorSnapshot)
      : null;
  }
  return isValidUnitCost(item.unitCostMinorSnapshot)
    ? Math.round(item.unitCostMinorSnapshot)
    : null;
}

/**
 * Returns the historical cost status for a single sale line item.
 */
export function getLineItemCostStatus(item: SaleLineItem): HistoricalCostStatus {
  if (isValidUnitCost(item.adjustedUnitCostMinor)) {
    return 'adjusted';
  }
  if (isValidUnitCost(item.unitCostMinorSnapshot)) {
    return 'recorded';
  }
  return 'missing';
}

/**
 * Deterministic proportional integer minor-unit discount allocation.
 * Uses largest-remainder method with stable index tie-break so that:
 *   sum(allocatedDiscounts) === effectiveSaleDiscountMinor EXACTLY.
 */
export function allocateSaleDiscountMinor(
  lineNetBeforeSaleDiscountMinor: number[],
  saleDiscountMinor: number
): number[] {
  const n = lineNetBeforeSaleDiscountMinor.length;
  if (n === 0) return [];
  const safeAmounts = lineNetBeforeSaleDiscountMinor.map((v) =>
    Number.isFinite(v) && v > 0 ? Math.round(v) : 0
  );
  const totalBase = safeAmounts.reduce((sum, v) => sum + v, 0);
  const targetDiscount = Math.min(
    totalBase,
    Number.isFinite(saleDiscountMinor) && saleDiscountMinor > 0 ? Math.round(saleDiscountMinor) : 0
  );
  if (targetDiscount === 0 || totalBase === 0) {
    return safeAmounts.map(() => 0);
  }

  const rawShares = safeAmounts.map((amt, index) => {
    const exact = (amt * targetDiscount) / totalBase;
    const floorVal = Math.floor(exact);
    return {
      index,
      maxCap: amt,
      floorVal,
      remainder: exact - floorVal,
    };
  });

  const allocatedSum = rawShares.reduce((sum, r) => sum + r.floorVal, 0);
  let remaining = targetDiscount - allocatedSum;

  const sortedByRemainder = [...rawShares].sort((a, b) => {
    if (Math.abs(b.remainder - a.remainder) > 1e-12) return b.remainder - a.remainder;
    return a.index - b.index;
  });

  const result = rawShares.map((r) => r.floorVal);
  for (const item of sortedByRemainder) {
    if (remaining <= 0) break;
    if (result[item.index] < item.maxCap) {
      result[item.index] += 1;
      remaining -= 1;
    }
  }
  return result;
}

/**
 * Computes exact per-line and per-sale COGS and Gross Profit breakdown
 * using proportional sale-level discount allocation.
 * Missing-cost items are NEVER treated as 0 and are excluded from confirmed profit totals.
 */
export function computeSaleProfitBreakdown(sale: Sale): SaleProfitBreakdown {
  let saleLineGross = 0;
  let saleLineDiscounts = 0;
  const lineGrossList: number[] = [];
  const lineDiscList: number[] = [];
  const lineNetBeforeSaleDiscount: number[] = [];

  for (const item of sale.items) {
    const lineGross = Math.round(item.quantity * item.unitPriceMinor);
    const lineDisc = Math.max(0, Math.round(item.discountMinor || 0));
    const lineNet = Number.isFinite(item.lineTotalMinor)
      ? Math.max(0, Math.round(item.lineTotalMinor))
      : Math.max(0, lineGross - lineDisc);
    lineGrossList.push(lineGross);
    lineDiscList.push(lineDisc);
    lineNetBeforeSaleDiscount.push(lineNet);
    saleLineGross += lineGross;
    saleLineDiscounts += lineDisc;
  }

  const allocatedSaleDiscounts = allocateSaleDiscountMinor(
    lineNetBeforeSaleDiscount,
    Math.max(0, Math.round(sale.discountMinor || 0))
  );

  let confirmedRevenueMinor = 0;
  let confirmedCogsMinor = 0;
  let missingCostItemCount = 0;
  let missingCostRevenueMinor = 0;
  let adjustedItemCount = 0;

  const lineBreakdowns: SaleLineProfitBreakdown[] = sale.items.map((item, idx) => {
    const lineNetBefore = lineNetBeforeSaleDiscount[idx];
    const allocatedDisc = allocatedSaleDiscounts[idx];
    const netRevenueMinor = Math.max(0, lineNetBefore - allocatedDisc);
    const originalUnitCostMinor = getLineItemOriginalUnitCost(item);
    const effectiveUnitCostMinor = getLineItemEffectiveUnitCost(item);
    const costStatus = getLineItemCostStatus(item);

    if (costStatus === 'adjusted') adjustedItemCount += 1;

    if (effectiveUnitCostMinor !== null) {
      const totalCostMinor = Math.round(item.quantity * effectiveUnitCostMinor);
      const grossProfitMinor = netRevenueMinor - totalCostMinor;
      confirmedRevenueMinor += netRevenueMinor;
      confirmedCogsMinor += totalCostMinor;
      return {
        lineItemId: item.id,
        productId: item.productId,
        sku: item.sku,
        name: item.name,
        unit: item.unit,
        quantity: item.quantity,
        unitPriceMinor: item.unitPriceMinor,
        lineGrossMinor: lineGrossList[idx],
        lineDiscountMinor: lineDiscList[idx],
        allocatedSaleDiscountMinor: allocatedDisc,
        netRevenueMinor,
        originalUnitCostMinor,
        effectiveUnitCostMinor,
        totalCostMinor,
        grossProfitMinor,
        costStatus,
        costAdjustedAt: item.costAdjustedAt ?? null,
        costAdjustedByName: item.costAdjustedByName ?? null,
        costAdjustmentReason: item.costAdjustmentReason ?? null,
      };
    }

    missingCostItemCount += 1;
    missingCostRevenueMinor += netRevenueMinor;
    return {
      lineItemId: item.id,
      productId: item.productId,
      sku: item.sku,
      name: item.name,
      unit: item.unit,
      quantity: item.quantity,
      unitPriceMinor: item.unitPriceMinor,
      lineGrossMinor: lineGrossList[idx],
      lineDiscountMinor: lineDiscList[idx],
      allocatedSaleDiscountMinor: allocatedDisc,
      netRevenueMinor,
      originalUnitCostMinor,
      effectiveUnitCostMinor: null,
      totalCostMinor: null,
      grossProfitMinor: null,
      costStatus: 'missing',
      costAdjustedAt: item.costAdjustedAt ?? null,
      costAdjustedByName: item.costAdjustedByName ?? null,
      costAdjustmentReason: item.costAdjustmentReason ?? null,
    };
  });

  const hasMissingCost = missingCostItemCount > 0;
  const totalDiscounts = saleLineDiscounts + Math.max(0, Math.round(sale.discountMinor || 0));

  return {
    saleId: sale.id,
    saleNumber: sale.saleNumber,
    lineBreakdowns,
    grossSalesMinor: saleLineGross > 0 ? saleLineGross : Math.max(0, Math.round(sale.subtotalMinor)),
    discountsMinor: totalDiscounts,
    netSalesMinor: Math.max(0, Math.round(sale.totalMinor)),
    confirmedRevenueMinor,
    confirmedCogsMinor,
    confirmedGrossProfitMinor: confirmedRevenueMinor - confirmedCogsMinor,
    missingCostItemCount,
    missingCostRevenueMinor,
    adjustedItemCount,
    hasMissingCost,
    isComplete: !hasMissingCost,
  };
}

/**
 * Pure, immutable historical COGS adjustment updater.
 *
 * Safeguards:
 *  - Accounting correction ONLY: never alters current product purchase cost, inventory movements,
 *    sale revenue, payment records, discounts, or customer balances.
 *  - Preserves originalUnitCostMinorSnapshot on the very first adjustment.
 *  - Updates only the targeted line item without affecting any other line item.
 *  - Appends an immutable audit trail entry (who, when, previous, new, reason).
 *  - Recomputes missingCostFlag / hasMissingCost / missingCostItemCount.
 *  - Bumps sale.version and sale.updatedAt for conflict-safe offline sync.
 */
export function applyHistoricalCostAdjustment(
  sale: Sale,
  input: HistoricalCostAdjustmentInput,
  actor: HistoricalCostAdjustmentActor
): { updatedSale: Sale; auditEntry: HistoricalCostAdjustment } {
  const now = actor.nowMs ?? Date.now();
  const reason = (input.reason || '').trim();
  if (!reason) {
    throw new Error('A short reason is required for historical cost adjustments.');
  }
  if (!Number.isFinite(input.newUnitCostMinor) || input.newUnitCostMinor < 0) {
    throw new Error('Historical unit cost must be zero or a positive amount.');
  }
  const newCostMinor = Math.round(input.newUnitCostMinor);
  const idx = sale.items.findIndex((item) => item.id === input.lineItemId);
  if (idx === -1) {
    throw new Error('Line item not found on this sale.');
  }

  const target = sale.items[idx];
  const previousEffectiveCost = getLineItemEffectiveUnitCost(target);
  const originalSnapshot = getLineItemOriginalUnitCost(target);

  const updatedItem: SaleLineItem = {
    ...target,
    originalUnitCostMinorSnapshot:
      target.originalUnitCostMinorSnapshot !== undefined
        ? target.originalUnitCostMinorSnapshot
        : originalSnapshot,
    adjustedUnitCostMinor: newCostMinor,
    costAdjustedAt: now,
    costAdjustedBy: actor.uid,
    costAdjustedByName: actor.name,
    costAdjustmentReason: reason,
  };

  const nextItems = sale.items.map((item, i) => (i === idx ? updatedItem : item));
  const missingCostItemCount = nextItems.filter((item) => getLineItemEffectiveUnitCost(item) === null).length;
  const hasMissingCost = missingCostItemCount > 0;

  const auditEntry: HistoricalCostAdjustment = {
    id: generateId('cadj'),
    saleId: sale.id,
    lineItemId: target.id,
    productId: target.productId,
    productName: target.name,
    quantity: target.quantity,
    previousUnitCostMinor: previousEffectiveCost,
    newUnitCostMinor: newCostMinor,
    reason,
    adjustedByUid: actor.uid,
    adjustedByName: actor.name,
    adjustedAt: now,
  };

  const updatedSale: Sale = {
    ...sale,
    items: nextItems,
    missingCostFlag: hasMissingCost,
    hasMissingCost,
    missingCostItemCount,
    costAdjustmentHistory: [...(sale.costAdjustmentHistory || []), auditEntry],
    updatedAt: now,
    version: (sale.version || 0) + 1,
  };

  return { updatedSale, auditEntry };
}

/**
 * Merges splitPayments and paymentHistory, deduplicating strictly by payment ID
 * so post-checkout payments on split sales are never dropped and retries never double-count.
 */
export function mergeDeduplicatedPayments(
  splitPayments?: PaymentRecord[] | null,
  paymentHistory?: PaymentRecord[] | null
): PaymentRecord[] {
  const seen = new Set<string>();
  const merged: PaymentRecord[] = [];
  for (const list of [splitPayments || [], paymentHistory || []]) {
    for (const p of list) {
      if (!p || !p.id || seen.has(p.id)) continue;
      seen.add(p.id);
      merged.push(p);
    }
  }
  return merged.sort((a, b) => (a.recordedAt || 0) - (b.recordedAt || 0));
}

export interface ReconciledPaymentsResult {
  collectedTotalMinor: number;
  byMethod: {
    cash: number;
    mpesa: number;
    bank_transfer: number;
    other: number;
  };
  refundsMinor: number;
  overpaymentMinor: number;
  receivableMinor: number;
}

/**
 * Reconciles a record's payment entries against its net total so that:
 *   byMethod.cash + byMethod.mpesa + byMethod.bank_transfer + byMethod.other === collectedTotalMinor
 * Excludes credit entries and non-positive amounts. Applies refunds to reverse collected amounts.
 */
export function reconcilePaymentsAgainstTotal(input: {
  totalMinor: number;
  splitPayments?: PaymentRecord[] | null;
  paymentHistory?: PaymentRecord[] | null;
  fallbackMethod?: Sale['paymentMethod'];
  fallbackAmountPaidMinor?: number;
  fallbackPaymentStatus?: Sale['paymentStatus'];
}): ReconciledPaymentsResult {
  const safeTotal = Number.isFinite(input.totalMinor) && input.totalMinor > 0 ? Math.round(input.totalMinor) : 0;
  const byMethod = { cash: 0, mpesa: 0, bank_transfer: 0, other: 0 };
  const payments = mergeDeduplicatedPayments(input.splitPayments, input.paymentHistory);

  if (payments.length === 0) {
    const legacyPaid =
      input.fallbackMethod === 'credit' && input.fallbackPaymentStatus === 'unpaid'
        ? 0
        : Math.min(
            safeTotal,
            Number.isFinite(input.fallbackAmountPaidMinor) && (input.fallbackAmountPaidMinor || 0) > 0
              ? Math.round(input.fallbackAmountPaidMinor!)
              : 0
          );
    if (legacyPaid > 0) {
      if (input.fallbackMethod === 'cash') byMethod.cash += legacyPaid;
      else if (input.fallbackMethod === 'mpesa') byMethod.mpesa += legacyPaid;
      else if (input.fallbackMethod === 'bank_transfer') byMethod.bank_transfer += legacyPaid;
      else byMethod.other += legacyPaid;
    }
    return {
      collectedTotalMinor: legacyPaid,
      byMethod,
      refundsMinor: 0,
      overpaymentMinor: 0,
      receivableMinor: Math.max(0, safeTotal - legacyPaid),
    };
  }

  let refundsMinor = 0;
  const methodBucket = (m: PaymentRecord['method']): keyof typeof byMethod => {
    if (m === 'cash') return 'cash';
    if (m === 'mpesa') return 'mpesa';
    if (m === 'bank_transfer') return 'bank_transfer';
    return 'other';
  };

  let runningNetCollected = 0;
  let overpaymentMinor = 0;

  for (const p of payments) {
    if (p.method === 'credit') continue;
    if (!Number.isFinite(p.amountMinor) || p.amountMinor <= 0) continue;
    const amt = Math.round(p.amountMinor);
    const bucket = methodBucket(p.method);

    if (p.type === 'refund') {
      const refundable = Math.min(amt, runningNetCollected);
      let toReverse = refundable;
      if (byMethod[bucket] >= toReverse) {
        byMethod[bucket] -= toReverse;
        toReverse = 0;
      } else {
        toReverse -= byMethod[bucket];
        byMethod[bucket] = 0;
        for (const key of ['cash', 'mpesa', 'bank_transfer', 'other'] as const) {
          if (toReverse <= 0) break;
          const take = Math.min(byMethod[key], toReverse);
          byMethod[key] -= take;
          toReverse -= take;
        }
      }
      refundsMinor += amt;
      runningNetCollected = Math.max(0, runningNetCollected - refundable);
      continue;
    }

    const room = Math.max(0, safeTotal - runningNetCollected);
    const applied = Math.min(amt, room);
    const excess = amt - applied;
    byMethod[bucket] += applied;
    runningNetCollected += applied;
    overpaymentMinor += excess;
  }

  const collectedTotalMinor =
    byMethod.cash + byMethod.mpesa + byMethod.bank_transfer + byMethod.other;

  return {
    collectedTotalMinor,
    byMethod,
    refundsMinor,
    overpaymentMinor,
    receivableMinor: Math.max(0, safeTotal - collectedTotalMinor),
  };
}

export function computeFinancialReport(input: {
  sales: Sale[];
  expenses: Expense[];
  products: Product[];
  orders?: Order[];
  inventoryMovements?: InventoryMovement[];
  range?: DateRangeFilter;
}): FinancialReportSummary {
  const fromMs = input.range?.fromMs ?? null;
  const toMs = input.range?.toMs ?? null;
  const inRange = (ts: number) => {
    if (fromMs !== null && ts < fromMs) return false;
    if (toMs !== null && ts > toMs) return false;
    return true;
  };

  // Deduplicate by sale.id defensively and filter strictly by actual transaction date
  const seenSaleIds = new Set<string>();
  const allActiveSaleIds = new Set<string>();
  for (const s of input.sales) {
    if (!s.deletedAt) allActiveSaleIds.add(s.id);
  }
  const activeSales = input.sales.filter((s) => {
    if (s.deletedAt) return false;
    if (!inRange(getSaleTransactionDate(s))) return false;
    if (seenSaleIds.has(s.id)) return false;
    seenSaleIds.add(s.id);
    return true;
  });

  // Deduplicate expenses by expense.id defensively
  const seenExpenseIds = new Set<string>();
  const activeExpenses = input.expenses.filter((e) => {
    if (e.deletedAt) return false;
    if (!inRange(getExpenseTransactionDate(e))) return false;
    if (seenExpenseIds.has(e.id)) return false;
    seenExpenseIds.add(e.id);
    return true;
  });

  let grossSalesMinor = 0;
  let discountsMinor = 0;
  let netSalesMinor = 0;

  let cogsKnownMinor = 0;
  let costedRevenueMinor = 0;
  let missingCostSaleCount = 0;
  let missingCostLineCount = 0;
  let missingCostRevenueMinor = 0;
  const missingCostSales: MissingCostSaleDetail[] = [];

  let cashCollectedTotalMinor = 0;
  let collectedCashMinor = 0;
  let collectedMpesaMinor = 0;
  let collectedBankMinor = 0;
  let collectedOtherMinor = 0;
  let refundsMinor = 0;
  let overpaymentMinor = 0;
  let receivablesMinor = 0;

  for (const sale of activeSales) {
    const breakdown = computeSaleProfitBreakdown(sale);
    grossSalesMinor += breakdown.grossSalesMinor;
    discountsMinor += breakdown.discountsMinor;
    netSalesMinor += breakdown.netSalesMinor;
    cogsKnownMinor += breakdown.confirmedCogsMinor;
    costedRevenueMinor += breakdown.confirmedRevenueMinor;

    if (breakdown.hasMissingCost) {
      missingCostSaleCount++;
      missingCostLineCount += breakdown.missingCostItemCount;
      missingCostRevenueMinor += breakdown.missingCostRevenueMinor;
      missingCostSales.push({
        saleId: sale.id,
        saleNumber: sale.saleNumber,
        affectedRevenueMinor: breakdown.missingCostRevenueMinor,
        lineItems: breakdown.lineBreakdowns
          .filter((lb) => lb.costStatus === 'missing')
          .map((lb) => ({
            id: lb.lineItemId,
            name: lb.name,
            lineTotalMinor: lb.lineGrossMinor - lb.lineDiscountMinor,
            netRevenueAfterSaleDiscountMinor: lb.netRevenueMinor,
          })),
      });
    }

    const rec = reconcilePaymentsAgainstTotal({
      totalMinor: sale.totalMinor,
      splitPayments: sale.splitPayments,
      paymentHistory: sale.paymentHistory,
      fallbackMethod: sale.paymentMethod,
      fallbackAmountPaidMinor: sale.amountPaidMinor,
      fallbackPaymentStatus: sale.paymentStatus,
    });
    cashCollectedTotalMinor += rec.collectedTotalMinor;
    collectedCashMinor += rec.byMethod.cash;
    collectedMpesaMinor += rec.byMethod.mpesa;
    collectedBankMinor += rec.byMethod.bank_transfer;
    collectedOtherMinor += rec.byMethod.other;
    refundsMinor += rec.refundsMinor;
    overpaymentMinor += rec.overpaymentMinor;
    receivablesMinor += rec.receivableMinor;
  }

  // Expenses breakdown — strictly separate Business operating expenses vs Personal expenses.
  // Personal expenses NEVER reduce business profit.
  let expensesMinor = 0;
  let expenseCount = 0;
  let personalExpensesMinor = 0;
  let personalExpenseCount = 0;
  const businessCategoryTotals = new Map<string, number>();
  const personalCategoryTotals = new Map<string, number>();
  for (const exp of activeExpenses) {
    const amt = Math.max(0, Math.round(exp.amountMinor));
    if (getExpenseScope(exp) === 'personal') {
      personalExpensesMinor += amt;
      personalExpenseCount += 1;
      personalCategoryTotals.set(exp.category, (personalCategoryTotals.get(exp.category) || 0) + amt);
    } else {
      expensesMinor += amt;
      expenseCount += 1;
      businessCategoryTotals.set(exp.category, (businessCategoryTotals.get(exp.category) || 0) + amt);
    }
  }
  const expensesByCategory = [...businessCategoryTotals.entries()]
    .map(([category, amountMinor]) => ({ category, amountMinor }))
    .sort((a, b) => b.amountMinor - a.amountMinor);
  const personalExpensesByCategory = [...personalCategoryTotals.entries()]
    .map(([category, amountMinor]) => ({ category, amountMinor }))
    .sort((a, b) => b.amountMinor - a.amountMinor);

  // Inventory valuation (current stock * recorded purchase cost)
  let inventoryValueMinor = 0;
  let inventoryProductsMissingCostCount = 0;
  let trackedProductCount = 0;
  for (const prod of input.products) {
    if (prod.deletedAt || !prod.active || !prod.trackInventory) continue;
    trackedProductCount++;
    const qty = Math.max(0, prod.stockQuantity ?? 0);
    if (typeof prod.costPriceMinor === 'number' && Number.isFinite(prod.costPriceMinor) && prod.costPriceMinor >= 0) {
      inventoryValueMinor += Math.round(qty * prod.costPriceMinor);
    } else if (qty > 0) {
      inventoryProductsMissingCostCount++;
    }
  }

  // Inventory purchases in period (tracked for Cash Flow & Inventory report — NEVER deducted as operating expenses)
  let inventoryPurchasesMinor = 0;
  let inventoryPurchaseCount = 0;
  let inventoryPurchasesMissingCostCount = 0;
  const seenMovementIds = new Set<string>();
  for (const mv of input.inventoryMovements || []) {
    if (mv.type !== 'purchase' || seenMovementIds.has(mv.id)) continue;
    if (!inRange(mv.timestamp)) continue;
    seenMovementIds.add(mv.id);
    inventoryPurchaseCount += 1;
    if (isValidUnitCost(mv.unitCostMinorSnapshot)) {
      inventoryPurchasesMinor += Math.round(Math.abs(mv.quantityDelta) * mv.unitCostMinorSnapshot);
    } else {
      inventoryPurchasesMissingCostCount += 1;
    }
  }

  // Orders & Customer Advances — strictly separated from Sales Revenue!
  let linkedOrderCount = 0;
  let unconvertedOrderCount = 0;
  let unconvertedOrderValueMinor = 0;
  let unconvertedOrderBalanceMinor = 0;
  let orderAdvancesCollectedMinor = 0;
  let orderAdvancesCashMinor = 0;
  let orderAdvancesMpesaMinor = 0;
  let orderAdvancesBankMinor = 0;
  let orderAdvancesOtherMinor = 0;

  const seenOrderIds = new Set<string>();
  for (const ord of input.orders || []) {
    if (ord.deletedAt || ord.status === 'cancelled') continue;
    if (seenOrderIds.has(ord.id)) continue;
    seenOrderIds.add(ord.id);

    const ordDate = getOrderTransactionDate(ord);
    const isLinkedToSale = Boolean(ord.saleId && allActiveSaleIds.has(ord.saleId));
    if (isLinkedToSale) {
      if (inRange(ordDate)) linkedOrderCount++;
      continue;
    }

    if (inRange(ordDate)) {
      unconvertedOrderCount++;
      unconvertedOrderValueMinor += Math.max(0, Math.round(ord.totalMinor));
      const ordRec = reconcilePaymentsAgainstTotal({
        totalMinor: ord.totalMinor,
        paymentHistory: ord.paymentHistory,
        fallbackAmountPaidMinor: ord.amountPaidMinor,
        fallbackPaymentStatus: ord.paymentStatus,
      });
      orderAdvancesCollectedMinor += ordRec.collectedTotalMinor;
      orderAdvancesCashMinor += ordRec.byMethod.cash;
      orderAdvancesMpesaMinor += ordRec.byMethod.mpesa;
      orderAdvancesBankMinor += ordRec.byMethod.bank_transfer;
      orderAdvancesOtherMinor += ordRec.byMethod.other;
      unconvertedOrderBalanceMinor += ordRec.receivableMinor;
    }
  }

  const grossProfitOnKnownCostMinor = costedRevenueMinor - cogsKnownMinor;
  const grossProfitHeadlineMinor = netSalesMinor - cogsKnownMinor;
  const operatingProfitHeadlineMinor = grossProfitHeadlineMinor - expensesMinor;
  const operatingProfitOnKnownCostMinor = grossProfitOnKnownCostMinor - expensesMinor;
  const hasMissingCostData = missingCostSaleCount > 0 || missingCostLineCount > 0;
  const cashInTotalMinor = cashCollectedTotalMinor + orderAdvancesCollectedMinor;
  const cashOutTotalMinor = expensesMinor + personalExpensesMinor + inventoryPurchasesMinor + refundsMinor;
  const netCashFlowMinor = cashInTotalMinor - cashOutTotalMinor;

  return {
    grossSalesMinor,
    discountsMinor,
    netSalesMinor,
    cogsKnownMinor,
    costedRevenueMinor,
    grossProfitOnKnownCostMinor,
    grossProfitHeadlineMinor,
    expensesMinor,
    personalExpensesMinor,
    operatingProfitHeadlineMinor,
    operatingProfitOnKnownCostMinor,
    isProfitabilityComplete: !hasMissingCostData,
    cashCollectedTotalMinor,
    collectedCashMinor,
    collectedMpesaMinor,
    collectedBankMinor,
    collectedOtherMinor,
    refundsMinor,
    overpaymentMinor,
    receivablesMinor,
    orderAdvancesCollectedMinor,
    orderAdvancesCashMinor,
    orderAdvancesMpesaMinor,
    orderAdvancesBankMinor,
    orderAdvancesOtherMinor,
    unconvertedOrderCount,
    unconvertedOrderValueMinor,
    unconvertedOrderBalanceMinor,
    totalCashInflowIncludingAdvancesMinor: cashInTotalMinor,
    cashInTotalMinor,
    cashOutTotalMinor,
    netCashFlowMinor,
    inventoryValueMinor,
    inventoryProductsMissingCostCount,
    trackedProductCount,
    inventoryPurchasesMinor,
    inventoryPurchaseCount,
    inventoryPurchasesMissingCostCount,
    saleCount: activeSales.length,
    expenseCount,
    personalExpenseCount,
    missingCostSaleCount,
    missingCostLineCount,
    missingCostRevenueMinor,
    missingCostSales,
    hasMissingCostData,
    linkedOrderCount,
    unlinkedOrderValueMinor: unconvertedOrderValueMinor,
    expensesByCategory,
    personalExpensesByCategory,
  };
}

// ============================================================================
// Unified Financial Records Ledger (Single Source of Truth — Zero Double Count)
// ============================================================================

export type LedgerEntryType =
  | 'income'
  | 'expense'
  | 'personal_expense'
  | 'inventory_purchase'
  | 'customer_payment'
  | 'supplier_payment'
  | 'customer_advance'
  | 'refund';

export interface FinancialLedgerEntry {
  id: string;
  type: LedgerEntryType;
  /** Direction relative to cash/revenue: 'in' | 'out' | 'neutral' */
  direction: 'in' | 'out' | 'neutral';
  timestamp: number;
  title: string;
  subtitle: string;
  category: string;
  reference: string;
  partyName: string;
  paymentMethod?: PaymentMethod;
  amountMinor: number;
  /** True when the entry is a cash inflow that belongs to an unconverted order (NOT sales revenue) */
  isAdvance?: boolean;
  /** True when an expense also has a recorded supplier/payee */
  isSupplierPayment?: boolean;
  /** Distinguishes Business vs Personal expense records */
  expenseScope?: ExpenseScope;
  sourceRecordId: string;
  sourceKind: 'sale' | 'order' | 'expense' | 'inventory_movement';
}

export function buildFinancialLedgerEntries(input: {
  sales: Sale[];
  orders: Order[];
  expenses: Expense[];
  inventoryMovements?: InventoryMovement[];
  range?: DateRangeFilter;
}): FinancialLedgerEntry[] {
  const fromMs = input.range?.fromMs ?? null;
  const toMs = input.range?.toMs ?? null;
  const inRange = (ts: number) => {
    if (fromMs !== null && ts < fromMs) return false;
    if (toMs !== null && ts > toMs) return false;
    return true;
  };

  const entries: FinancialLedgerEntry[] = [];
  const allActiveSaleIds = new Set<string>();
  const seenSaleIds = new Set<string>();
  const seenPaymentIds = new Set<string>();

  for (const s of input.sales) {
    if (!s.deletedAt) allActiveSaleIds.add(s.id);
  }

  // 1. Sales Income (accounting revenue) & Sale Payments / Refunds
  for (const sale of input.sales) {
    if (sale.deletedAt || seenSaleIds.has(sale.id)) continue;
    seenSaleIds.add(sale.id);
    const saleTs = getSaleTransactionDate(sale);

    if (inRange(saleTs)) {
      entries.push({
        id: `led_inc_${sale.id}`,
        type: 'income',
        direction: 'in',
        timestamp: saleTs,
        title: `Sale ${sale.saleNumber}`,
        subtitle: `${sale.items.length} item(s) · ${sale.paymentStatus}`,
        category: sale.source === 'order_conversion' ? 'Converted Order Sale' : sale.source === 'pos' ? 'POS Sale' : 'Direct Sale',
        reference: sale.saleNumber,
        partyName: sale.customerName || 'Walk-in customer',
        paymentMethod: sale.paymentMethod,
        amountMinor: Math.max(0, Math.round(sale.totalMinor)),
        sourceRecordId: sale.id,
        sourceKind: 'sale',
      });
    }

    const payments = mergeDeduplicatedPayments(sale.splitPayments, sale.paymentHistory);
    if (payments.length === 0) {
      const legacyPaid =
        sale.paymentMethod === 'credit' && sale.paymentStatus === 'unpaid'
          ? 0
          : Math.min(Math.max(0, Math.round(sale.totalMinor)), Math.max(0, Math.round(sale.amountPaidMinor || 0)));
      if (legacyPaid > 0 && inRange(saleTs)) {
        entries.push({
          id: `led_pay_legacy_${sale.id}`,
          type: 'customer_payment',
          direction: 'in',
          timestamp: saleTs,
          title: `Payment · ${sale.saleNumber}`,
          subtitle: 'Recorded with sale',
          category: 'Customer Payment',
          reference: sale.mpesaReference || sale.saleNumber,
          partyName: sale.customerName || 'Walk-in customer',
          paymentMethod: sale.paymentMethod,
          amountMinor: legacyPaid,
          sourceRecordId: sale.id,
          sourceKind: 'sale',
        });
      }
      continue;
    }

    for (const p of payments) {
      if (p.method === 'credit' || !Number.isFinite(p.amountMinor) || p.amountMinor <= 0) continue;
      if (seenPaymentIds.has(p.id)) continue;
      seenPaymentIds.add(p.id);
      const payTs = getPaymentTransactionDate(p, saleTs);
      if (!inRange(payTs)) continue;

      if (p.type === 'refund') {
        entries.push({
          id: `led_ref_${p.id}`,
          type: 'refund',
          direction: 'out',
          timestamp: payTs,
          title: `Refund · ${sale.saleNumber}`,
          subtitle: p.notes || 'Customer refund',
          category: 'Refund',
          reference: p.reference || sale.saleNumber,
          partyName: sale.customerName || 'Walk-in customer',
          paymentMethod: p.method,
          amountMinor: Math.round(p.amountMinor),
          sourceRecordId: sale.id,
          sourceKind: 'sale',
        });
      } else {
        entries.push({
          id: `led_pay_${p.id}`,
          type: 'customer_payment',
          direction: 'in',
          timestamp: payTs,
          title: `Payment · ${sale.saleNumber}`,
          subtitle: p.orderId ? 'Transferred from order' : p.notes || 'Sale payment',
          category: 'Customer Payment',
          reference: p.reference || sale.saleNumber,
          partyName: sale.customerName || 'Walk-in customer',
          paymentMethod: p.method,
          amountMinor: Math.round(p.amountMinor),
          sourceRecordId: sale.id,
          sourceKind: 'sale',
        });
      }
    }
  }

  // 2. Unconverted Orders -> Customer Advances & Order Refunds (NEVER double-counted after conversion!)
  const seenOrderIds = new Set<string>();
  for (const order of input.orders) {
    if (order.deletedAt || seenOrderIds.has(order.id)) continue;
    seenOrderIds.add(order.id);
    if (order.saleId && allActiveSaleIds.has(order.saleId)) {
      // Payments were carried onto the converted Sale; skip to avoid double-counting.
      continue;
    }

    const orderTs = getOrderTransactionDate(order);
    const payments = mergeDeduplicatedPayments(undefined, order.paymentHistory);
    if (payments.length === 0) {
      const legacyPaid = Math.min(
        Math.max(0, Math.round(order.totalMinor)),
        Math.max(0, Math.round(order.amountPaidMinor || 0))
      );
      if (legacyPaid > 0 && order.status !== 'cancelled' && inRange(orderTs)) {
        entries.push({
          id: `led_adv_legacy_${order.id}`,
          type: 'customer_advance',
          direction: 'in',
          timestamp: orderTs,
          title: `Advance · ${order.orderNumber}`,
          subtitle: 'Deposit on open order (not revenue yet)',
          category: 'Customer Advance',
          reference: order.orderNumber,
          partyName: order.customerName,
          amountMinor: legacyPaid,
          isAdvance: true,
          sourceRecordId: order.id,
          sourceKind: 'order',
        });
      }
      continue;
    }

    for (const p of payments) {
      if (p.method === 'credit' || !Number.isFinite(p.amountMinor) || p.amountMinor <= 0) continue;
      if (seenPaymentIds.has(p.id)) continue;
      seenPaymentIds.add(p.id);
      const payTs = getPaymentTransactionDate(p, orderTs);
      if (!inRange(payTs)) continue;

      if (p.type === 'refund') {
        entries.push({
          id: `led_ref_${p.id}`,
          type: 'refund',
          direction: 'out',
          timestamp: payTs,
          title: `Refund · ${order.orderNumber}`,
          subtitle: p.notes || 'Order refund',
          category: 'Refund',
          reference: p.reference || order.orderNumber,
          partyName: order.customerName,
          paymentMethod: p.method,
          amountMinor: Math.round(p.amountMinor),
          sourceRecordId: order.id,
          sourceKind: 'order',
        });
      } else if (order.status !== 'cancelled') {
        entries.push({
          id: `led_adv_${p.id}`,
          type: 'customer_advance',
          direction: 'in',
          timestamp: payTs,
          title: `Advance · ${order.orderNumber}`,
          subtitle: p.notes || 'Deposit on open order (not revenue yet)',
          category: 'Customer Advance',
          reference: p.reference || order.orderNumber,
          partyName: order.customerName,
          paymentMethod: p.method,
          amountMinor: Math.round(p.amountMinor),
          isAdvance: true,
          sourceRecordId: order.id,
          sourceKind: 'order',
        });
      }
    }
  }

  // 3. Business Operating Expenses, Personal Expenses & Supplier Payments
  const seenExpenseIds = new Set<string>();
  for (const exp of input.expenses) {
    if (exp.deletedAt || seenExpenseIds.has(exp.id)) continue;
    seenExpenseIds.add(exp.id);
    const expTs = getExpenseTransactionDate(exp);
    if (!inRange(expTs)) continue;

    const scope = getExpenseScope(exp);
    const hasSupplier = Boolean(exp.supplier && exp.supplier.trim().length > 0);
    entries.push({
      id: `led_exp_${exp.id}`,
      type: scope === 'personal' ? 'personal_expense' : 'expense',
      direction: 'out',
      timestamp: expTs,
      title: exp.name,
      subtitle:
        exp.description ||
        (scope === 'personal' ? `${exp.category} (personal expense)` : `${exp.category} expense`),
      category: scope === 'personal' ? `Personal · ${exp.category}` : exp.category,
      reference: exp.referenceNumber || exp.id.slice(-6).toUpperCase(),
      partyName: hasSupplier ? exp.supplier.trim() : '—',
      paymentMethod: exp.paymentMethod,
      amountMinor: Math.max(0, Math.round(exp.amountMinor)),
      isSupplierPayment: hasSupplier,
      expenseScope: scope,
      sourceRecordId: exp.id,
      sourceKind: 'expense',
    });
  }

  // 4. Inventory Stock Purchases (Cash Flow outflow only — NEVER deducted as operating expense)
  const seenMoveIds = new Set<string>();
  for (const mv of input.inventoryMovements || []) {
    if (mv.type !== 'purchase' || seenMoveIds.has(mv.id)) continue;
    seenMoveIds.add(mv.id);
    if (!inRange(mv.timestamp)) continue;
    const qty = Math.abs(mv.quantityDelta);
    const hasCost = isValidUnitCost(mv.unitCostMinorSnapshot);
    const totalMinor = hasCost ? Math.round(qty * mv.unitCostMinorSnapshot!) : 0;
    entries.push({
      id: `led_inv_${mv.id}`,
      type: 'inventory_purchase',
      direction: 'out',
      timestamp: mv.timestamp,
      title: `Stock Purchase · ${mv.productName}`,
      subtitle: hasCost
        ? `${qty} unit(s) @ ${(mv.unitCostMinorSnapshot! / 100).toFixed(2)} (asset purchase, not expense)`
        : `${qty} unit(s) · unit cost not recorded`,
      category: 'Inventory Purchase',
      reference: mv.referenceId || mv.id.slice(-6).toUpperCase(),
      partyName: mv.supplier?.trim() || '—',
      amountMinor: totalMinor,
      isSupplierPayment: Boolean(mv.supplier && mv.supplier.trim().length > 0),
      sourceRecordId: mv.id,
      sourceKind: 'inventory_movement',
    });
  }

  return entries.sort((a, b) => b.timestamp - a.timestamp);
}

// ============================================================================
// Unified 5-Report Analytics Engine (Shares exact calculations above)
// ============================================================================

export interface ReportTrendPoint {
  dateKey: string;
  label: string;
  revenueMinor: number;
  expensesMinor: number;
  grossProfitMinor: number;
  saleCount: number;
}

export interface ProductSalesBreakdownRow {
  key: string;
  name: string;
  sku?: string;
  quantitySold: number;
  revenueMinor: number;
  cogsMinor: number | null;
  grossProfitMinor: number | null;
  hasMissingCost: boolean;
}

export interface CategorySalesBreakdownRow {
  category: string;
  quantitySold: number;
  revenueMinor: number;
  grossProfitMinor: number | null;
  hasMissingCost: boolean;
}

export interface StaffSalesBreakdownRow {
  uid: string;
  name: string;
  saleCount: number;
  revenueMinor: number;
  collectedMinor: number;
}

export interface OrdersReportSummary {
  receivedCount: number;
  receivedValueMinor: number;
  fulfilledCount: number;
  fulfilledValueMinor: number;
  cancelledCount: number;
  cancelledValueMinor: number;
  openCount: number;
  openValueMinor: number;
  advancesCollectedMinor: number;
  outstandingOrderBalanceMinor: number;
  orders: Order[];
}

export interface BusinessReportsBundle {
  period: DatePeriod;
  previousPeriod: DatePeriod;
  current: FinancialReportSummary;
  previous: FinancialReportSummary;
  deltas: {
    revenueDeltaMinor: number;
    expensesDeltaMinor: number;
    grossProfitDeltaMinor: number;
    netProfitDeltaMinor: number;
    collectedDeltaMinor: number;
    saleCountDelta: number;
  };
  trend: ReportTrendPoint[];
  byProduct: ProductSalesBreakdownRow[];
  byCategory: CategorySalesBreakdownRow[];
  byStaff: StaffSalesBreakdownRow[];
  ordersReport: OrdersReportSummary;
  periodExpenses: Expense[]; // Business operating expenses in period
  periodBusinessExpenses: Expense[];
  periodPersonalExpenses: Expense[];
  periodInventoryPurchases: InventoryMovement[];
  periodSales: Sale[];
  periodOrders: Order[];
}

export function computeBusinessReports(input: {
  sales: Sale[];
  orders: Order[];
  expenses: Expense[];
  products: Product[];
  inventoryMovements?: InventoryMovement[];
  period: DatePeriod;
  staffDirectory?: Record<string, string>;
}): BusinessReportsBundle {
  const { period, sales, orders, expenses, products, inventoryMovements = [], staffDirectory = {} } = input;
  const previousPeriod = getPreviousComparisonPeriod(period);

  const current = computeFinancialReport({
    sales,
    orders,
    expenses,
    products,
    inventoryMovements,
    range: { fromMs: period.fromMs, toMs: period.toMs },
  });
  const previous = computeFinancialReport({
    sales,
    orders,
    expenses,
    products,
    inventoryMovements,
    range: { fromMs: previousPeriod.fromMs, toMs: previousPeriod.toMs },
  });

  const inRange = (ts: number) => ts >= period.fromMs && ts <= period.toMs;

  const seenSaleIds = new Set<string>();
  const periodSales = sales
    .filter((s) => {
      if (s.deletedAt || seenSaleIds.has(s.id)) return false;
      if (!inRange(getSaleTransactionDate(s))) return false;
      seenSaleIds.add(s.id);
      return true;
    })
    .sort((a, b) => getSaleTransactionDate(b) - getSaleTransactionDate(a));

  const seenExpenseIds = new Set<string>();
  const allPeriodExpenses = expenses
    .filter((e) => {
      if (e.deletedAt || seenExpenseIds.has(e.id)) return false;
      if (!inRange(getExpenseTransactionDate(e))) return false;
      seenExpenseIds.add(e.id);
      return true;
    })
    .sort((a, b) => getExpenseTransactionDate(b) - getExpenseTransactionDate(a));

  const periodBusinessExpenses = allPeriodExpenses.filter((e) => getExpenseScope(e) === 'business');
  const periodPersonalExpenses = allPeriodExpenses.filter((e) => getExpenseScope(e) === 'personal');
  const periodExpenses = periodBusinessExpenses;

  const seenPurchaseIds = new Set<string>();
  const periodInventoryPurchases = inventoryMovements
    .filter((mv) => {
      if (mv.type !== 'purchase' || seenPurchaseIds.has(mv.id)) return false;
      if (!inRange(mv.timestamp)) return false;
      seenPurchaseIds.add(mv.id);
      return true;
    })
    .sort((a, b) => b.timestamp - a.timestamp);

  const seenOrderIds = new Set<string>();
  const periodOrders = orders
    .filter((o) => {
      if (o.deletedAt || seenOrderIds.has(o.id)) return false;
      if (!inRange(getOrderTransactionDate(o))) return false;
      seenOrderIds.add(o.id);
      return true;
    })
    .sort((a, b) => getOrderTransactionDate(b) - getOrderTransactionDate(a));

  // Product lookup for category reporting
  const productById = new Map<string, Product>();
  const productByName = new Map<string, Product>();
  for (const p of products) {
    if (p.deletedAt) continue;
    productById.set(p.id, p);
    productByName.set(p.name.trim().toLowerCase(), p);
  }

  // Sales breakdown by Product, Category, Staff, and Daily Trend
  const prodMap = new Map<
    string,
    {
      key: string;
      name: string;
      sku?: string;
      quantitySold: number;
      revenueMinor: number;
      cogsKnownMinor: number;
      confirmedRevMinor: number;
      hasMissingCost: boolean;
    }
  >();
  const catMap = new Map<
    string,
    {
      category: string;
      quantitySold: number;
      revenueMinor: number;
      cogsKnownMinor: number;
      confirmedRevMinor: number;
      hasMissingCost: boolean;
    }
  >();
  const staffMap = new Map<string, StaffSalesBreakdownRow>();
  const trendMap = new Map<string, ReportTrendPoint>();

  for (const key of enumerateDateKeys(period.startDateKey, period.endDateKey, 62)) {
    trendMap.set(key, {
      dateKey: key,
      label: formatBucketLabel(key, period.mode),
      revenueMinor: 0,
      expensesMinor: 0,
      grossProfitMinor: 0,
      saleCount: 0,
    });
  }

  for (const sale of periodSales) {
    const breakdown = computeSaleProfitBreakdown(sale);
    const saleKey = getNairobiDateKey(getSaleTransactionDate(sale));
    const bucket = trendMap.get(saleKey);
    if (bucket) {
      bucket.revenueMinor += breakdown.netSalesMinor;
      bucket.grossProfitMinor += breakdown.confirmedGrossProfitMinor;
      bucket.saleCount += 1;
    }

    const rec = reconcilePaymentsAgainstTotal({
      totalMinor: sale.totalMinor,
      splitPayments: sale.splitPayments,
      paymentHistory: sale.paymentHistory,
      fallbackMethod: sale.paymentMethod,
      fallbackAmountPaidMinor: sale.amountPaidMinor,
      fallbackPaymentStatus: sale.paymentStatus,
    });

    const staffUid = sale.createdBy || 'local';
    const staffName = sale.createdByName || staffDirectory[staffUid] || (staffUid === 'local' ? 'Local User' : staffUid);
    const existingStaff = staffMap.get(staffUid) || {
      uid: staffUid,
      name: staffName,
      saleCount: 0,
      revenueMinor: 0,
      collectedMinor: 0,
    };
    existingStaff.saleCount += 1;
    existingStaff.revenueMinor += breakdown.netSalesMinor;
    existingStaff.collectedMinor += rec.collectedTotalMinor;
    staffMap.set(staffUid, existingStaff);

    for (const lb of breakdown.lineBreakdowns) {
      const prodKey = lb.productId || `name:${lb.name.trim().toLowerCase()}`;
      const existingProd = prodMap.get(prodKey) || {
        key: prodKey,
        name: lb.name,
        sku: lb.sku,
        quantitySold: 0,
        revenueMinor: 0,
        cogsKnownMinor: 0,
        confirmedRevMinor: 0,
        hasMissingCost: false,
      };
      existingProd.quantitySold += lb.quantity;
      existingProd.revenueMinor += lb.netRevenueMinor;
      if (lb.totalCostMinor !== null) {
        existingProd.cogsKnownMinor += lb.totalCostMinor;
        existingProd.confirmedRevMinor += lb.netRevenueMinor;
      } else {
        existingProd.hasMissingCost = true;
      }
      prodMap.set(prodKey, existingProd);

      const matchedProduct =
        (lb.productId ? productById.get(lb.productId) : undefined) ||
        productByName.get(lb.name.trim().toLowerCase());
      const category = matchedProduct?.category?.trim() || 'Uncategorized';
      const existingCat = catMap.get(category) || {
        category,
        quantitySold: 0,
        revenueMinor: 0,
        cogsKnownMinor: 0,
        confirmedRevMinor: 0,
        hasMissingCost: false,
      };
      existingCat.quantitySold += lb.quantity;
      existingCat.revenueMinor += lb.netRevenueMinor;
      if (lb.totalCostMinor !== null) {
        existingCat.cogsKnownMinor += lb.totalCostMinor;
        existingCat.confirmedRevMinor += lb.netRevenueMinor;
      } else {
        existingCat.hasMissingCost = true;
      }
      catMap.set(category, existingCat);
    }
  }

  for (const exp of periodExpenses) {
    const expKey = getNairobiDateKey(getExpenseTransactionDate(exp));
    const bucket = trendMap.get(expKey);
    if (bucket) {
      bucket.expensesMinor += Math.max(0, Math.round(exp.amountMinor));
    }
  }

  const byProduct: ProductSalesBreakdownRow[] = [...prodMap.values()]
    .map((p) => ({
      key: p.key,
      name: p.name,
      sku: p.sku,
      quantitySold: p.quantitySold,
      revenueMinor: p.revenueMinor,
      cogsMinor: p.hasMissingCost ? null : p.cogsKnownMinor,
      grossProfitMinor: p.hasMissingCost ? null : p.confirmedRevMinor - p.cogsKnownMinor,
      hasMissingCost: p.hasMissingCost,
    }))
    .sort((a, b) => b.revenueMinor - a.revenueMinor);

  const byCategory: CategorySalesBreakdownRow[] = [...catMap.values()]
    .map((c) => ({
      category: c.category,
      quantitySold: c.quantitySold,
      revenueMinor: c.revenueMinor,
      grossProfitMinor: c.hasMissingCost ? null : c.confirmedRevMinor - c.cogsKnownMinor,
      hasMissingCost: c.hasMissingCost,
    }))
    .sort((a, b) => b.revenueMinor - a.revenueMinor);

  const byStaff = [...staffMap.values()].sort((a, b) => b.revenueMinor - a.revenueMinor);

  // Orders Report (distinguishes received, fulfilled, cancelled, open, advances, and balances)
  const allActiveSaleIds = new Set(sales.filter((s) => !s.deletedAt).map((s) => s.id));
  let receivedValueMinor = 0;
  let fulfilledCount = 0;
  let fulfilledValueMinor = 0;
  let cancelledCount = 0;
  let cancelledValueMinor = 0;
  let openCount = 0;
  let openValueMinor = 0;
  let advancesCollectedMinor = 0;
  let outstandingOrderBalanceMinor = 0;

  for (const ord of periodOrders) {
    const val = Math.max(0, Math.round(ord.totalMinor));
    receivedValueMinor += val;
    if (ord.status === 'cancelled') {
      cancelledCount += 1;
      cancelledValueMinor += val;
      continue;
    }
    const isConverted = Boolean(ord.saleId && allActiveSaleIds.has(ord.saleId));
    if (ord.status === 'fulfilled' || isConverted) {
      fulfilledCount += 1;
      fulfilledValueMinor += val;
      continue;
    }
    openCount += 1;
    openValueMinor += val;
    const rec = reconcilePaymentsAgainstTotal({
      totalMinor: ord.totalMinor,
      paymentHistory: ord.paymentHistory,
      fallbackAmountPaidMinor: ord.amountPaidMinor,
      fallbackPaymentStatus: ord.paymentStatus,
    });
    advancesCollectedMinor += rec.collectedTotalMinor;
    outstandingOrderBalanceMinor += rec.receivableMinor;
  }

  return {
    period,
    previousPeriod,
    current,
    previous,
    deltas: {
      revenueDeltaMinor: current.netSalesMinor - previous.netSalesMinor,
      expensesDeltaMinor: current.expensesMinor - previous.expensesMinor,
      grossProfitDeltaMinor: current.grossProfitOnKnownCostMinor - previous.grossProfitOnKnownCostMinor,
      netProfitDeltaMinor: current.operatingProfitOnKnownCostMinor - previous.operatingProfitOnKnownCostMinor,
      collectedDeltaMinor: current.cashCollectedTotalMinor - previous.cashCollectedTotalMinor,
      saleCountDelta: current.saleCount - previous.saleCount,
    },
    trend: [...trendMap.values()],
    byProduct,
    byCategory,
    byStaff,
    ordersReport: {
      receivedCount: periodOrders.length,
      receivedValueMinor,
      fulfilledCount,
      fulfilledValueMinor,
      cancelledCount,
      cancelledValueMinor,
      openCount,
      openValueMinor,
      advancesCollectedMinor,
      outstandingOrderBalanceMinor,
      orders: periodOrders,
    },
    periodExpenses,
    periodBusinessExpenses,
    periodPersonalExpenses,
    periodInventoryPurchases,
    periodSales,
    periodOrders,
  };
}
