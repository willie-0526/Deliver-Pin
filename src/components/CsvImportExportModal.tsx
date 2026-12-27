import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  History,
  Upload,
} from 'lucide-react';
import { useApp } from '../core/AppContext';
import {
  buildCsvString,
  getCsvTemplate,
  MAX_CSV_BYTES,
  parseCsvText,
  triggerCsvDownload,
  validateCustomerCsvRows,
  validateHistoricalSalesCsvRows,
  validateProductCsvRows,
  type CsvValidationIssue,
} from '../core/csv';
import { formatMoney } from '../core/money';
import type { CsvImportEntityType, Customer, Product, Sale } from '../core/types';
import { generateId } from '../core/validation';
import { GlassSelect } from './GlassSelect';
import { ModalSheet } from './ModalSheet';

interface CsvImportExportModalProps {
  open: boolean;
  onClose: () => void;
  defaultEntity?: CsvImportEntityType;
}

export const CsvImportExportModal: React.FC<CsvImportExportModalProps> = ({
  open,
  onClose,
  defaultEntity = 'products',
}) => {
  const {
    workspaceId,
    user,
    products,
    customers,
    sales,
    csvImports,
    saveProduct,
    saveCustomer,
    saveSale,
    saveCsvImportRecord,
  } = useApp();

  const [tab, setTab] = useState<'import' | 'export' | 'history'>('import');
  const [entityType, setEntityType] = useState<CsvImportEntityType>(defaultEntity);
  const [fileName, setFileName] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);
  const [issues, setIssues] = useState<CsvValidationIssue[]>([]);
  const [totalRows, setTotalRows] = useState(0);

  const [stagedProducts, setStagedProducts] = useState<Product[]>([]);
  const [stagedCustomers, setStagedCustomers] = useState<Customer[]>([]);
  const [stagedSales, setStagedSales] = useState<Sale[]>([]);
  const [skippedCount, setSkippedCount] = useState(0);
  const [missingCostCount, setMissingCostCount] = useState(0);

  const [importing, setImporting] = useState(false);
  const [report, setReport] = useState<{
    importedCount: number;
    skippedCount: number;
    errorCount: number;
    missingCostCount: number;
    fileName: string;
  } | null>(null);

  const errorIssues = useMemo(() => issues.filter((i) => i.severity === 'error'), [issues]);
  const warningIssues = useMemo(() => issues.filter((i) => i.severity === 'warning'), [issues]);

  const resetPreview = () => {
    setFileName('');
    setParseError(null);
    setIssues([]);
    setTotalRows(0);
    setStagedProducts([]);
    setStagedCustomers([]);
    setStagedSales([]);
    setSkippedCount(0);
    setMissingCostCount(0);
    setReport(null);
  };

  const handleDownloadTemplate = () => {
    const tpl = getCsvTemplate(entityType);
    triggerCsvDownload(tpl.fileName, tpl.content);
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    resetPreview();
    if (file.size > MAX_CSV_BYTES) {
      setParseError('File exceeds the 2 MB CSV safety limit. Please split it into smaller batches.');
      return;
    }
    setFileName(file.name);
    try {
      const text = await file.text();
      const parsed = parseCsvText(text);
      if (parsed.error) {
        setParseError(parsed.error);
        return;
      }
      setTotalRows(parsed.rows.length);
      const actorUid = user?.uid || 'local';

      if (entityType === 'products') {
        const res = validateProductCsvRows(parsed.rows, products, workspaceId, actorUid);
        setStagedProducts(res.validProducts);
        setSkippedCount(res.duplicateSkusOrNames.length);
        setIssues(res.issues);
      } else if (entityType === 'customers') {
        const res = validateCustomerCsvRows(parsed.rows, customers, workspaceId, actorUid);
        setStagedCustomers(res.validCustomers);
        setSkippedCount(res.duplicates.length);
        setIssues(res.issues);
      } else {
        const res = validateHistoricalSalesCsvRows(
          parsed.rows,
          sales,
          products,
          customers,
          workspaceId,
          actorUid
        );
        setStagedSales(res.validSales);
        setSkippedCount(res.duplicates.length);
        setMissingCostCount(res.missingCostSaleCount);
        setIssues(res.issues);
      }
    } catch {
      setParseError('Could not read the selected file. Ensure it is a valid UTF-8 CSV file.');
    }
  };

  const readyCount =
    entityType === 'products'
      ? stagedProducts.length
      : entityType === 'customers'
        ? stagedCustomers.length
        : stagedSales.length;

  const handleConfirmImport = async () => {
    if (readyCount === 0) return;
    setImporting(true);
    setParseError(null);
    let importedCount = 0;
    try {
      if (entityType === 'products') {
        for (const p of stagedProducts) {
          await saveProduct(p);
          importedCount++;
        }
      } else if (entityType === 'customers') {
        for (const c of stagedCustomers) {
          await saveCustomer(c);
          importedCount++;
        }
      } else {
        for (const s of stagedSales) {
          await saveSale(s, 0);
          importedCount++;
        }
      }

      const status =
        errorIssues.length > 0 || skippedCount > 0 ? 'partial' : 'completed';
      await saveCsvImportRecord({
        id: generateId('csv'),
        businessId: workspaceId,
        entityType,
        fileName: fileName || `${entityType}.csv`,
        totalRows,
        importedCount,
        skippedCount,
        errorCount: errorIssues.length,
        missingCostCount: entityType === 'historical_sales' ? missingCostCount : undefined,
        status,
        summaryNotes: `Imported ${importedCount}, skipped ${skippedCount}, errors ${errorIssues.length}.`,
        importedByUid: user?.uid || 'local',
        importedByName: user?.displayName || user?.email || 'Local User',
        timestamp: Date.now(),
        updatedAt: Date.now(),
      });

      setReport({
        importedCount,
        skippedCount,
        errorCount: errorIssues.length,
        missingCostCount,
        fileName: fileName || `${entityType}.csv`,
      });
      setStagedProducts([]);
      setStagedCustomers([]);
      setStagedSales([]);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Import stopped before finishing.');
    } finally {
      setImporting(false);
    }
  };

  const handleExport = (target: CsvImportEntityType) => {
    if (target === 'products') {
      const headers = [
        'name',
        'sku',
        'barcode',
        'category',
        'unit',
        'selling_price_kes',
        'purchase_cost_kes',
        'stock_quantity',
        'reorder_threshold',
        'supplier',
        'description',
      ];
      const rows = products.map((p) => ({
        name: p.name,
        sku: p.sku,
        barcode: p.barcode || '',
        category: p.category,
        unit: p.unit,
        selling_price_kes: (p.sellingPriceMinor / 100).toFixed(2),
        purchase_cost_kes: p.costPriceMinor !== null ? (p.costPriceMinor / 100).toFixed(2) : '',
        stock_quantity: p.stockQuantity ?? '',
        reorder_threshold: p.reorderThreshold ?? '',
        supplier: p.supplier || '',
        description: p.description,
      }));
      triggerCsvDownload('deliverpin_products_export.csv', buildCsvString(headers, rows));
      return;
    }
    if (target === 'customers') {
      const headers = [
        'name',
        'business_name',
        'phone',
        'alternative_phone',
        'email',
        'category',
        'neighbourhood',
        'physical_address',
        'landmark',
        'has_pin',
        'latitude',
        'longitude',
        'outstanding_balance_kes',
      ];
      const rows = customers.map((c) => ({
        name: c.name,
        business_name: c.businessName,
        phone: c.phone,
        alternative_phone: c.alternativePhone,
        email: c.email,
        category: c.category,
        neighbourhood: c.neighbourhood,
        physical_address: c.physicalAddress,
        landmark: c.landmark,
        has_pin: c.hasPin ? 'yes' : 'no',
        latitude: c.latitude ?? '',
        longitude: c.longitude ?? '',
        outstanding_balance_kes: (c.outstandingBalanceMinor / 100).toFixed(2),
      }));
      triggerCsvDownload('deliverpin_customers_export.csv', buildCsvString(headers, rows));
      return;
    }
    const headers = [
      'sale_reference',
      'sale_date',
      'customer_name',
      'item_name',
      'sku',
      'quantity',
      'unit',
      'unit_price_kes',
      'unit_cost_kes',
      'line_discount_kes',
      'line_total_kes',
      'sale_discount_kes',
      'sale_total_kes',
      'amount_paid_kes',
      'payment_status',
      'payment_method',
      'source',
    ];
    const rows: Record<string, unknown>[] = [];
    for (const s of sales) {
      const dateStr = new Date(s.createdAt).toISOString().slice(0, 10);
      for (const item of s.items) {
        rows.push({
          sale_reference: s.saleNumber,
          sale_date: dateStr,
          customer_name: s.customerName,
          item_name: item.name,
          sku: item.sku || '',
          quantity: item.quantity,
          unit: item.unit,
          unit_price_kes: (item.unitPriceMinor / 100).toFixed(2),
          unit_cost_kes:
            typeof item.unitCostMinorSnapshot === 'number'
              ? (item.unitCostMinorSnapshot / 100).toFixed(2)
              : '',
          line_discount_kes: ((item.discountMinor || 0) / 100).toFixed(2),
          line_total_kes: (item.lineTotalMinor / 100).toFixed(2),
          sale_discount_kes: (s.discountMinor / 100).toFixed(2),
          sale_total_kes: (s.totalMinor / 100).toFixed(2),
          amount_paid_kes: (s.amountPaidMinor / 100).toFixed(2),
          payment_status: s.paymentStatus,
          payment_method: s.paymentMethod,
          source: s.source || 'standard',
        });
      }
    }
    triggerCsvDownload('deliverpin_sales_export.csv', buildCsvString(headers, rows));
  };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Bulk CSV Import & Export"
      subtitle="Formula-safe UTF-8 CSV tools with duplicate detection and validation preview"
      size="lg"
    >
      <div className="space-y-4">
        <div className="inline-flex rounded-full dp-glass-regular p-1 gap-1">
          {([
            { id: 'import', label: 'Import CSV' },
            { id: 'export', label: 'Export CSV' },
            { id: 'history', label: `History (${csvImports.length})` },
          ] as const).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`min-h-[34px] px-4 rounded-full text-xs font-semibold transition-all ${
                tab === t.id ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'import' && (
          <div className="space-y-4">
            <div className="grid sm:grid-cols-2 gap-3 items-end">
              <div>
                <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">
                  Data type to import
                </label>
                <GlassSelect
                  value={entityType}
                  onChange={(val) => {
                    setEntityType(val as CsvImportEntityType);
                    resetPreview();
                  }}
                  options={[
                    { value: 'products', label: 'Products & Opening Stock' },
                    { value: 'customers', label: 'Customers (no pins overwritten)' },
                    { value: 'historical_sales', label: 'Historical Sales (multi-line)' },
                  ]}
                  ariaLabel="CSV data type"
                />
              </div>
              <button
                type="button"
                onClick={handleDownloadTemplate}
                className="min-h-[42px] px-4 rounded-full dp-glass-control text-xs font-semibold inline-flex items-center justify-center gap-2"
              >
                <Download className="w-4 h-4" />
                Download CSV Template
              </button>
            </div>

            <label className="flex flex-col items-center justify-center gap-2 rounded-[22px] border border-dashed border-slate-300 dp-glass-clear px-5 py-6 cursor-pointer text-center hover:border-[#FF6B00] transition-colors">
              <Upload className="w-6 h-6 text-[#FF6B00]" />
              <div className="space-y-0.5">
                <p className="text-sm font-bold text-[#0A1C3F]">
                  {fileName || 'Choose UTF-8 CSV file (max 2 MB, 2,000 rows)'}
                </p>
                <p className="text-xs text-slate-500">
                  Quoted fields, multiline notes, and duplicate checks are handled automatically.
                </p>
              </div>
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={handleFileSelect}
                className="sr-only"
              />
            </label>

            {parseError && (
              <div className="rounded-2xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-700 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{parseError}</span>
              </div>
            )}

            {report && (
              <div className="rounded-2xl dp-glass-verified p-4 space-y-1 text-xs">
                <p className="font-bold text-[#0F766E] flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  Import complete — {report.fileName}
                </p>
                <p>
                  Imported: <strong>{report.importedCount}</strong> · Skipped duplicates:{' '}
                  <strong>{report.skippedCount}</strong> · Errors: <strong>{report.errorCount}</strong>
                  {report.missingCostCount > 0 && (
                    <>
                      {' '}· Flagged missing purchase cost: <strong>{report.missingCostCount}</strong>
                    </>
                  )}
                </p>
              </div>
            )}

            {!report && fileName && !parseError && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div className="rounded-xl dp-glass-regular p-2.5">
                    <p className="text-slate-500">Rows read</p>
                    <p className="font-bold text-[#0A1C3F] text-base tabular-nums">{totalRows}</p>
                  </div>
                  <div className="rounded-xl dp-glass-regular p-2.5">
                    <p className="text-slate-500">Ready to import</p>
                    <p className="font-bold text-[#0F766E] text-base tabular-nums">{readyCount}</p>
                  </div>
                  <div className="rounded-xl dp-glass-regular p-2.5">
                    <p className="text-slate-500">Duplicates skipped</p>
                    <p className="font-bold text-amber-700 text-base tabular-nums">{skippedCount}</p>
                  </div>
                  <div className="rounded-xl dp-glass-regular p-2.5">
                    <p className="text-slate-500">Validation errors</p>
                    <p className="font-bold text-red-700 text-base tabular-nums">{errorIssues.length}</p>
                  </div>
                </div>

                {missingCostCount > 0 && (
                  <div className="rounded-2xl dp-glass-amber px-3.5 py-2.5 text-xs flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <span>
                      <strong>{missingCostCount}</strong> historical sale(s) have blank purchase cost values.
                      DeliverPin will never invent profit figures — these sales will be clearly flagged in reports.
                    </span>
                  </div>
                )}

                {issues.length > 0 && (
                  <div className="rounded-2xl dp-glass-regular p-3 max-h-44 overflow-y-auto space-y-1.5 text-xs">
                    {issues.slice(0, 50).map((issue, idx) => (
                      <div key={idx} className="flex items-start gap-2">
                        <span
                          className={`px-1.5 py-0.5 rounded font-bold text-[0.625rem] uppercase shrink-0 ${
                            issue.severity === 'error'
                              ? 'bg-red-100 text-red-700'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          Row {issue.rowNumber}
                        </span>
                        <span className="text-slate-700">{issue.message}</span>
                      </div>
                    ))}
                    {issues.length > 50 && (
                      <p className="text-slate-500 italic">+{issues.length - 50} more notes…</p>
                    )}
                  </div>
                )}

                {readyCount > 0 && (
                  <div className="rounded-2xl dp-glass-regular overflow-hidden">
                    <div className="px-3.5 py-2 border-b border-slate-200/60 text-[0.6875rem] font-bold text-[#0A1C3F] uppercase tracking-wider">
                      Preview (first 5 records)
                    </div>
                    <div className="divide-y divide-slate-100 text-xs">
                      {entityType === 'products' &&
                        stagedProducts.slice(0, 5).map((p) => (
                          <div key={p.id} className="px-3.5 py-2 flex items-center justify-between gap-2">
                            <span className="font-semibold text-[#0A1C3F] truncate">
                              {p.name} {p.sku ? `(${p.sku})` : ''}
                            </span>
                            <span className="tabular-nums shrink-0 text-slate-600">
                              Sell {formatMoney(p.sellingPriceMinor)} · Qty {p.stockQuantity ?? 0}
                            </span>
                          </div>
                        ))}
                      {entityType === 'customers' &&
                        stagedCustomers.slice(0, 5).map((c) => (
                          <div key={c.id} className="px-3.5 py-2 flex items-center justify-between gap-2">
                            <span className="font-semibold text-[#0A1C3F] truncate">{c.name}</span>
                            <span className="shrink-0 text-slate-600">{c.phone || c.neighbourhood || c.category}</span>
                          </div>
                        ))}
                      {entityType === 'historical_sales' &&
                        stagedSales.slice(0, 5).map((s) => (
                          <div key={s.id} className="px-3.5 py-2 flex items-center justify-between gap-2">
                            <span className="font-semibold text-[#0A1C3F] truncate">
                              {s.saleNumber} · {s.customerName} ({s.items.length} item{s.items.length !== 1 ? 's' : ''})
                            </span>
                            <span className="tabular-nums shrink-0 text-slate-600">
                              {formatMoney(s.totalMinor)} {s.missingCostFlag ? '· Missing cost' : ''}
                            </span>
                          </div>
                        ))}
                    </div>
                  </div>
                )}

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={resetPreview}
                    className="min-h-[42px] px-4 rounded-full dp-glass-control text-xs font-semibold"
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    disabled={readyCount === 0 || importing}
                    onClick={() => void handleConfirmImport()}
                    className="min-h-[42px] px-5 rounded-full dp-glass-orange-cta text-xs font-bold disabled:opacity-50"
                  >
                    {importing ? 'Importing…' : `Confirm Import (${readyCount})`}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'export' && (
          <div className="grid sm:grid-cols-3 gap-3">
            {([
              { id: 'products', title: 'Products', count: products.length, desc: 'Catalog, SKU, barcode, cost & selling prices, stock.' },
              { id: 'customers', title: 'Customers', count: customers.length, desc: 'Contacts, pin coordinates, categories, balances.' },
              { id: 'historical_sales', title: 'Sales Ledger', count: sales.length, desc: 'Multi-line sales, snapshots, discounts, payments.' },
            ] as const).map((card) => (
              <div key={card.id} className="rounded-[20px] dp-glass-regular p-4 flex flex-col justify-between gap-3">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <FileSpreadsheet className="w-5 h-5 text-[#FF6B00]" />
                    <span className="text-xs font-bold text-slate-500 tabular-nums">{card.count} records</span>
                  </div>
                  <p className="text-sm font-bold text-[#0A1C3F] mt-2">{card.title}</p>
                  <p className="text-xs text-slate-600 mt-0.5">{card.desc}</p>
                </div>
                <button
                  type="button"
                  onClick={() => handleExport(card.id)}
                  className="w-full min-h-[40px] rounded-full dp-glass-navy-cta text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export CSV
                </button>
              </div>
            ))}
          </div>
        )}

        {tab === 'history' && (
          <div className="space-y-2">
            {csvImports.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                <History className="w-6 h-6 mx-auto mb-2 text-slate-400" />
                No CSV imports recorded yet.
              </div>
            ) : (
              <div className="rounded-[20px] dp-glass-regular divide-y divide-slate-100">
                {csvImports.map((rec) => (
                  <div key={rec.id} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="font-bold text-[#0A1C3F] truncate">{rec.fileName}</p>
                      <p className="text-slate-500 mt-0.5">
                        {rec.entityType.replace('_', ' ')} · {rec.importedByName} ·{' '}
                        {new Date(rec.timestamp).toLocaleString('en-KE', {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        })}
                      </p>
                      <p className="text-slate-600 mt-0.5">{rec.summaryNotes}</p>
                    </div>
                    <span
                      className={`px-2.5 py-0.5 rounded-full font-bold capitalize shrink-0 ${
                        rec.status === 'completed'
                          ? 'bg-teal-50 text-[#0F766E] border border-teal-200'
                          : 'bg-amber-50 text-amber-800 border border-amber-200'
                      }`}
                    >
                      {rec.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </ModalSheet>
  );
};
