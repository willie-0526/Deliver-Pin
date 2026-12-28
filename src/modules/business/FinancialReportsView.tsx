import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  Boxes,
  ChevronDown,
  ChevronUp,
  Download,
  FileSpreadsheet,
  Info,
  Printer,
  Receipt,
  ShoppingBag,
  TrendingDown,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { DatePeriodFilter } from '../../components/DatePeriodFilter';
import { GlassSelect } from '../../components/GlassSelect';
import { useApp } from '../../core/AppContext';
import {
  formatNairobiDateTime,
  getExpenseTransactionDate,
  getOrderTransactionDate,
  jumpToCurrentPeriod,
  type DatePeriod,
} from '../../core/datePeriods';
import { computeBusinessReports, type ReportTrendPoint } from '../../core/financials';
import { formatMoney } from '../../core/money';
import { exportReportsCsv, exportReportsExcel, exportReportsPdfPrint } from '../../core/reportExport';

type ReportSectionId =
  | 'summary'
  | 'sales'
  | 'profit'
  | 'cashflow'
  | 'orders'
  | 'expenses'
  | 'inventory';

interface FinancialReportsViewProps {
  period?: DatePeriod;
  onChangePeriod?: (next: DatePeriod) => void;
  onOpenSale?: (saleId: string) => void;
  onOpenOrder?: (orderId: string) => void;
}

export const FinancialReportsView: React.FC<FinancialReportsViewProps> = ({
  period,
  onChangePeriod,
  onOpenSale,
  onOpenOrder,
}) => {
  const {
    sales,
    expenses,
    products,
    orders,
    inventoryMovements,
    teamMembers,
    activeBusiness,
    businessProfile,
    user,
    permissions,
    isOwner,
  } = useApp();

  const canView = isOwner || permissions.canViewFinancialReports;
  const [localPeriod, setLocalPeriod] = useState<DatePeriod>(() => jumpToCurrentPeriod('monthly'));
  const activePeriod = period ?? localPeriod;
  const setActivePeriod = onChangePeriod ?? setLocalPeriod;

  // Compact expandable sections: Business Summary open by default, others collapsed
  const [openSections, setOpenSections] = useState<Record<ReportSectionId, boolean>>({
    summary: true,
    sales: false,
    profit: false,
    cashflow: false,
    orders: false,
    expenses: false,
    inventory: false,
  });
  const [salesBreakdownView, setSalesBreakdownView] = useState<'product' | 'category' | 'staff' | 'method'>('product');

  const toggleSection = (id: ReportSectionId) => {
    setOpenSections((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const staffDirectory = useMemo(() => {
    const dir: Record<string, string> = {};
    for (const m of teamMembers) {
      if (m.uid) {
        dir[m.uid] = m.displayName || m.email || m.uid;
      }
    }
    if (user?.uid && !dir[user.uid]) {
      dir[user.uid] = user.displayName || user.email || user.uid;
    }
    return dir;
  }, [teamMembers, user]);

  const bundle = useMemo(
    () =>
      computeBusinessReports({
        sales,
        orders,
        expenses,
        products,
        inventoryMovements,
        period: activePeriod,
        staffDirectory,
      }),
    [sales, orders, expenses, products, inventoryMovements, activePeriod, staffDirectory]
  );

  const {
    current,
    previous,
    previousPeriod,
    deltas,
    trend,
    byProduct,
    byCategory,
    byStaff,
    ordersReport,
    periodBusinessExpenses,
    periodPersonalExpenses,
    periodInventoryPurchases,
  } = bundle;

  const businessName = businessProfile?.businessName || activeBusiness?.name || 'DeliverPin Business';

  if (!canView) {
    return (
      <div className="rounded-[24px] dp-glass-regular p-8 text-center space-y-2">
        <AlertTriangle className="w-7 h-7 text-amber-600 mx-auto" />
        <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">Financial reports restricted</p>
        <p className="text-xs text-slate-600 dark:text-slate-300">
          Ask your business owner to grant &ldquo;View financial reports&rdquo; permission to inspect profit, COGS, and cash flow.
        </p>
      </div>
    );
  }

  const paymentMethodRows = [
    { label: 'Cash', amountMinor: current.collectedCashMinor },
    { label: 'M-Pesa (manual)', amountMinor: current.collectedMpesaMinor },
    { label: 'Bank transfer', amountMinor: current.collectedBankMinor },
    { label: 'Other', amountMinor: current.collectedOtherMinor },
  ];

  const missingCostBanner = current.hasMissingCostData ? (
    <div className="rounded-2xl dp-badge-warning p-3.5 space-y-2 text-xs">
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <p className="font-bold">Profit incomplete — historical cost data missing</p>
          <p>
            {current.missingCostSaleCount} sale(s) ({current.missingCostLineCount} item(s),{' '}
            <strong className="tabular-nums">{formatMoney(current.missingCostRevenueMinor)}</strong> revenue) have no
            recorded historical cost. Missing costs are never treated as zero and are excluded from confirmed profit totals.
          </p>
        </div>
      </div>
      {current.missingCostSales.length > 0 && (
        <div className="ml-6 rounded-xl border border-amber-200/80 dark:border-amber-700/50 dp-surface-row divide-y divide-amber-200/60 dark:divide-amber-700/40 max-h-40 overflow-y-auto">
          {current.missingCostSales.slice(0, 12).map((ms) => (
            <button
              key={ms.saleId}
              type="button"
              disabled={!onOpenSale}
              onClick={() => onOpenSale?.(ms.saleId)}
              className={`w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left text-[0.6875rem] ${
                onOpenSale ? 'hover:bg-amber-50/70 dark:hover:bg-white/5 cursor-pointer' : ''
              }`}
            >
              <div className="min-w-0 truncate">
                <span className="font-mono font-semibold text-[#0A1C3F] dark:text-slate-100">{ms.saleNumber}</span>
                <span className="text-slate-600 dark:text-slate-300 ml-1.5">
                  · {ms.lineItems.map((li) => li.name).join(', ') || 'Missing cost'}
                </span>
              </div>
              <span className="tabular-nums font-semibold text-amber-800 dark:text-amber-300 shrink-0">
                {formatMoney(ms.affectedRevenueMinor)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  ) : null;

  return (
    <div className="space-y-3">
      {/* Shared Period Filter & Exports */}
      <DatePeriodFilter
        period={activePeriod}
        onChange={setActivePeriod}
        trailing={
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => exportReportsPdfPrint(bundle, businessName)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full dp-glass-control text-[0.6875rem] font-semibold text-[#0A1C3F] dark:text-slate-100"
              title="Print or Save as PDF"
            >
              <Printer className="w-3.5 h-3.5" />
              PDF
            </button>
            <button
              type="button"
              onClick={() => exportReportsExcel(bundle)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full dp-glass-control text-[0.6875rem] font-semibold text-[#0A1C3F] dark:text-slate-100"
              title="Download multi-sheet Excel workbook"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Excel
            </button>
            <button
              type="button"
              onClick={() => exportReportsCsv(bundle)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full dp-glass-control text-[0.6875rem] font-semibold text-[#0A1C3F] dark:text-slate-100"
              title="Download CSV summary"
            >
              <Download className="w-3.5 h-3.5" />
              CSV
            </button>
          </div>
        }
      />

      {/* 7 Compact Expandable Report Sections */}
      <div className="space-y-2.5">
        {/* 1. Business Summary */}
        <ReportAccordionSection
          id="summary"
          title="Business Summary"
          icon={<TrendingUp className="w-4 h-4 text-[#0A1C3F] dark:text-slate-100" />}
          summaryValue={formatMoney(current.netSalesMinor)}
          summaryHint={`Net Profit ${formatMoney(current.operatingProfitOnKnownCostMinor)}`}
          open={openSections.summary}
          onToggle={() => toggleSection('summary')}
        >
          <div className="space-y-3">
            {missingCostBanner}
            <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400">
              Compared with {previousPeriod.label}
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <MetricCard
                label="Sales revenue (net)"
                value={formatMoney(current.netSalesMinor)}
                deltaMinor={deltas.revenueDeltaMinor}
                emphasis
              />
              <MetricCard
                label={current.hasMissingCostData ? 'Confirmed COGS' : 'COGS'}
                value={formatMoney(current.cogsKnownMinor)}
                hint={current.hasMissingCostData ? `${current.missingCostLineCount} line(s) missing` : 'Historical cost'}
              />
              <MetricCard
                label={current.hasMissingCostData ? 'Confirmed gross profit' : 'Gross profit'}
                value={formatMoney(current.grossProfitOnKnownCostMinor)}
                deltaMinor={deltas.grossProfitDeltaMinor}
                accent={current.grossProfitOnKnownCostMinor >= 0 ? 'teal' : 'red'}
              />
              <MetricCard
                label="Business expenses"
                value={formatMoney(current.expensesMinor)}
                deltaMinor={deltas.expensesDeltaMinor}
                invertDelta
                hint={`${current.expenseCount} record(s)`}
              />
              <MetricCard
                label={current.hasMissingCostData ? 'Net business profit (costed)' : 'Net business profit'}
                value={formatMoney(current.operatingProfitOnKnownCostMinor)}
                deltaMinor={deltas.netProfitDeltaMinor}
                accent={current.operatingProfitOnKnownCostMinor >= 0 ? 'teal' : 'red'}
                emphasis
              />
              <MetricCard
                label="Net cash flow"
                value={formatMoney(current.netCashFlowMinor)}
                accent={current.netCashFlowMinor >= 0 ? 'teal' : 'amber'}
                hint={`In ${formatMoney(current.cashInTotalMinor)} · Out ${formatMoney(current.cashOutTotalMinor)}`}
              />
            </div>

            <div className="rounded-2xl border border-slate-200/70 dark:border-white/10 divide-y divide-slate-200/60 dark:divide-white/10 overflow-hidden text-xs">
              <SummaryLine
                label="Personal expenses (separate from business profit)"
                value={formatMoney(current.personalExpensesMinor)}
                muted
              />
              <SummaryLine
                label="Inventory purchases (asset stock, not operating expense)"
                value={formatMoney(current.inventoryPurchasesMinor)}
                muted
              />
              <SummaryLine
                label="Open order advances (not sales revenue yet)"
                value={formatMoney(current.orderAdvancesCollectedMinor)}
                muted
              />
              <SummaryLine
                label="Outstanding customer balances (sales)"
                value={formatMoney(current.receivablesMinor)}
                muted
              />
            </div>
          </div>
        </ReportAccordionSection>

        {/* 2. Sales Report */}
        <ReportAccordionSection
          id="sales"
          title="Sales Report"
          icon={<ShoppingBag className="w-4 h-4 text-[#0A1C3F] dark:text-slate-100" />}
          summaryValue={formatMoney(current.netSalesMinor)}
          summaryHint={`${current.saleCount} sale(s)`}
          open={openSections.sales}
          onToggle={() => toggleSection('sales')}
        >
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <MetricCard label="Gross sales" value={formatMoney(current.grossSalesMinor)} />
              <MetricCard label="Discounts" value={formatMoney(current.discountsMinor)} muted />
              <MetricCard
                label="Net sales revenue"
                value={formatMoney(current.netSalesMinor)}
                deltaMinor={deltas.revenueDeltaMinor}
                emphasis
              />
              <MetricCard
                label="Amount collected"
                value={formatMoney(current.cashCollectedTotalMinor)}
                accent="teal"
                hint={current.refundsMinor > 0 ? `Net of ${formatMoney(current.refundsMinor)} refund(s)` : undefined}
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">Breakdown</span>
              <GlassSelect
                size="sm"
                value={salesBreakdownView}
                onChange={(v) => setSalesBreakdownView(v as typeof salesBreakdownView)}
                ariaLabel="Sales breakdown view"
                className="w-[180px]"
                options={[
                  { value: 'product', label: 'By Product' },
                  { value: 'category', label: 'By Category' },
                  { value: 'staff', label: 'By Staff' },
                  { value: 'method', label: 'By Payment Method' },
                ]}
              />
            </div>

            {salesBreakdownView === 'product' && (
              <div className="overflow-x-auto">
                {byProduct.length === 0 ? (
                  <p className="text-xs text-slate-500 py-3 text-center">No product sales in this period.</p>
                ) : (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200/70 dark:border-white/10 text-[0.6875rem] text-slate-500 dark:text-slate-400">
                        <th className="text-left py-2 pr-3 font-semibold">Product</th>
                        <th className="text-right py-2 px-2 font-semibold">Qty</th>
                        <th className="text-right py-2 px-2 font-semibold">Revenue</th>
                        <th className="text-right py-2 pl-2 font-semibold">Gross Profit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/50 dark:divide-white/10">
                      {byProduct.map((p) => (
                        <tr key={p.key}>
                          <td className="py-2 pr-3 font-semibold text-[#0A1C3F] dark:text-slate-100">{p.name}</td>
                          <td className="py-2 px-2 text-right tabular-nums text-slate-700 dark:text-slate-200">{p.quantitySold}</td>
                          <td className="py-2 px-2 text-right tabular-nums font-semibold text-[#0A1C3F] dark:text-slate-100">
                            {formatMoney(p.revenueMinor)}
                          </td>
                          <td
                            className={`py-2 pl-2 text-right tabular-nums font-semibold ${
                              p.hasMissingCost || p.grossProfitMinor === null
                                ? 'text-amber-700 dark:text-amber-300'
                                : p.grossProfitMinor >= 0
                                  ? 'text-[#0D9488] dark:text-teal-300'
                                  : 'text-red-700 dark:text-red-300'
                            }`}
                          >
                            {p.hasMissingCost || p.grossProfitMinor === null ? 'Cost missing' : formatMoney(p.grossProfitMinor)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            {salesBreakdownView === 'category' && (
              <div className="overflow-x-auto">
                {byCategory.length === 0 ? (
                  <p className="text-xs text-slate-500 py-3 text-center">No category sales in this period.</p>
                ) : (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200/70 dark:border-white/10 text-[0.6875rem] text-slate-500 dark:text-slate-400">
                        <th className="text-left py-2 pr-3 font-semibold">Category</th>
                        <th className="text-right py-2 px-2 font-semibold">Qty</th>
                        <th className="text-right py-2 px-2 font-semibold">Revenue</th>
                        <th className="text-right py-2 pl-2 font-semibold">Gross Profit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/50 dark:divide-white/10">
                      {byCategory.map((c) => (
                        <tr key={c.category}>
                          <td className="py-2 pr-3 font-semibold text-[#0A1C3F] dark:text-slate-100">{c.category}</td>
                          <td className="py-2 px-2 text-right tabular-nums text-slate-700 dark:text-slate-200">{c.quantitySold}</td>
                          <td className="py-2 px-2 text-right tabular-nums font-semibold text-[#0A1C3F] dark:text-slate-100">
                            {formatMoney(c.revenueMinor)}
                          </td>
                          <td
                            className={`py-2 pl-2 text-right tabular-nums font-semibold ${
                              c.hasMissingCost || c.grossProfitMinor === null
                                ? 'text-amber-700 dark:text-amber-300'
                                : c.grossProfitMinor >= 0
                                  ? 'text-[#0D9488] dark:text-teal-300'
                                  : 'text-red-700 dark:text-red-300'
                            }`}
                          >
                            {c.hasMissingCost || c.grossProfitMinor === null ? 'Cost missing' : formatMoney(c.grossProfitMinor)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            {salesBreakdownView === 'staff' && (
              <div className="overflow-x-auto">
                {byStaff.length === 0 ? (
                  <p className="text-xs text-slate-500 py-3 text-center">No staff sales in this period.</p>
                ) : (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200/70 dark:border-white/10 text-[0.6875rem] text-slate-500 dark:text-slate-400">
                        <th className="text-left py-2 pr-3 font-semibold">Staff Member</th>
                        <th className="text-right py-2 px-2 font-semibold">Sales</th>
                        <th className="text-right py-2 px-2 font-semibold">Revenue</th>
                        <th className="text-right py-2 pl-2 font-semibold">Collected</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/50 dark:divide-white/10">
                      {byStaff.map((st) => (
                        <tr key={st.uid}>
                          <td className="py-2 pr-3 font-semibold text-[#0A1C3F] dark:text-slate-100">{st.name}</td>
                          <td className="py-2 px-2 text-right tabular-nums text-slate-700 dark:text-slate-200">{st.saleCount}</td>
                          <td className="py-2 px-2 text-right tabular-nums font-semibold text-[#0A1C3F] dark:text-slate-100">
                            {formatMoney(st.revenueMinor)}
                          </td>
                          <td className="py-2 pl-2 text-right tabular-nums font-semibold text-[#0D9488] dark:text-teal-300">
                            {formatMoney(st.collectedMinor)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            {salesBreakdownView === 'method' && (
              <HorizontalBars
                rows={paymentMethodRows.map((r) => ({ label: r.label, valueMinor: r.amountMinor }))}
                totalMinor={current.cashCollectedTotalMinor}
                barColorClass="bg-[#0D9488]"
              />
            )}

            <RevenueExpensesChart trend={trend} />
          </div>
        </ReportAccordionSection>

        {/* 3. Profit Report */}
        <ReportAccordionSection
          id="profit"
          title="Profit Report"
          icon={<TrendingUp className="w-4 h-4 text-[#0D9488]" />}
          summaryValue={formatMoney(current.operatingProfitOnKnownCostMinor)}
          summaryHint={current.isProfitabilityComplete ? 'Complete costs' : 'Partial costs'}
          open={openSections.profit}
          onToggle={() => toggleSection('profit')}
        >
          <div className="space-y-3">
            {missingCostBanner}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <MetricCard label="Net sales revenue" value={formatMoney(current.netSalesMinor)} emphasis />
              <MetricCard
                label="Confirmed COGS"
                value={formatMoney(current.cogsKnownMinor)}
                hint={current.hasMissingCostData ? `${current.missingCostLineCount} line(s) missing` : 'Snapshot / adjusted'}
              />
              <MetricCard
                label="Confirmed gross profit"
                value={formatMoney(current.grossProfitOnKnownCostMinor)}
                deltaMinor={deltas.grossProfitDeltaMinor}
                accent={current.grossProfitOnKnownCostMinor >= 0 ? 'teal' : 'red'}
              />
              <MetricCard
                label="Business expenses"
                value={formatMoney(current.expensesMinor)}
                deltaMinor={deltas.expensesDeltaMinor}
                invertDelta
                hint="Operating costs only"
              />
              <MetricCard
                label="Net business profit"
                value={formatMoney(current.operatingProfitOnKnownCostMinor)}
                deltaMinor={deltas.netProfitDeltaMinor}
                accent={current.operatingProfitOnKnownCostMinor >= 0 ? 'teal' : 'red'}
                emphasis
              />
              <MetricCard
                label="Previous period"
                value={formatMoney(previous.operatingProfitOnKnownCostMinor)}
                hint={previousPeriod.label}
              />
            </div>

            <div className="rounded-2xl dp-badge-info p-3 flex items-start gap-2 text-[0.6875rem]">
              <Info className="w-4 h-4 shrink-0 mt-0.5" />
              <ul className="space-y-0.5 list-disc pl-3.5">
                <li><strong>Personal expenses</strong> ({formatMoney(current.personalExpensesMinor)}) are never deducted from business profit.</li>
                <li><strong>Inventory purchases</strong> ({formatMoney(current.inventoryPurchasesMinor)}) are never deducted again as operating expenses — sold stock cost is already included in COGS.</li>
                <li>Missing historical costs are excluded from confirmed gross profit until added in Sale Details.</li>
              </ul>
            </div>
          </div>
        </ReportAccordionSection>

        {/* 4. Cash Flow Report */}
        <ReportAccordionSection
          id="cashflow"
          title="Cash Flow Report"
          icon={<Wallet className="w-4 h-4 text-[#0D9488]" />}
          summaryValue={formatMoney(current.netCashFlowMinor)}
          summaryHint={`In ${formatMoney(current.cashInTotalMinor)}`}
          open={openSections.cashflow}
          onToggle={() => toggleSection('cashflow')}
        >
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2">
              <MetricCard
                label="Cash In"
                value={formatMoney(current.cashInTotalMinor)}
                accent="teal"
              />
              <MetricCard
                label="Cash Out"
                value={formatMoney(current.cashOutTotalMinor)}
                accent={current.cashOutTotalMinor > 0 ? 'amber' : undefined}
              />
              <MetricCard
                label="Net Cash Flow"
                value={formatMoney(current.netCashFlowMinor)}
                accent={current.netCashFlowMinor >= 0 ? 'teal' : 'red'}
                emphasis
              />
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <p className="text-[0.6875rem] font-bold text-[#0A1C3F] dark:text-slate-100 uppercase tracking-wide">
                  Cash In Breakdown
                </p>
                <div className="rounded-2xl border border-slate-200/70 dark:border-white/10 divide-y divide-slate-200/60 dark:divide-white/10 overflow-hidden text-xs">
                  <SummaryLine label="Sales — Cash" value={formatMoney(current.collectedCashMinor)} />
                  <SummaryLine label="Sales — M-Pesa" value={formatMoney(current.collectedMpesaMinor)} />
                  <SummaryLine label="Sales — Bank transfer" value={formatMoney(current.collectedBankMinor)} />
                  <SummaryLine label="Sales — Other" value={formatMoney(current.collectedOtherMinor)} />
                  <SummaryLine label="Open order advances" value={formatMoney(current.orderAdvancesCollectedMinor)} />
                </div>
              </div>
              <div className="space-y-1.5">
                <p className="text-[0.6875rem] font-bold text-[#0A1C3F] dark:text-slate-100 uppercase tracking-wide">
                  Cash Out Breakdown
                </p>
                <div className="rounded-2xl border border-slate-200/70 dark:border-white/10 divide-y divide-slate-200/60 dark:divide-white/10 overflow-hidden text-xs">
                  <SummaryLine label="Business expenses" value={formatMoney(current.expensesMinor)} />
                  <SummaryLine label="Personal expenses" value={formatMoney(current.personalExpensesMinor)} />
                  <SummaryLine label="Inventory purchases" value={formatMoney(current.inventoryPurchasesMinor)} />
                  <SummaryLine label="Customer refunds" value={formatMoney(current.refundsMinor)} />
                </div>
              </div>
            </div>
          </div>
        </ReportAccordionSection>

        {/* 5. Orders Report */}
        <ReportAccordionSection
          id="orders"
          title="Orders Report"
          icon={<Banknote className="w-4 h-4 text-[#0A1C3F] dark:text-slate-100" />}
          summaryValue={`${ordersReport.receivedCount} order(s)`}
          summaryHint={`Advances ${formatMoney(ordersReport.advancesCollectedMinor)}`}
          open={openSections.orders}
          onToggle={() => toggleSection('orders')}
        >
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <MetricCard
                label="Orders received"
                value={`${ordersReport.receivedCount}`}
                hint={formatMoney(ordersReport.receivedValueMinor)}
                emphasis
              />
              <MetricCard
                label="Fulfilled / converted"
                value={`${ordersReport.fulfilledCount}`}
                hint={formatMoney(ordersReport.fulfilledValueMinor)}
                accent="teal"
              />
              <MetricCard
                label="Cancelled"
                value={`${ordersReport.cancelledCount}`}
                hint={formatMoney(ordersReport.cancelledValueMinor)}
                accent={ordersReport.cancelledCount > 0 ? 'red' : undefined}
              />
              <MetricCard
                label="Open orders"
                value={`${ordersReport.openCount}`}
                hint={formatMoney(ordersReport.openValueMinor)}
              />
              <MetricCard
                label="Customer advances"
                value={formatMoney(ordersReport.advancesCollectedMinor)}
                accent="teal"
                hint="Not sales revenue yet"
              />
              <MetricCard
                label="Outstanding balance"
                value={formatMoney(ordersReport.outstandingOrderBalanceMinor)}
                accent={ordersReport.outstandingOrderBalanceMinor > 0 ? 'amber' : undefined}
              />
            </div>

            {ordersReport.orders.length > 0 && (
              <div className="rounded-2xl border border-slate-200/70 dark:border-white/10 divide-y divide-slate-200/60 dark:divide-white/10 overflow-hidden max-h-72 overflow-y-auto">
                {ordersReport.orders.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    disabled={!onOpenOrder}
                    onClick={() => onOpenOrder?.(o.id)}
                    className={`w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left text-xs dp-surface-row ${
                      onOpenOrder ? 'hover:bg-slate-50/70 dark:hover:bg-white/5 cursor-pointer' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-[#0A1C3F] dark:text-slate-100 truncate">
                        {o.customerName}
                      </p>
                      <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400">
                        <span className="font-mono">{o.orderNumber}</span> ·{' '}
                        {formatNairobiDateTime(getOrderTransactionDate(o), { includeTime: false })} ·{' '}
                        <span className="capitalize">{o.saleId ? 'Converted' : o.status.replace('_', ' ')}</span>
                      </p>
                    </div>
                    <span className="font-bold tabular-nums text-[#0A1C3F] dark:text-slate-100 shrink-0">
                      {formatMoney(o.totalMinor)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </ReportAccordionSection>

        {/* 6. Expenses Report (Business vs Personal strictly separated) */}
        <ReportAccordionSection
          id="expenses"
          title="Expenses Report"
          icon={<Receipt className="w-4 h-4 text-[#FF6B00]" />}
          summaryValue={formatMoney(current.expensesMinor)}
          summaryHint={
            current.personalExpensesMinor > 0
              ? `Personal ${formatMoney(current.personalExpensesMinor)}`
              : `${current.expenseCount} business`
          }
          open={openSections.expenses}
          onToggle={() => toggleSection('expenses')}
        >
          <div className="space-y-4">
            {/* Business Expenses */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-bold text-[#0A1C3F] dark:text-slate-100 uppercase tracking-wide">
                  Business Expenses ({current.expenseCount})
                </h4>
                <span className="text-xs font-bold tabular-nums text-[#0A1C3F] dark:text-slate-100">
                  {formatMoney(current.expensesMinor)}
                </span>
              </div>
              {current.expensesByCategory.length === 0 ? (
                <p className="text-xs text-slate-500 py-1">No business expenses recorded in this period.</p>
              ) : (
                <HorizontalBars
                  rows={current.expensesByCategory.map((c) => ({ label: c.category, valueMinor: c.amountMinor }))}
                  totalMinor={current.expensesMinor}
                  barColorClass="bg-[#FF6B00]"
                />
              )}
              {periodBusinessExpenses.length > 0 && (
                <div className="rounded-2xl border border-slate-200/70 dark:border-white/10 divide-y divide-slate-200/60 dark:divide-white/10 overflow-hidden max-h-56 overflow-y-auto">
                  {periodBusinessExpenses.map((e) => (
                    <div key={e.id} className="px-3.5 py-2 flex items-center justify-between gap-3 text-xs dp-surface-row">
                      <div className="min-w-0">
                        <p className="font-semibold text-[#0A1C3F] dark:text-slate-100 truncate">{e.name}</p>
                        <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400 truncate">
                          {formatNairobiDateTime(getExpenseTransactionDate(e), { includeTime: false })} · {e.category}
                        </p>
                      </div>
                      <span className="font-bold tabular-nums text-[#0A1C3F] dark:text-slate-100 shrink-0">
                        {formatMoney(e.amountMinor)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Personal Expenses (strictly separate) */}
            <div className="space-y-2.5 pt-3 border-t border-slate-200/60 dark:border-white/10">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-bold text-[#0A1C3F] dark:text-slate-100 uppercase tracking-wide">
                    Personal Expenses ({current.personalExpenseCount})
                  </h4>
                  <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400">
                    Tracked separately — never deducted from business profit
                  </p>
                </div>
                <span className="text-xs font-bold tabular-nums text-slate-700 dark:text-slate-200">
                  {formatMoney(current.personalExpensesMinor)}
                </span>
              </div>
              {current.personalExpensesByCategory.length > 0 && (
                <HorizontalBars
                  rows={current.personalExpensesByCategory.map((c) => ({ label: c.category, valueMinor: c.amountMinor }))}
                  totalMinor={current.personalExpensesMinor}
                  barColorClass="bg-slate-500"
                />
              )}
              {periodPersonalExpenses.length === 0 ? (
                <p className="text-xs text-slate-500 py-1">No personal expenses recorded in this period.</p>
              ) : (
                <div className="rounded-2xl border border-slate-200/70 dark:border-white/10 divide-y divide-slate-200/60 dark:divide-white/10 overflow-hidden max-h-56 overflow-y-auto">
                  {periodPersonalExpenses.map((e) => (
                    <div key={e.id} className="px-3.5 py-2 flex items-center justify-between gap-3 text-xs dp-surface-row">
                      <div className="min-w-0">
                        <p className="font-semibold text-[#0A1C3F] dark:text-slate-100 truncate">{e.name}</p>
                        <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400 truncate">
                          {formatNairobiDateTime(getExpenseTransactionDate(e), { includeTime: false })} · {e.category}
                        </p>
                      </div>
                      <span className="font-bold tabular-nums text-slate-700 dark:text-slate-200 shrink-0">
                        {formatMoney(e.amountMinor)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </ReportAccordionSection>

        {/* 7. Inventory Report */}
        <ReportAccordionSection
          id="inventory"
          title="Inventory Report"
          icon={<Boxes className="w-4 h-4 text-[#0A1C3F] dark:text-slate-100" />}
          summaryValue={formatMoney(current.inventoryValueMinor)}
          summaryHint={`Purchases ${formatMoney(current.inventoryPurchasesMinor)}`}
          open={openSections.inventory}
          onToggle={() => toggleSection('inventory')}
        >
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <MetricCard
                label="Stock value (at cost)"
                value={formatMoney(current.inventoryValueMinor)}
                emphasis
              />
              <MetricCard
                label="Tracked products"
                value={`${current.trackedProductCount}`}
                hint={
                  current.inventoryProductsMissingCostCount > 0
                    ? `${current.inventoryProductsMissingCostCount} missing cost`
                    : 'All costed'
                }
              />
              <MetricCard
                label="Purchases in period"
                value={formatMoney(current.inventoryPurchasesMinor)}
                hint={`${current.inventoryPurchaseCount} purchase(s)`}
              />
              <MetricCard
                label="Missing purchase costs"
                value={`${current.inventoryPurchasesMissingCostCount}`}
                accent={current.inventoryPurchasesMissingCostCount > 0 ? 'amber' : undefined}
                hint="In period"
              />
            </div>
            <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400">
              Inventory purchases increase stock value and appear in Cash Flow Out. They are never deducted as operating expenses when calculating profit.
            </p>
            {periodInventoryPurchases.length > 0 && (
              <div className="rounded-2xl border border-slate-200/70 dark:border-white/10 divide-y divide-slate-200/60 dark:divide-white/10 overflow-hidden max-h-60 overflow-y-auto">
                {periodInventoryPurchases.map((mv) => {
                  const qty = Math.abs(mv.quantityDelta);
                  const total =
                    typeof mv.unitCostMinorSnapshot === 'number' && Number.isFinite(mv.unitCostMinorSnapshot)
                      ? Math.round(qty * mv.unitCostMinorSnapshot)
                      : null;
                  return (
                    <div key={mv.id} className="px-3.5 py-2 flex items-center justify-between gap-3 text-xs dp-surface-row">
                      <div className="min-w-0">
                        <p className="font-semibold text-[#0A1C3F] dark:text-slate-100 truncate">
                          {mv.productName}
                        </p>
                        <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400 truncate">
                          {formatNairobiDateTime(mv.timestamp, { includeTime: false })} · +{qty} unit(s)
                          {mv.supplier ? ` · ${mv.supplier}` : ''}
                        </p>
                      </div>
                      <span className="font-bold tabular-nums text-[#0A1C3F] dark:text-slate-100 shrink-0">
                        {total !== null ? formatMoney(total) : 'No cost'}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </ReportAccordionSection>
      </div>
    </div>
  );
};

// --- Compact Expandable Accordion Section ---

const ReportAccordionSection: React.FC<{
  id: string;
  title: string;
  icon: React.ReactNode;
  summaryValue: string;
  summaryHint?: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}> = ({ id, title, icon, summaryValue, summaryHint, open, onToggle, children }) => (
  <section className="rounded-[24px] dp-glass-regular overflow-hidden">
    <button
      type="button"
      aria-expanded={open}
      aria-controls={`report-section-${id}`}
      onClick={onToggle}
      className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-white/25 dark:hover:bg-white/5 transition-colors"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        {icon}
        <h3 className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100 truncate">{title}</h3>
      </div>
      <div className="flex items-center gap-3 shrink-0">
        <div className="text-right tabular-nums">
          <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">{summaryValue}</p>
          {summaryHint && (
            <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400">{summaryHint}</p>
          )}
        </div>
        {open ? (
          <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
        ) : (
          <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
        )}
      </div>
    </button>
    {open && (
      <div
        id={`report-section-${id}`}
        className="px-4 pb-4 pt-2 border-t border-slate-200/50 dark:border-white/10"
      >
        {children}
      </div>
    )}
  </section>
);

const SummaryLine: React.FC<{ label: string; value: string; muted?: boolean }> = ({
  label,
  value,
  muted,
}) => (
  <div className="px-3.5 py-2 dp-surface-row flex items-center justify-between gap-3">
    <span className={muted ? 'text-slate-500 dark:text-slate-400' : 'text-[#0A1C3F] dark:text-slate-100 font-medium'}>
      {label}
    </span>
    <span className="font-bold tabular-nums text-[#0A1C3F] dark:text-slate-100 shrink-0">{value}</span>
  </div>
);

// --- Compact Dependency-Free SVG Charts & Breakdown Helpers ---

const RevenueExpensesChart: React.FC<{ trend: ReportTrendPoint[] }> = ({ trend }) => {
  const hasData = trend.some((p) => p.revenueMinor > 0 || p.expensesMinor > 0);
  const maxVal = Math.max(1, ...trend.flatMap((p) => [p.revenueMinor, p.expensesMinor]));
  const visible = trend.length > 31 ? trend.slice(trend.length - 31) : trend;
  const barGroupWidth = visible.length > 0 ? 100 / visible.length : 100;
  const labelEvery = Math.max(1, Math.ceil(visible.length / 7));

  return (
    <div className="rounded-2xl border border-slate-200/70 dark:border-white/10 dp-surface-row p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-bold text-[#0A1C3F] dark:text-slate-100">Revenue vs Business Expenses</h4>
        <div className="flex items-center gap-3 text-[0.6875rem] text-slate-600 dark:text-slate-300">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-[#0D9488]" />
            Revenue
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-[#FF6B00]" />
            Business Exp
          </span>
        </div>
      </div>

      {!hasData ? (
        <p className="text-xs text-slate-500 py-5 text-center">No revenue or business expense activity in this period.</p>
      ) : (
        <div className="w-full">
          <svg
            viewBox="0 0 100 42"
            className="w-full h-32 sm:h-36 overflow-visible"
            role="img"
            aria-label="Revenue versus business expenses chart"
          >
            <line x1="0" y1="34" x2="100" y2="34" stroke="currentColor" strokeOpacity="0.18" strokeWidth="0.4" />
            {visible.map((point, idx) => {
              const x0 = idx * barGroupWidth;
              const bw = Math.max(0.5, barGroupWidth * 0.34);
              const gap = barGroupWidth * 0.08;
              const revH = (point.revenueMinor / maxVal) * 30;
              const expH = (point.expensesMinor / maxVal) * 30;
              return (
                <g key={point.dateKey}>
                  <rect
                    x={x0 + gap}
                    y={34 - revH}
                    width={bw}
                    height={Math.max(revH > 0 ? 0.6 : 0, revH)}
                    rx="0.4"
                    fill="#0D9488"
                  >
                    <title>{`${point.label}: Revenue ${formatMoney(point.revenueMinor)}`}</title>
                  </rect>
                  <rect
                    x={x0 + gap + bw + gap * 0.5}
                    y={34 - expH}
                    width={bw}
                    height={Math.max(expH > 0 ? 0.6 : 0, expH)}
                    rx="0.4"
                    fill="#FF6B00"
                  >
                    <title>{`${point.label}: Business Expenses ${formatMoney(point.expensesMinor)}`}</title>
                  </rect>
                  {(idx % labelEvery === 0 || idx === visible.length - 1) && (
                    <text
                      x={x0 + barGroupWidth / 2}
                      y="39.5"
                      fontSize="2.7"
                      textAnchor="middle"
                      fill="currentColor"
                      opacity="0.65"
                    >
                      {point.label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
};

const HorizontalBars: React.FC<{
  rows: { label: string; valueMinor: number }[];
  totalMinor: number;
  barColorClass: string;
}> = ({ rows, totalMinor, barColorClass }) => {
  const safeTotal = Math.max(1, totalMinor);
  return (
    <div className="space-y-2">
      {rows.map((r) => {
        const pct = totalMinor > 0 ? Math.round((r.valueMinor / safeTotal) * 100) : 0;
        return (
          <div key={r.label} className="space-y-1">
            <div className="flex items-center justify-between text-xs gap-2">
              <span className="font-semibold text-[#0A1C3F] dark:text-slate-100 truncate">{r.label}</span>
              <span className="tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                {formatMoney(r.valueMinor)} ({pct}%)
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-slate-200 dark:bg-white/15 overflow-hidden">
              <div className={`h-full rounded-full ${barColorClass}`} style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
};

const DeltaChip: React.FC<{ deltaMinor: number; invert?: boolean }> = ({ deltaMinor, invert = false }) => {
  if (deltaMinor === 0) {
    return <span className="text-[0.625rem] text-slate-500 dark:text-slate-400">Same as prev</span>;
  }
  const positive = deltaMinor > 0;
  const isGood = invert ? !positive : positive;
  return (
    <span
      className={`inline-flex items-center gap-0.5 text-[0.625rem] font-semibold tabular-nums ${
        isGood ? 'text-[#0D9488] dark:text-teal-300' : 'text-red-700 dark:text-red-300'
      }`}
    >
      {positive ? <TrendingUp className="w-2.5 h-2.5" /> : <TrendingDown className="w-2.5 h-2.5" />}
      {positive ? '+' : '−'}
      {formatMoney(Math.abs(deltaMinor))} vs prev
    </span>
  );
};

const MetricCard: React.FC<{
  label: string;
  value: string;
  hint?: string;
  deltaMinor?: number;
  invertDelta?: boolean;
  muted?: boolean;
  emphasis?: boolean;
  accent?: 'teal' | 'amber' | 'red';
}> = ({ label, value, hint, deltaMinor, invertDelta, muted, emphasis, accent }) => {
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
    <div className={`rounded-2xl p-3 ${emphasis ? 'dp-metric-card-emphasis' : 'dp-metric-card'}`}>
      <p className="text-[0.6875rem] font-semibold text-slate-600 dark:text-slate-300 break-words leading-snug">
        {label}
      </p>
      <p className={`text-sm font-bold tabular-nums mt-0.5 break-words ${colorClass}`}>{value}</p>
      {hint && <p className="text-[0.625rem] text-slate-500 dark:text-slate-400 mt-0.5 break-words">{hint}</p>}
      {deltaMinor !== undefined && (
        <div className="mt-1">
          <DeltaChip deltaMinor={deltaMinor} invert={invertDelta} />
        </div>
      )}
    </div>
  );
};
