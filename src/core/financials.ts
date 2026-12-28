/**
 * Exact Minor-Unit Financial Reporting Engine
 *
 * Strictly separates:
 *  - Accounting Profitability (Net Sales, COGS, Gross Profit, Expenses, Operating Profit)
 *  - Cash Flow / Collections (Cash Collected, M-Pesa, Bank, Receivables / Unpaid Credit)
 *  - Balance Sheet Asset Estimate (Inventory Value at recorded purchase cost)
 *
 * Safeguards:
 *  - Zero floating-point drift (integer minor units / KES cents)
 *  - Prevents double-counting linked orders & sales (computes revenue strictly from Sales)
 *  - Never treats unpaid credit as collected cash
 *  - Flags items/sales with missing historical purchase costs instead of inventing profit
 */

import type { Expense, Order, PaymentRecord, Product, Sale } from './types';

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

export interface FinancialReportSummary {
  // Top-line sales (Accounting basis — strictly from Sale records)
  grossSalesMinor: number; // Sum of pre-discount line subtotals
  discountsMinor: number; // Sale-level + line-level discounts
  netSalesMinor: number; // Gross sales - Discounts (equals sum of sale.totalMinor)

  // Cost & Profitability
  cogsKnownMinor: number; // COGS computed ONLY from items with recorded unitCostMinorSnapshot
  costedRevenueMinor: number; // Net revenue (after proportional sale-level discount) for costed items
  grossProfitOnKnownCostMinor: number; // costedRevenueMinor - cogsKnownMinor
  grossProfitHeadlineMinor: number; // Net sales - known COGS (unverified when hasMissingCostData is true)
  expensesMinor: number; // Total recorded expenses in period
  operatingProfitHeadlineMinor: number; // grossProfitHeadlineMinor - expensesMinor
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

  // Inventory valuation (current stock at recorded purchase cost)
  inventoryValueMinor: number;
  inventoryProductsMissingCostCount: number;
  trackedProductCount: number;

  // Data quality & transparency
  saleCount: number;
  expenseCount: number;
  missingCostSaleCount: number;
  missingCostLineCount: number;
  missingCostRevenueMinor: number;
  missingCostSales: MissingCostSaleDetail[];
  hasMissingCostData: boolean;
  linkedOrderCount: number; // Orders already linked to a sale (not double-counted)
  unlinkedOrderValueMinor: number; // Alias kept for compatibility with unconvertedOrderValueMinor

  // Category breakdowns
  expensesByCategory: { category: string; amountMinor: number }[];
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

  let allocatedSum = rawShares.reduce((sum, r) => sum + r.floorVal, 0);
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
        : Math.min(safeTotal, Number.isFinite(input.fallbackAmountPaidMinor) && (input.fallbackAmountPaidMinor || 0) > 0 ? Math.round(input.fallbackAmountPaidMinor!) : 0);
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
  let grossCollectedRaw = 0;
  const methodGross = { cash: 0, mpesa: 0, bank_transfer: 0, other: 0 };
  const methodBucket = (m: PaymentRecord['method']): keyof typeof byMethod => {
    if (m === 'cash') return 'cash';
    if (m === 'mpesa') return 'mpesa';
    if (m === 'bank_transfer') return 'bank_transfer';
    return 'other';
  };

  // Track chronological valid payments & refunds
  let runningNetCollected = 0;
  let overpaymentMinor = 0;

  for (const p of payments) {
    if (p.method === 'credit') continue;
    if (!Number.isFinite(p.amountMinor) || p.amountMinor <= 0) continue;
    const amt = Math.round(p.amountMinor);
    const bucket = methodBucket(p.method);

    if (p.type === 'refund') {
      const refundable = Math.min(amt, runningNetCollected);
      // Deduct from same bucket first, then spill across buckets deterministically to stay reconciled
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

    // Standard payment
    grossCollectedRaw += amt;
    methodGross[bucket] += amt;
    const room = Math.max(0, safeTotal - runningNetCollected);
    const applied = Math.min(amt, room);
    const excess = amt - applied;
    byMethod[bucket] += applied;
    runningNetCollected += applied;
    overpaymentMinor += excess;
  }

  void grossCollectedRaw;
  void methodGross;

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
  range?: DateRangeFilter;
}): FinancialReportSummary {
  const fromMs = input.range?.fromMs ?? null;
  const toMs = input.range?.toMs ?? null;
  const inRange = (ts: number) => {
    if (fromMs !== null && ts < fromMs) return false;
    if (toMs !== null && ts > toMs) return false;
    return true;
  };

  // Deduplicate by sale.id defensively
  const seenSaleIds = new Set<string>();
  const allActiveSaleIds = new Set<string>();
  for (const s of input.sales) {
    if (!s.deletedAt) allActiveSaleIds.add(s.id);
  }
  const activeSales = input.sales.filter((s) => {
    if (s.deletedAt) return false;
    if (!inRange(s.createdAt)) return false;
    if (seenSaleIds.has(s.id)) return false;
    seenSaleIds.add(s.id);
    return true;
  });

  // Deduplicate expenses by expense.id defensively
  const seenExpenseIds = new Set<string>();
  const activeExpenses = input.expenses.filter((e) => {
    if (e.deletedAt) return false;
    if (!inRange(e.expenseDate)) return false;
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
    let saleLineGross = 0;
    let saleLineDiscounts = 0;
    const lineNetBeforeSaleDiscount: number[] = [];

    for (const item of sale.items) {
      const lineGross = Math.round(item.quantity * item.unitPriceMinor);
      const lineDisc = Math.max(0, Math.round(item.discountMinor || 0));
      const lineNet = Number.isFinite(item.lineTotalMinor)
        ? Math.max(0, Math.round(item.lineTotalMinor))
        : Math.max(0, lineGross - lineDisc);
      saleLineGross += lineGross;
      saleLineDiscounts += lineDisc;
      lineNetBeforeSaleDiscount.push(lineNet);
    }

    // Allocate sale-level discount proportionally across lines using exact integer minor units
    const allocatedSaleDiscounts = allocateSaleDiscountMinor(
      lineNetBeforeSaleDiscount,
      Math.max(0, Math.round(sale.discountMinor || 0))
    );

    let saleMissingCost = false;
    let saleMissingRevenue = 0;
    const missingLines: MissingCostLineDetail[] = [];

    sale.items.forEach((item, idx) => {
      const lineNetBefore = lineNetBeforeSaleDiscount[idx];
      const lineNetAfterSaleDisc = Math.max(0, lineNetBefore - allocatedSaleDiscounts[idx]);
      const costSnapshot = item.unitCostMinorSnapshot;
      if (typeof costSnapshot === 'number' && Number.isFinite(costSnapshot) && costSnapshot >= 0) {
        cogsKnownMinor += Math.round(item.quantity * costSnapshot);
        costedRevenueMinor += lineNetAfterSaleDisc;
      } else {
        saleMissingCost = true;
        missingCostLineCount++;
        saleMissingRevenue += lineNetAfterSaleDisc;
        missingLines.push({
          id: item.id,
          name: item.name,
          lineTotalMinor: lineNetBefore,
          netRevenueAfterSaleDiscountMinor: lineNetAfterSaleDisc,
        });
      }
    });

    const totalDiscountForSale = saleLineDiscounts + Math.max(0, Math.round(sale.discountMinor || 0));
    grossSalesMinor += saleLineGross > 0 ? saleLineGross : Math.max(0, Math.round(sale.subtotalMinor));
    discountsMinor += totalDiscountForSale;
    netSalesMinor += Math.max(0, Math.round(sale.totalMinor));

    if (saleMissingCost || sale.missingCostFlag) {
      missingCostSaleCount++;
      missingCostRevenueMinor += saleMissingRevenue;
      missingCostSales.push({
        saleId: sale.id,
        saleNumber: sale.saleNumber,
        affectedRevenueMinor: saleMissingRevenue,
        lineItems: missingLines,
      });
    }

    // Reconcile sale payments cleanly (always caps at sale.totalMinor across method buckets)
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

  // Expenses breakdown
  let expensesMinor = 0;
  const categoryTotals = new Map<string, number>();
  for (const exp of activeExpenses) {
    const amt = Math.max(0, Math.round(exp.amountMinor));
    expensesMinor += amt;
    categoryTotals.set(exp.category, (categoryTotals.get(exp.category) || 0) + amt);
  }
  const expensesByCategory = [...categoryTotals.entries()]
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

    const isLinkedToSale = Boolean(ord.saleId && allActiveSaleIds.has(ord.saleId));
    if (isLinkedToSale) {
      if (inRange(ord.createdAt)) linkedOrderCount++;
      continue;
    }

    if (inRange(ord.createdAt)) {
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
  const hasMissingCostData = missingCostSaleCount > 0 || missingCostLineCount > 0;

  return {
    grossSalesMinor,
    discountsMinor,
    netSalesMinor,
    cogsKnownMinor,
    costedRevenueMinor,
    grossProfitOnKnownCostMinor,
    grossProfitHeadlineMinor,
    expensesMinor,
    operatingProfitHeadlineMinor,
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
    totalCashInflowIncludingAdvancesMinor: cashCollectedTotalMinor + orderAdvancesCollectedMinor,
    inventoryValueMinor,
    inventoryProductsMissingCostCount,
    trackedProductCount,
    saleCount: activeSales.length,
    expenseCount: activeExpenses.length,
    missingCostSaleCount,
    missingCostLineCount,
    missingCostRevenueMinor,
    missingCostSales,
    hasMissingCostData,
    linkedOrderCount,
    unlinkedOrderValueMinor: unconvertedOrderValueMinor,
    expensesByCategory,
  };
}
