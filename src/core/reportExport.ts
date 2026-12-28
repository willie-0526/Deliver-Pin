/**
 * Lightweight Report Export Helpers (Zero External Dependencies)
 *  - Excel (.xls SpreadsheetML XML) multi-sheet workbook with numeric cells & formula sanitization
 *  - RFC-4180 UTF-8 CSV using existing src/core/csv.ts helpers
 *  - Print-to-PDF via hidden same-origin iframe (avoids window.open popups in sandboxed iframes/WebView)
 */

import { buildCsvString, triggerCsvDownload } from './csv';
import { formatNairobiDateTime, getExpenseTransactionDate, getOrderTransactionDate, getSaleTransactionDate } from './datePeriods';
import { computeSaleProfitBreakdown, type BusinessReportsBundle, type FinancialLedgerEntry } from './financials';
import { formatMoney, fromMinorUnits } from './money';

function escapeXml(raw: unknown): string {
  const str = raw === null || raw === undefined ? '' : String(raw);
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return neutralized
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeHtml(raw: unknown): string {
  const str = raw === null || raw === undefined ? '' : String(raw);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeSheetName(name: string): string {
  return name.replace(/[\\/?*[\]:]/g, '').slice(0, 31) || 'Sheet';
}

export interface ExcelSheetData {
  name: string;
  headers: string[];
  rows: (string | number | null | undefined)[][];
}

/**
 * Generates an Excel 2003 SpreadsheetML (.xls) XML workbook containing one or more worksheets.
 * Opens natively in Microsoft Excel, Google Sheets, and LibreOffice Calc without extra npm packages.
 */
export function buildExcelWorkbookXml(sheets: ExcelSheetData[]): string {
  const worksheetsXml = sheets
    .map((sheet) => {
      const headerCells = sheet.headers
        .map((h) => `<Cell ss:StyleID="hdr"><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`)
        .join('');
      const dataRows = sheet.rows
        .map((row) => {
          const cells = row
            .map((cell) => {
              if (cell === null || cell === undefined || cell === '') {
                return `<Cell><Data ss:Type="String"></Data></Cell>`;
              }
              if (typeof cell === 'number' && Number.isFinite(cell)) {
                return `<Cell><Data ss:Type="Number">${cell}</Data></Cell>`;
              }
              return `<Cell><Data ss:Type="String">${escapeXml(cell)}</Data></Cell>`;
            })
            .join('');
          return `<Row>${cells}</Row>`;
        })
        .join('');
      return `<Worksheet ss:Name="${escapeXml(sanitizeSheetName(sheet.name))}"><Table><Row>${headerCells}</Row>${dataRows}</Table></Worksheet>`;
    })
    .join('');

  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<?mso-application progid="Excel.Sheet"?>` +
    `<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" ` +
    `xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">` +
    `<Styles>` +
    `<Style ss:ID="hdr"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#0A1C3F" ss:Pattern="Solid"/></Style>` +
    `</Styles>` +
    worksheetsXml +
    `</Workbook>`
  );
}

export function triggerExcelDownload(fileName: string, sheets: ExcelSheetData[]): void {
  const xml = buildExcelWorkbookXml(sheets);
  const blob = new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName.endsWith('.xls') ? fileName : `${fileName}.xls`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function buildReportExcelSheets(bundle: BusinessReportsBundle): ExcelSheetData[] {
  const {
    current,
    period,
    periodSales,
    byProduct,
    byCategory,
    byStaff,
    ordersReport,
    periodBusinessExpenses,
    periodPersonalExpenses,
  } = bundle;

  const summarySheet: ExcelSheetData = {
    name: 'Business Summary',
    headers: ['Section', 'Metric', 'Amount (KES)', 'Notes'],
    rows: [
      ['Period', 'Date Range (Africa/Nairobi)', `${period.startDateKey} to ${period.endDateKey}`, period.label],
      ['Sales', 'Gross Sales', fromMinorUnits(current.grossSalesMinor), `${current.saleCount} completed sale(s)`],
      ['Sales', 'Discounts', fromMinorUnits(current.discountsMinor), 'Line + sale discounts'],
      ['Sales', 'Net Sales Revenue', fromMinorUnits(current.netSalesMinor), 'Gross - Discounts'],
      ['Profitability', 'Confirmed COGS', fromMinorUnits(current.cogsKnownMinor), current.hasMissingCostData ? `${current.missingCostLineCount} item(s) missing cost` : 'Complete historical costs'],
      ['Profitability', 'Confirmed Gross Profit', fromMinorUnits(current.grossProfitOnKnownCostMinor), 'Costed items only (revenue - COGS)'],
      ['Profitability', 'Business Expenses', fromMinorUnits(current.expensesMinor), `${current.expenseCount} business expense(s)`],
      ['Profitability', 'Net Business Profit (GP - Business Exp)', fromMinorUnits(current.operatingProfitOnKnownCostMinor), 'Excludes personal expenses & stock purchases'],
      ['Separate Outflows', 'Personal Expenses', fromMinorUnits(current.personalExpensesMinor), `${current.personalExpenseCount} personal entry(s) — NOT in business profit`],
      ['Separate Outflows', 'Inventory Purchases', fromMinorUnits(current.inventoryPurchasesMinor), `${current.inventoryPurchaseCount} purchase(s) — NOT in operating expenses`],
      ['Cash Flow', 'Total Cash In (Sales + Advances)', fromMinorUnits(current.cashInTotalMinor), 'Sales collections + open order advances'],
      ['Cash Flow', 'Total Cash Out', fromMinorUnits(current.cashOutTotalMinor), 'Business + personal + stock purchases + refunds'],
      ['Cash Flow', 'Net Cash Flow', fromMinorUnits(current.netCashFlowMinor), 'Cash In - Cash Out'],
      ['Cash Flow', 'Amount Collected (Sales)', fromMinorUnits(current.cashCollectedTotalMinor), 'Net of refunds; capped at sale total'],
      ['Cash Flow', 'Collected - Cash', fromMinorUnits(current.collectedCashMinor), ''],
      ['Cash Flow', 'Collected - M-Pesa', fromMinorUnits(current.collectedMpesaMinor), 'Manual records'],
      ['Cash Flow', 'Collected - Bank Transfer', fromMinorUnits(current.collectedBankMinor), 'Manual records'],
      ['Cash Flow', 'Collected - Other', fromMinorUnits(current.collectedOtherMinor), ''],
      ['Cash Flow', 'Refunds', fromMinorUnits(current.refundsMinor), 'Deducted from collections'],
      ['Cash Flow', 'Outstanding Customer Balances', fromMinorUnits(current.receivablesMinor), 'Unpaid credit on sales'],
      ['Orders', 'Customer Advances (Open Orders)', fromMinorUnits(current.orderAdvancesCollectedMinor), 'NOT counted as sales revenue'],
      ['Orders', 'Open Order Value', fromMinorUnits(current.unconvertedOrderValueMinor), `${current.unconvertedOrderCount} unconverted order(s)`],
      ['Inventory', 'Inventory Value (At Cost)', fromMinorUnits(current.inventoryValueMinor), `${current.trackedProductCount} tracked product(s)`],
    ],
  };

  const salesSheet: ExcelSheetData = {
    name: 'Sales',
    headers: ['Sale #', 'Date (EAT)', 'Customer', 'Items', 'Revenue (KES)', 'COGS (KES)', 'Gross Profit (KES)', 'Cost Status', 'Paid (KES)', 'Balance (KES)', 'Method', 'Status'],
    rows: periodSales.map((s) => {
      const bd = computeSaleProfitBreakdown(s);
      const bal = Math.max(0, s.totalMinor - s.amountPaidMinor);
      return [
        s.saleNumber,
        formatNairobiDateTime(getSaleTransactionDate(s)),
        s.customerName || 'Walk-in customer',
        s.items.length,
        fromMinorUnits(s.totalMinor),
        bd.hasMissingCost ? null : fromMinorUnits(bd.confirmedCogsMinor),
        bd.hasMissingCost ? null : fromMinorUnits(bd.confirmedGrossProfitMinor),
        bd.hasMissingCost ? `Missing (${bd.missingCostItemCount})` : bd.adjustedItemCount > 0 ? 'Adjusted' : 'Complete',
        fromMinorUnits(s.amountPaidMinor),
        fromMinorUnits(bal),
        s.paymentMethod,
        s.paymentStatus,
      ];
    }),
  };

  const productsSheet: ExcelSheetData = {
    name: 'By Product',
    headers: ['Product', 'SKU', 'Qty Sold', 'Revenue (KES)', 'COGS (KES)', 'Gross Profit (KES)', 'Cost Complete'],
    rows: byProduct.map((p) => [
      p.name,
      p.sku || '',
      p.quantitySold,
      fromMinorUnits(p.revenueMinor),
      p.cogsMinor === null ? null : fromMinorUnits(p.cogsMinor),
      p.grossProfitMinor === null ? null : fromMinorUnits(p.grossProfitMinor),
      p.hasMissingCost ? 'No - missing cost' : 'Yes',
    ]),
  };

  const categoriesSheet: ExcelSheetData = {
    name: 'By Category',
    headers: ['Category', 'Qty Sold', 'Revenue (KES)', 'Gross Profit (KES)', 'Cost Complete'],
    rows: byCategory.map((c) => [
      c.category,
      c.quantitySold,
      fromMinorUnits(c.revenueMinor),
      c.grossProfitMinor === null ? null : fromMinorUnits(c.grossProfitMinor),
      c.hasMissingCost ? 'No - missing cost' : 'Yes',
    ]),
  };

  const staffSheet: ExcelSheetData = {
    name: 'By Staff',
    headers: ['Staff Member', 'Sales Count', 'Revenue (KES)', 'Collected (KES)'],
    rows: byStaff.map((st) => [
      st.name,
      st.saleCount,
      fromMinorUnits(st.revenueMinor),
      fromMinorUnits(st.collectedMinor),
    ]),
  };

  const ordersSheet: ExcelSheetData = {
    name: 'Orders',
    headers: ['Order #', 'Date (EAT)', 'Customer', 'Status', 'Converted Sale #', 'Order Value (KES)', 'Advance Paid (KES)', 'Outstanding (KES)'],
    rows: ordersReport.orders.map((o) => {
      const paid = o.amountPaidMinor ?? 0;
      const bal = o.status === 'cancelled' ? 0 : Math.max(0, o.totalMinor - paid);
      return [
        o.orderNumber,
        formatNairobiDateTime(getOrderTransactionDate(o)),
        o.customerName,
        o.status,
        o.saleNumber || '',
        fromMinorUnits(o.totalMinor),
        fromMinorUnits(paid),
        fromMinorUnits(bal),
      ];
    }),
  };

  const allExpenses = [...periodBusinessExpenses, ...periodPersonalExpenses].sort(
    (a, b) => getExpenseTransactionDate(b) - getExpenseTransactionDate(a)
  );
  const expensesSheet: ExcelSheetData = {
    name: 'Expenses',
    headers: ['Date (EAT)', 'Scope', 'Name', 'Category', 'Supplier / Payee', 'Method', 'Reference', 'Amount (KES)'],
    rows: allExpenses.map((e) => [
      formatNairobiDateTime(getExpenseTransactionDate(e), { includeTime: false }),
      e.expenseScope === 'personal' ? 'Personal' : 'Business',
      e.name,
      e.category,
      e.supplier || '',
      e.paymentMethod,
      e.referenceNumber || '',
      fromMinorUnits(e.amountMinor),
    ]),
  };

  return [summarySheet, salesSheet, productsSheet, categoriesSheet, staffSheet, ordersSheet, expensesSheet];
}

export function exportReportsExcel(bundle: BusinessReportsBundle): void {
  const fileBase = `deliverpin-report-${bundle.period.startDateKey}-to-${bundle.period.endDateKey}`;
  triggerExcelDownload(`${fileBase}.xls`, buildReportExcelSheets(bundle));
}

export function exportReportsCsv(bundle: BusinessReportsBundle): void {
  const { current, period } = bundle;
  const headers = ['section', 'metric', 'amount_kes', 'notes'];
  const rows: Record<string, unknown>[] = [
    { section: 'Period', metric: 'Africa/Nairobi Range', amount_kes: '', notes: `${period.startDateKey} to ${period.endDateKey}` },
    { section: 'Profitability', metric: 'Gross Sales', amount_kes: fromMinorUnits(current.grossSalesMinor), notes: `${current.saleCount} sales` },
    { section: 'Profitability', metric: 'Discounts', amount_kes: fromMinorUnits(current.discountsMinor), notes: 'Line + sale discounts' },
    { section: 'Profitability', metric: 'Net Sales', amount_kes: fromMinorUnits(current.netSalesMinor), notes: 'Gross - Discounts' },
    {
      section: 'Profitability',
      metric: 'Confirmed COGS',
      amount_kes: fromMinorUnits(current.cogsKnownMinor),
      notes: current.hasMissingCostData ? `${current.missingCostLineCount} line(s) missing cost` : 'Complete cost data',
    },
    {
      section: 'Profitability',
      metric: 'Confirmed Gross Profit',
      amount_kes: fromMinorUnits(current.grossProfitOnKnownCostMinor),
      notes: 'Costed lines only (revenue - COGS)',
    },
    { section: 'Profitability', metric: 'Business Expenses', amount_kes: fromMinorUnits(current.expensesMinor), notes: `${current.expenseCount} business expenses` },
    { section: 'Separate Outflows', metric: 'Personal Expenses', amount_kes: fromMinorUnits(current.personalExpensesMinor), notes: `${current.personalExpenseCount} personal — NOT in business profit` },
    { section: 'Separate Outflows', metric: 'Inventory Purchases', amount_kes: fromMinorUnits(current.inventoryPurchasesMinor), notes: `${current.inventoryPurchaseCount} purchase(s) — NOT in operating expenses` },
    {
      section: 'Profitability',
      metric: 'Net Business Profit (Confirmed GP - Business Exp)',
      amount_kes: fromMinorUnits(current.operatingProfitOnKnownCostMinor),
      notes: current.hasMissingCostData ? 'Excludes uncosted sales items' : 'Complete cost data',
    },
    { section: 'Cash Flow', metric: 'Total Cash In', amount_kes: fromMinorUnits(current.cashInTotalMinor), notes: 'Sales collections + open order advances' },
    { section: 'Cash Flow', metric: 'Total Cash Out', amount_kes: fromMinorUnits(current.cashOutTotalMinor), notes: 'Business + personal + inventory purchases + refunds' },
    { section: 'Cash Flow', metric: 'Net Cash Flow', amount_kes: fromMinorUnits(current.netCashFlowMinor), notes: 'Cash In - Cash Out' },
    { section: 'Cash Flow', metric: 'Amount Collected (Sales)', amount_kes: fromMinorUnits(current.cashCollectedTotalMinor), notes: 'Net of refunds; capped at sale total' },
    { section: 'Cash Flow', metric: 'Cash Collected (Sales)', amount_kes: fromMinorUnits(current.collectedCashMinor), notes: '' },
    { section: 'Cash Flow', metric: 'M-Pesa Collected (Sales)', amount_kes: fromMinorUnits(current.collectedMpesaMinor), notes: 'Manual records' },
    { section: 'Cash Flow', metric: 'Bank Transfer Collected (Sales)', amount_kes: fromMinorUnits(current.collectedBankMinor), notes: 'Manual records' },
    { section: 'Cash Flow', metric: 'Other Collected (Sales)', amount_kes: fromMinorUnits(current.collectedOtherMinor), notes: '' },
    { section: 'Cash Flow', metric: 'Refunds (Sales)', amount_kes: fromMinorUnits(current.refundsMinor), notes: 'Deducted from collected totals' },
    { section: 'Cash Flow', metric: 'Outstanding Balances (Sales)', amount_kes: fromMinorUnits(current.receivablesMinor), notes: 'Owed by customers' },
    { section: 'Customer Advances', metric: 'Open Order Advances', amount_kes: fromMinorUnits(current.orderAdvancesCollectedMinor), notes: 'NOT counted as sales revenue' },
    { section: 'Customer Advances', metric: 'Open Order Value', amount_kes: fromMinorUnits(current.unconvertedOrderValueMinor), notes: `${current.unconvertedOrderCount} unconverted order(s)` },
    ...current.expensesByCategory.map((c) => ({
      section: 'Business Expenses by Category',
      metric: c.category,
      amount_kes: fromMinorUnits(c.amountMinor),
      notes: '',
    })),
    ...current.personalExpensesByCategory.map((c) => ({
      section: 'Personal Expenses by Category',
      metric: c.category,
      amount_kes: fromMinorUnits(c.amountMinor),
      notes: 'Not deducted from business profit',
    })),
  ];
  const csv = buildCsvString(headers, rows);
  triggerCsvDownload(`deliverpin-report-${period.startDateKey}-to-${period.endDateKey}.csv`, csv);
}

export function exportLedgerCsv(entries: FinancialLedgerEntry[], periodLabel: string): void {
  const headers = ['date_eat', 'type', 'direction', 'category', 'party', 'reference', 'method', 'amount_kes', 'details'];
  const rows = entries.map((e) => ({
    date_eat: formatNairobiDateTime(e.timestamp),
    type: e.type,
    direction: e.direction,
    category: e.category,
    party: e.partyName,
    reference: e.reference,
    method: e.paymentMethod || '',
    amount_kes: fromMinorUnits(e.amountMinor),
    details: `${e.title} — ${e.subtitle}`,
  }));
  const slug = periodLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  triggerCsvDownload(`deliverpin-ledger-${slug || 'export'}.csv`, buildCsvString(headers, rows));
}

export function exportLedgerExcel(entries: FinancialLedgerEntry[], periodLabel: string): void {
  const sheet: ExcelSheetData = {
    name: 'Financial Records',
    headers: ['Date (EAT)', 'Type', 'Direction', 'Category', 'Party', 'Reference', 'Method', 'Amount (KES)', 'Title', 'Details'],
    rows: entries.map((e) => [
      formatNairobiDateTime(e.timestamp),
      e.type.replace('_', ' '),
      e.direction,
      e.category,
      e.partyName,
      e.reference,
      e.paymentMethod || '',
      fromMinorUnits(e.amountMinor),
      e.title,
      e.subtitle,
    ]),
  };
  const slug = periodLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  triggerExcelDownload(`deliverpin-ledger-${slug || 'export'}.xls`, [sheet]);
}

/**
 * Generates clean, print-ready HTML for PDF export via hidden iframe print dialog.
 */
export function buildPrintableReportHtml(bundle: BusinessReportsBundle, businessName: string): string {
  const { current, period, byProduct, ordersReport, periodExpenses } = bundle;
  const generatedAt = formatNairobiDateTime(Date.now());
  const topProducts = byProduct.slice(0, 15);
  const topExpenses = periodExpenses.slice(0, 20);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>DeliverPin Financial Report — ${escapeHtml(period.label)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0A1C3F; margin: 24px; font-size: 12px; line-height: 1.4; }
  h1 { font-size: 20px; margin: 0 0 4px 0; }
  h2 { font-size: 13px; margin: 18px 0 6px 0; padding-bottom: 4px; border-bottom: 2px solid #0A1C3F; text-transform: uppercase; letter-spacing: 0.04em; }
  .meta { color: #475569; font-size: 11px; margin-bottom: 14px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 12px; }
  .card { border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px 10px; }
  .card .lbl { font-size: 10px; color: #64748b; text-transform: uppercase; font-weight: 600; }
  .card .val { font-size: 14px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }
  .warn { background: #fffbeb; border: 1px solid #fcd34d; color: #92400e; padding: 8px 10px; border-radius: 8px; font-size: 11px; margin: 10px 0; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; font-size: 11px; }
  th, td { border-bottom: 1px solid #e2e8f0; padding: 5px 6px; text-align: left; }
  th { background: #f1f5f9; font-weight: 700; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  @media print { body { margin: 10mm; } }
</style>
</head>
<body>
  <h1>${escapeHtml(businessName)} — Financial Report</h1>
  <div class="meta">Period: <strong>${escapeHtml(period.label)}</strong> (${escapeHtml(period.startDateKey)} to ${escapeHtml(period.endDateKey)}, Africa/Nairobi) · Generated: ${escapeHtml(generatedAt)} EAT</div>

  <div class="grid">
    <div class="card"><div class="lbl">Sales Revenue (Net)</div><div class="val">${escapeHtml(formatMoney(current.netSalesMinor))}</div></div>
    <div class="card"><div class="lbl">Confirmed COGS</div><div class="val">${escapeHtml(formatMoney(current.cogsKnownMinor))}</div></div>
    <div class="card"><div class="lbl">Confirmed Gross Profit</div><div class="val">${escapeHtml(formatMoney(current.grossProfitOnKnownCostMinor))}</div></div>
    <div class="card"><div class="lbl">Operating Expenses</div><div class="val">${escapeHtml(formatMoney(current.expensesMinor))}</div></div>
    <div class="card"><div class="lbl">Net Profit (GP − Exp)</div><div class="val">${escapeHtml(formatMoney(current.operatingProfitOnKnownCostMinor))}</div></div>
    <div class="card"><div class="lbl">Amount Collected (Sales)</div><div class="val">${escapeHtml(formatMoney(current.cashCollectedTotalMinor))}</div></div>
  </div>

  ${
    current.hasMissingCostData
      ? `<div class="warn"><strong>Incomplete Historical Cost Data:</strong> ${current.missingCostSaleCount} sale(s) (${current.missingCostLineCount} item(s), ${escapeHtml(formatMoney(current.missingCostRevenueMinor))} revenue) are missing historical unit costs and are excluded from confirmed gross profit totals.</div>`
      : ''
  }

  <h2>Cash Flow &amp; Orders Summary</h2>
  <table>
    <tbody>
      <tr><td>Cash collected (sales)</td><td class="num">${escapeHtml(formatMoney(current.collectedCashMinor))}</td></tr>
      <tr><td>M-Pesa collected (sales, manual)</td><td class="num">${escapeHtml(formatMoney(current.collectedMpesaMinor))}</td></tr>
      <tr><td>Bank transfer collected (sales)</td><td class="num">${escapeHtml(formatMoney(current.collectedBankMinor))}</td></tr>
      <tr><td>Refunds deducted (sales)</td><td class="num">${escapeHtml(formatMoney(current.refundsMinor))}</td></tr>
      <tr><td>Business expenses (operating)</td><td class="num">${escapeHtml(formatMoney(current.expensesMinor))}</td></tr>
      <tr><td>Personal expenses (excluded from business profit)</td><td class="num">${escapeHtml(formatMoney(current.personalExpensesMinor))}</td></tr>
      <tr><td>Inventory purchases (excluded from operating expenses)</td><td class="num">${escapeHtml(formatMoney(current.inventoryPurchasesMinor))}</td></tr>
      <tr><td>Net cash flow (Cash In − Cash Out)</td><td class="num">${escapeHtml(formatMoney(current.netCashFlowMinor))}</td></tr>
      <tr><td>Outstanding customer balances (sales)</td><td class="num">${escapeHtml(formatMoney(current.receivablesMinor))}</td></tr>
      <tr><td>Orders received (${ordersReport.receivedCount}) / Fulfilled (${ordersReport.fulfilledCount}) / Cancelled (${ordersReport.cancelledCount})</td><td class="num">${escapeHtml(formatMoney(ordersReport.receivedValueMinor))}</td></tr>
      <tr><td>Customer advances on open orders (NOT revenue)</td><td class="num">${escapeHtml(formatMoney(current.orderAdvancesCollectedMinor))}</td></tr>
    </tbody>
  </table>

  ${
    topProducts.length > 0
      ? `<h2>Sales by Product (Top ${topProducts.length})</h2>
  <table>
    <thead><tr><th>Product</th><th class="num">Qty</th><th class="num">Revenue</th><th class="num">COGS</th><th class="num">Gross Profit</th></tr></thead>
    <tbody>${topProducts
      .map(
        (p) => `<tr><td>${escapeHtml(p.name)}</td><td class="num">${p.quantitySold}</td><td class="num">${escapeHtml(formatMoney(p.revenueMinor))}</td><td class="num">${p.cogsMinor === null ? 'Missing' : escapeHtml(formatMoney(p.cogsMinor))}</td><td class="num">${p.grossProfitMinor === null ? 'Missing' : escapeHtml(formatMoney(p.grossProfitMinor))}</td></tr>`
      )
      .join('')}</tbody>
  </table>`
      : ''
  }

  ${
    topExpenses.length > 0
      ? `<h2>Expenses (${periodExpenses.length})</h2>
  <table>
    <thead><tr><th>Date</th><th>Expense</th><th>Category</th><th class="num">Amount</th></tr></thead>
    <tbody>${topExpenses
      .map(
        (e) => `<tr><td>${escapeHtml(formatNairobiDateTime(getExpenseTransactionDate(e), { includeTime: false }))}</td><td>${escapeHtml(e.name)}</td><td>${escapeHtml(e.category)}</td><td class="num">${escapeHtml(formatMoney(e.amountMinor))}</td></tr>`
      )
      .join('')}</tbody>
  </table>`
      : ''
  }
</body>
</html>`;
}

export function exportReportsPdfPrint(bundle: BusinessReportsBundle, businessName: string): boolean {
  if (typeof document === 'undefined') return false;
  const html = buildPrintableReportHtml(bundle, businessName);
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  const win = iframe.contentWindow;
  if (!win) {
    document.body.removeChild(iframe);
    return false;
  }

  win.document.open();
  win.document.write(html);
  win.document.close();

  const cleanup = () => {
    window.setTimeout(() => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    }, 1000);
  };
  win.onafterprint = cleanup;
  window.setTimeout(() => {
    try {
      win.focus();
      win.print();
    } catch {
      // Print unavailable in some sandboxed environments
    } finally {
      cleanup();
    }
  }, 150);
  return true;
}
