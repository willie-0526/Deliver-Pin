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

import type { Expense, Order, Product, Sale } from './types';

export interface DateRangeFilter {
  fromMs?: number | null;
  toMs?: number | null;
}

export interface FinancialReportSummary {
  // Top-line sales (Accounting basis)
  grossSalesMinor: number; // Sum of pre-discount line subtotals
  discountsMinor: number; // Sale-level + line-level discounts
  netSalesMinor: number; // Gross sales - Discounts (equals sum of sale.totalMinor)

  // Cost & Profitability
  cogsKnownMinor: number; // COGS computed ONLY from items with recorded unitCostMinorSnapshot
  grossProfitOnKnownCostMinor: number; // Net sales on costed items - known COGS
  grossProfitHeadlineMinor: number; // Net sales - known COGS (accompanied by missingCostCount warning!)
  expensesMinor: number; // Total recorded expenses in period
  operatingProfitHeadlineMinor: number; // grossProfitHeadlineMinor - expensesMinor

  // Cash Flow (strictly separate from profit!)
  cashCollectedTotalMinor: number;
  collectedCashMinor: number;
  collectedMpesaMinor: number;
  collectedBankMinor: number;
  collectedOtherMinor: number;
  receivablesMinor: number; // Unpaid credit & partial balances owed by customers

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
  hasMissingCostData: boolean;
  linkedOrderCount: number; // Orders already linked to a sale (not double-counted)
  unlinkedOrderValueMinor: number; // Informational only (not yet invoiced/sold)

  // Category breakdowns
  expensesByCategory: { category: string; amountMinor: number }[];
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

  let cashCollectedTotalMinor = 0;
  let collectedCashMinor = 0;
  let collectedMpesaMinor = 0;
  let collectedBankMinor = 0;
  let collectedOtherMinor = 0;
  let receivablesMinor = 0;

  for (const sale of activeSales) {
    let saleLineGross = 0;
    let saleLineDiscounts = 0;
    let saleMissingCost = false;
    let saleMissingRevenue = 0;

    for (const item of sale.items) {
      const lineGross = Math.round(item.quantity * item.unitPriceMinor);
      const lineDisc = Math.max(0, item.discountMinor || 0);
      saleLineGross += lineGross;
      saleLineDiscounts += lineDisc;

      // Determine cost snapshot — ONLY trust explicit historical snapshot on the sale line.
      // Never fabricate cost from zero or guess from selling price!
      const costSnapshot = item.unitCostMinorSnapshot;
      if (typeof costSnapshot === 'number' && Number.isFinite(costSnapshot) && costSnapshot >= 0) {
        cogsKnownMinor += Math.round(item.quantity * costSnapshot);
        costedRevenueMinor += Math.max(0, item.lineTotalMinor);
      } else {
        saleMissingCost = true;
        missingCostLineCount++;
        saleMissingRevenue += Math.max(0, item.lineTotalMinor);
      }
    }

    const totalDiscountForSale = saleLineDiscounts + Math.max(0, sale.discountMinor || 0);
    grossSalesMinor += saleLineGross > 0 ? saleLineGross : sale.subtotalMinor;
    discountsMinor += totalDiscountForSale;
    netSalesMinor += Math.max(0, sale.totalMinor);

    if (saleMissingCost || sale.missingCostFlag) {
      missingCostSaleCount++;
      missingCostRevenueMinor += saleMissingRevenue;
    }

    // Cash collected strictly from actual recorded payments (never unpaid credit!)
    const payments =
      sale.splitPayments && sale.splitPayments.length > 0
        ? sale.splitPayments
        : sale.paymentHistory && sale.paymentHistory.length > 0
          ? sale.paymentHistory
          : [];

    if (payments.length > 0) {
      // Deduplicate payment IDs to avoid double counting retries
      const seenPay = new Set<string>();
      let salePaidFromRecords = 0;
      for (const p of payments) {
        if (seenPay.has(p.id)) continue;
        seenPay.add(p.id);
        if (p.method === 'credit' || p.amountMinor <= 0) continue;
        salePaidFromRecords += p.amountMinor;
        if (p.method === 'cash') collectedCashMinor += p.amountMinor;
        else if (p.method === 'mpesa') collectedMpesaMinor += p.amountMinor;
        else if (p.method === 'bank_transfer') collectedBankMinor += p.amountMinor;
        else collectedOtherMinor += p.amountMinor;
      }
      // Cap collected cash for this sale at net sale total (never count tendered change due as revenue)
      const effectiveCollected = Math.min(Math.max(0, sale.totalMinor), salePaidFromRecords);
      cashCollectedTotalMinor += effectiveCollected;
      receivablesMinor += Math.max(0, sale.totalMinor - effectiveCollected);
    } else {
      // Fallback for legacy sales without paymentHistory array
      const paid =
        sale.paymentMethod === 'credit' && sale.paymentStatus === 'unpaid'
          ? 0
          : Math.min(Math.max(0, sale.totalMinor), Math.max(0, sale.amountPaidMinor || 0));
      cashCollectedTotalMinor += paid;
      if (paid > 0) {
        if (sale.paymentMethod === 'cash') collectedCashMinor += paid;
        else if (sale.paymentMethod === 'mpesa') collectedMpesaMinor += paid;
        else if (sale.paymentMethod === 'bank_transfer') collectedBankMinor += paid;
        else collectedOtherMinor += paid;
      }
      receivablesMinor += Math.max(0, sale.totalMinor - paid);
    }
  }

  // Expenses breakdown
  let expensesMinor = 0;
  const categoryTotals = new Map<string, number>();
  for (const exp of activeExpenses) {
    const amt = Math.max(0, exp.amountMinor);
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

  // Order awareness: strictly informational, NEVER double-counted with Sales
  let linkedOrderCount = 0;
  let unlinkedOrderValueMinor = 0;
  for (const ord of input.orders || []) {
    if (ord.deletedAt || ord.status === 'cancelled') continue;
    if (!inRange(ord.createdAt)) continue;
    if (ord.saleId && seenSaleIds.has(ord.saleId)) {
      linkedOrderCount++;
    } else {
      unlinkedOrderValueMinor += Math.max(0, ord.totalMinor);
    }
  }

  const grossProfitOnKnownCostMinor = costedRevenueMinor - cogsKnownMinor;
  const grossProfitHeadlineMinor = netSalesMinor - cogsKnownMinor;
  const operatingProfitHeadlineMinor = grossProfitHeadlineMinor - expensesMinor;

  return {
    grossSalesMinor,
    discountsMinor,
    netSalesMinor,
    cogsKnownMinor,
    grossProfitOnKnownCostMinor,
    grossProfitHeadlineMinor,
    expensesMinor,
    operatingProfitHeadlineMinor,
    cashCollectedTotalMinor,
    collectedCashMinor,
    collectedMpesaMinor,
    collectedBankMinor,
    collectedOtherMinor,
    receivablesMinor,
    inventoryValueMinor,
    inventoryProductsMissingCostCount,
    trackedProductCount,
    saleCount: activeSales.length,
    expenseCount: activeExpenses.length,
    missingCostSaleCount,
    missingCostLineCount,
    missingCostRevenueMinor,
    hasMissingCostData: missingCostSaleCount > 0 || missingCostLineCount > 0,
    linkedOrderCount,
    unlinkedOrderValueMinor,
    expensesByCategory,
  };
}
