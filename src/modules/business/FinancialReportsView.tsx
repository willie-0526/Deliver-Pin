import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  Boxes,
  Download,
  Info,
  TrendingUp,
} from 'lucide-react';
import { useApp } from '../../core/AppContext';
import { buildCsvString, triggerCsvDownload } from '../../core/csv';
import { computeFinancialReport } from '../../core/financials';
import { formatMoney, fromMinorUnits } from '../../core/money';

type RangePreset = 'today' | '7d' | '30d' | 'all' | 'custom';

export const FinancialReportsView: React.FC = () => {
  const { sales, expenses, products, orders, permissions, isOwner } = useApp();
  const canView = isOwner || permissions.canViewFinancialReports;

  const [preset, setPreset] = useState<RangePreset>('30d');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');

  const range = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    switch (preset) {
      case 'today':
        return { fromMs: startOfToday, toMs: Date.now() };
      case '7d':
        return { fromMs: startOfToday - 6 * 86_400_000, toMs: Date.now() };
      case '30d':
        return { fromMs: startOfToday - 29 * 86_400_000, toMs: Date.now() };
      case 'custom': {
        const from = customFrom ? Date.parse(customFrom) : null;
        const to = customTo ? Date.parse(customTo) + 86_399_999 : null;
        return {
          fromMs: from !== null && Number.isFinite(from) ? from : null,
          toMs: to !== null && Number.isFinite(to) ? to : null,
        };
      }
      case 'all':
      default:
        return { fromMs: null, toMs: null };
    }
  }, [preset, customFrom, customTo]);

  const report = useMemo(
    () => computeFinancialReport({ sales, expenses, products, orders, range }),
    [sales, expenses, products, orders, range]
  );

  const handleExportCsv = () => {
    const headers = ['section', 'metric', 'amount_kes', 'notes'];
    const rows: Record<string, unknown>[] = [
      { section: 'Profitability', metric: 'Gross Sales', amount_kes: fromMinorUnits(report.grossSalesMinor), notes: `${report.saleCount} sales` },
      { section: 'Profitability', metric: 'Discounts', amount_kes: fromMinorUnits(report.discountsMinor), notes: 'Line + sale discounts' },
      { section: 'Profitability', metric: 'Net Sales', amount_kes: fromMinorUnits(report.netSalesMinor), notes: 'Gross - Discounts' },
      {
        section: 'Profitability',
        metric: 'Known COGS',
        amount_kes: fromMinorUnits(report.cogsKnownMinor),
        notes: report.hasMissingCostData ? `${report.missingCostLineCount} line(s) missing cost snapshot` : 'Complete cost data',
      },
      {
        section: 'Profitability',
        metric: 'Gross Profit (Known Cost)',
        amount_kes: fromMinorUnits(report.grossProfitOnKnownCostMinor),
        notes: 'Revenue on costed lines minus known COGS',
      },
      { section: 'Profitability', metric: 'Expenses', amount_kes: fromMinorUnits(report.expensesMinor), notes: `${report.expenseCount} expenses` },
      {
        section: 'Profitability',
        metric: 'Operating Profit (Headline)',
        amount_kes: fromMinorUnits(report.operatingProfitHeadlineMinor),
        notes: report.hasMissingCostData ? 'Incomplete: includes uncosted sales revenue' : 'Complete cost data',
      },
      { section: 'Cash Flow', metric: 'Total Collected (Sales)', amount_kes: fromMinorUnits(report.cashCollectedTotalMinor), notes: 'Reconciled payments capped at sale total' },
      { section: 'Cash Flow', metric: 'Cash Collected (Sales)', amount_kes: fromMinorUnits(report.collectedCashMinor), notes: '' },
      { section: 'Cash Flow', metric: 'M-Pesa Collected (Sales)', amount_kes: fromMinorUnits(report.collectedMpesaMinor), notes: 'Manual records' },
      { section: 'Cash Flow', metric: 'Bank Transfer Collected (Sales)', amount_kes: fromMinorUnits(report.collectedBankMinor), notes: 'Manual records' },
      { section: 'Cash Flow', metric: 'Other Collected (Sales)', amount_kes: fromMinorUnits(report.collectedOtherMinor), notes: '' },
      { section: 'Cash Flow', metric: 'Refunds (Sales)', amount_kes: fromMinorUnits(report.refundsMinor), notes: 'Deducted from collected totals' },
      { section: 'Cash Flow', metric: 'Unapplied Overpayment (Sales)', amount_kes: fromMinorUnits(report.overpaymentMinor), notes: 'Excluded from sale revenue' },
      { section: 'Cash Flow', metric: 'Receivables / Unpaid Credit', amount_kes: fromMinorUnits(report.receivablesMinor), notes: 'Owed by customers on sales' },
      { section: 'Customer Advances', metric: 'Unconverted Order Advances', amount_kes: fromMinorUnits(report.orderAdvancesCollectedMinor), notes: `${report.unconvertedOrderCount} unconverted order(s); NOT Sales Revenue` },
      { section: 'Customer Advances', metric: 'Order Advances - Cash', amount_kes: fromMinorUnits(report.orderAdvancesCashMinor), notes: '' },
      { section: 'Customer Advances', metric: 'Order Advances - M-Pesa', amount_kes: fromMinorUnits(report.orderAdvancesMpesaMinor), notes: 'Manual records' },
      { section: 'Customer Advances', metric: 'Order Advances - Bank Transfer', amount_kes: fromMinorUnits(report.orderAdvancesBankMinor), notes: 'Manual records' },
      { section: 'Customer Advances', metric: 'Order Advances - Other', amount_kes: fromMinorUnits(report.orderAdvancesOtherMinor), notes: '' },
      { section: 'Customer Advances', metric: 'Unconverted Order Pipeline Value', amount_kes: fromMinorUnits(report.unconvertedOrderValueMinor), notes: `Balance pending: KES ${fromMinorUnits(report.unconvertedOrderBalanceMinor)}` },
      { section: 'Cash Flow', metric: 'Total Cash Inflow incl. Advances', amount_kes: fromMinorUnits(report.totalCashInflowIncludingAdvancesMinor), notes: 'Sales collections + unconverted order advances' },
      {
        section: 'Inventory',
        metric: 'Inventory Value (At Cost)',
        amount_kes: fromMinorUnits(report.inventoryValueMinor),
        notes: `${report.trackedProductCount} tracked products (${report.inventoryProductsMissingCostCount} missing cost)`,
      },
      ...report.expensesByCategory.map((c) => ({
        section: 'Expenses by Category',
        metric: c.category,
        amount_kes: fromMinorUnits(c.amountMinor),
        notes: '',
      })),
    ];
    const csv = buildCsvString(headers, rows);
    triggerCsvDownload(`deliverpin-financial-report-${preset}.csv`, csv);
  };

  if (!canView) {
    return (
      <div className="rounded-[26px] dp-glass-prominent p-8 text-center space-y-2">
        <AlertTriangle className="w-7 h-7 text-amber-600 mx-auto" />
        <p className="text-sm font-bold text-[#0A1C3F]">Financial reports restricted</p>
        <p className="text-xs text-slate-600">
          Ask your business owner to grant &ldquo;View financial reports&rdquo; permission to inspect profit, COGS, and cash flow.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Range Filters & Export */}
      <div className="rounded-[24px] dp-glass-prominent p-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'today', label: 'Today' },
              { id: '7d', label: '7 Days' },
              { id: '30d', label: '30 Days' },
              { id: 'all', label: 'All Time' },
              { id: 'custom', label: 'Custom' },
            ] as const
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPreset(p.id)}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold ${
                preset === p.id ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={handleExportCsv}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F]"
        >
          <Download className="w-3.5 h-3.5" />
          Export CSV
        </button>
        {preset === 'custom' && (
          <div className="w-full grid grid-cols-2 gap-2 pt-2 border-t border-slate-200/60">
            <div>
              <label className="block text-[0.625rem] font-semibold text-slate-500 mb-1">From</label>
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="w-full h-9 px-3 rounded-full dp-glass-input text-xs"
              />
            </div>
            <div>
              <label className="block text-[0.625rem] font-semibold text-slate-500 mb-1">To</label>
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="w-full h-9 px-3 rounded-full dp-glass-input text-xs"
              />
            </div>
          </div>
        )}
      </div>

      {/* Transparency Warnings */}
      {report.hasMissingCostData && (
        <div className="rounded-[22px] dp-badge-warning p-3.5 space-y-2 text-xs">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="font-bold">Profitability incomplete — historical cost data missing</p>
              <p>
                {report.missingCostSaleCount} sale(s) ({report.missingCostLineCount} item line(s),{' '}
                <strong className="tabular-nums">{formatMoney(report.missingCostRevenueMinor)}</strong> revenue) have no
                recorded purchase cost snapshot. DeliverPin does not invent zero costs — operating profit is unverified
                for uncosted items.
              </p>
            </div>
          </div>
          {report.missingCostSales.length > 0 && (
            <div className="ml-6 rounded-xl bg-white/70 border border-amber-200/80 divide-y divide-amber-200/60 max-h-40 overflow-y-auto">
              {report.missingCostSales.slice(0, 12).map((ms) => (
                <div key={ms.saleId} className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[0.6875rem]">
                  <div className="min-w-0">
                    <span className="font-mono font-semibold text-[#0A1C3F]">{ms.saleNumber}</span>
                    <span className="text-slate-600 ml-1.5 truncate">
                      · {ms.lineItems.map((li) => li.name).join(', ') || 'Missing cost snapshot'}
                    </span>
                  </div>
                  <span className="tabular-nums font-semibold text-amber-800 shrink-0">
                    {formatMoney(ms.affectedRevenueMinor)}
                  </span>
                </div>
              ))}
              {report.missingCostSales.length > 12 && (
                <p className="px-2.5 py-1 text-[0.625rem] text-slate-500">
                  +{report.missingCostSales.length - 12} more sale(s) with missing cost snapshots
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {report.unlinkedOrderValueMinor > 0 && (
        <div className="rounded-[22px] dp-badge-info p-3.5 flex items-start gap-2.5 text-xs">
          <Info className="w-4 h-4 shrink-0 mt-0.5" />
          <p>
            Orders converted to sales ({report.linkedOrderCount}) are excluded to prevent double-counting.{' '}
            {report.unconvertedOrderCount} open unconverted order(s) totaling{' '}
            <strong className="tabular-nums">{formatMoney(report.unconvertedOrderValueMinor)}</strong> are excluded from
            Sales Revenue until fulfilled.
          </p>
        </div>
      )}

      {/* Section 1: Profitability (Accounting Basis) */}
      <section className="rounded-[26px] dp-glass-prominent p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-[#0A1C3F]" />
            <h3 className="text-sm font-bold text-[#0A1C3F]">Profitability (Accounting)</h3>
          </div>
          <span className="text-[0.6875rem] text-slate-500">
            {report.saleCount} sale(s) · {report.expenseCount} expense(s)
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
          <MetricCard label="Gross sales" value={formatMoney(report.grossSalesMinor)} />
          <MetricCard label="Discounts" value={formatMoney(report.discountsMinor)} muted />
          <MetricCard label="Net sales" value={formatMoney(report.netSalesMinor)} emphasis />
          <MetricCard
            label="Known COGS"
            value={formatMoney(report.cogsKnownMinor)}
            hint={report.hasMissingCostData ? 'Partial cost data' : undefined}
          />
          <MetricCard
            label="Gross profit (costed)"
            value={formatMoney(report.grossProfitOnKnownCostMinor)}
            accent={report.grossProfitOnKnownCostMinor >= 0 ? 'teal' : 'red'}
            hint="Costed lines only"
          />
          <MetricCard label="Operating expenses" value={formatMoney(report.expensesMinor)} />
        </div>
        <div className="rounded-2xl dp-metric-card-emphasis p-3 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-bold text-[#0A1C3F] dark:text-slate-100">
              {report.isProfitabilityComplete ? 'Operating profit' : 'Operating profit (Incomplete — unverified)'}
            </p>
            <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300">
              {report.hasMissingCostData
                ? 'Net sales − Known COGS − Expenses (excludes missing cost snapshots)'
                : 'Net sales − COGS − Expenses'}
            </p>
          </div>
          <p
            className={`text-base sm:text-lg font-bold tabular-nums shrink-0 ${
              report.operatingProfitHeadlineMinor >= 0 ? 'text-[#0D9488] dark:text-teal-300' : 'text-red-700 dark:text-red-300'
            }`}
          >
            {formatMoney(report.operatingProfitHeadlineMinor)}
          </p>
        </div>
      </section>

      {/* Section 2: Cash Flow & Collections (Separate from Profit) */}
      <section className="rounded-[26px] dp-glass-prominent p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Banknote className="w-4 h-4 text-[#0D9488]" />
            <h3 className="text-sm font-bold text-[#0A1C3F]">Cash Flow &amp; Collections (Sales)</h3>
          </div>
          <span className="text-[0.6875rem] text-slate-500">Reconciled payments only</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
          <MetricCard
            label="Total collected (sales)"
            value={formatMoney(report.cashCollectedTotalMinor)}
            accent="teal"
            hint={
              report.refundsMinor > 0
                ? `Net of ${formatMoney(report.refundsMinor)} refund(s)`
                : report.overpaymentMinor > 0
                  ? `${formatMoney(report.overpaymentMinor)} overpayment excluded`
                  : undefined
            }
          />
          <MetricCard label="Cash" value={formatMoney(report.collectedCashMinor)} />
          <MetricCard label="M-Pesa (manual)" value={formatMoney(report.collectedMpesaMinor)} />
          <MetricCard label="Bank transfer" value={formatMoney(report.collectedBankMinor)} />
          <MetricCard label="Other" value={formatMoney(report.collectedOtherMinor)} />
          <MetricCard
            label="Receivables (unpaid)"
            value={formatMoney(report.receivablesMinor)}
            accent={report.receivablesMinor > 0 ? 'amber' : undefined}
            hint="Not counted as cash"
          />
        </div>
        {(report.refundsMinor > 0 || report.overpaymentMinor > 0) && (
          <div className="flex flex-wrap items-center gap-3 pt-1 text-[0.6875rem] text-slate-600">
            {report.refundsMinor > 0 && (
              <span>
                Refunds deducted: <strong className="tabular-nums text-red-700">{formatMoney(report.refundsMinor)}</strong>
              </span>
            )}
            {report.overpaymentMinor > 0 && (
              <span>
                Unapplied overpayment:{' '}
                <strong className="tabular-nums text-amber-700">{formatMoney(report.overpaymentMinor)}</strong>
              </span>
            )}
          </div>
        )}
      </section>

      {/* Section 2b: Customer Advances / Unconverted Orders (Strictly Separate from Sales Revenue) */}
      <section className="rounded-[26px] dp-glass-prominent p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Info className="w-4 h-4 text-[#0A1C3F]" />
            <h3 className="text-sm font-bold text-[#0A1C3F]">Customer Advances (Unconverted Orders)</h3>
          </div>
          <span className="text-[0.6875rem] text-slate-500">
            {report.unconvertedOrderCount} order(s) · Not Sales Revenue
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <MetricCard
            label="Deposits collected"
            value={formatMoney(report.orderAdvancesCollectedMinor)}
            accent={report.orderAdvancesCollectedMinor > 0 ? 'teal' : undefined}
            hint="Pending fulfillment"
          />
          <MetricCard label="Pipeline order value" value={formatMoney(report.unconvertedOrderValueMinor)} />
          <MetricCard
            label="Balance remaining"
            value={formatMoney(report.unconvertedOrderBalanceMinor)}
            accent={report.unconvertedOrderBalanceMinor > 0 ? 'amber' : undefined}
          />
          <MetricCard
            label="All cash inflow"
            value={formatMoney(report.totalCashInflowIncludingAdvancesMinor)}
            hint="Sales + order advances"
          />
        </div>
        {report.orderAdvancesCollectedMinor > 0 && (
          <div className="flex flex-wrap gap-3 text-[0.6875rem] text-slate-600 pt-1 border-t border-slate-200/60">
            <span>Cash: <strong className="tabular-nums">{formatMoney(report.orderAdvancesCashMinor)}</strong></span>
            <span>M-Pesa: <strong className="tabular-nums">{formatMoney(report.orderAdvancesMpesaMinor)}</strong></span>
            <span>Bank: <strong className="tabular-nums">{formatMoney(report.orderAdvancesBankMinor)}</strong></span>
            <span>Other: <strong className="tabular-nums">{formatMoney(report.orderAdvancesOtherMinor)}</strong></span>
          </div>
        )}
      </section>

      {/* Section 3: Inventory Valuation & Expense Breakdown */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <section className="rounded-[26px] dp-glass-prominent p-4 space-y-2.5">
          <div className="flex items-center gap-2">
            <Boxes className="w-4 h-4 text-[#0A1C3F]" />
            <h3 className="text-sm font-bold text-[#0A1C3F]">Inventory Value (At Cost)</h3>
          </div>
          <p className="text-xl font-bold text-[#0A1C3F] tabular-nums">
            {formatMoney(report.inventoryValueMinor)}
          </p>
          <p className="text-[0.6875rem] text-slate-600">
            Across {report.trackedProductCount} active tracked product(s).
            {report.inventoryProductsMissingCostCount > 0
              ? ` ${report.inventoryProductsMissingCostCount} stocked product(s) are missing a cost price and excluded.`
              : ''}
          </p>
        </section>

        <section className="rounded-[26px] dp-glass-prominent p-4 space-y-2.5">
          <h3 className="text-sm font-bold text-[#0A1C3F]">Expenses by Category</h3>
          {report.expensesByCategory.length === 0 ? (
            <p className="text-xs text-slate-500 py-2">No expenses recorded in this period.</p>
          ) : (
            <div className="space-y-2">
              {report.expensesByCategory.slice(0, 6).map((c) => {
                const pct = report.expensesMinor > 0 ? Math.round((c.amountMinor / report.expensesMinor) * 100) : 0;
                return (
                  <div key={c.category} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#0A1C3F]">{c.category}</span>
                      <span className="tabular-nums text-slate-600">
                        {formatMoney(c.amountMinor)} ({pct}%)
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-200 dark:bg-white/15 overflow-hidden">
                      <div className="h-full rounded-full bg-[#FF6B00]" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};

const MetricCard: React.FC<{
  label: string;
  value: string;
  hint?: string;
  muted?: boolean;
  emphasis?: boolean;
  accent?: 'teal' | 'amber' | 'red';
}> = ({ label, value, hint, muted, emphasis, accent }) => {
  const colorClass =
    accent === 'teal'
      ? 'text-[#0D9488] dark:text-teal-300'
      : accent === 'amber'
        ? 'text-amber-700 dark:text-amber-300'
        : accent === 'red'
          ? 'text-red-700 dark:text-red-300'
          : muted
            ? 'text-slate-700 dark:text-slate-200'
            : 'text-[#0A1C3F] dark:text-slate-100';
  return (
    <div
      className={`rounded-2xl p-3 ${
        emphasis ? 'dp-metric-card-emphasis' : 'dp-metric-card'
      }`}
    >
      <p className="text-[0.6875rem] font-semibold text-slate-600 dark:text-slate-300 break-words leading-snug">{label}</p>
      <p className={`text-sm font-bold tabular-nums mt-0.5 break-words ${colorClass}`}>{value}</p>
      {hint && <p className="text-[0.625rem] text-slate-500 dark:text-slate-400 mt-0.5 break-words">{hint}</p>}
    </div>
  );
};
