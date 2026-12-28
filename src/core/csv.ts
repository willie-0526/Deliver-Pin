/**
 * Reusable Bulk CSV Import / Export Engine
 * - Full RFC-4180 UTF-8 CSV parser (quoted fields, escaped quotes, multiline values, CRLF/LF)
 * - Formula-injection neutralization on export (=, +, -, @, \t, \r)
 * - File-size limits & row validation
 * - Duplicate detection for Products, Customers, and Multi-line Historical Sales
 * - Flags missing historical purchase costs (NEVER invents profit or cost values)
 */

import { isValidDateKey, parseDateInputToNairobiMs } from './datePeriods';
import { parseMoneyToMinor } from './money';
import type {
  CsvImportEntityType,
  Customer,
  CustomerCategory,
  PaymentMethod,
  PaymentStatus,
  Product,
  Sale,
  SaleLineItem,
} from './types';
import { generateId } from './validation';

export const MAX_CSV_BYTES = 2 * 1024 * 1024; // 2 MB safe cap for low-memory Android WebView
export const MAX_CSV_ROWS = 2000;

export interface ParsedCsvRow {
  rowNumber: number; // 1-indexed spreadsheet line number (header = row 1)
  values: Record<string, string>;
}

export interface CsvParseResult {
  headers: string[];
  rows: ParsedCsvRow[];
  error?: string;
}

export interface CsvValidationIssue {
  rowNumber: number;
  field: string;
  severity: 'error' | 'warning';
  message: string;
}

/**
 * Parses UTF-8 CSV text adhering strictly to RFC-4180:
 * handles quoted fields, escaped quotes (""), embedded newlines, CRLF/LF, and BOM.
 */
export function parseCsvText(rawText: string): CsvParseResult {
  if (!rawText || !rawText.trim()) {
    return { headers: [], rows: [], error: 'The CSV file is empty.' };
  }
  const text = rawText.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"') {
        if (next === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (next === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) {
        records.push(row);
      }
      row = [];
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) {
        records.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    return { headers: [], rows: [], error: 'Unclosed quotation mark detected in CSV file.' };
  }

  row.push(field);
  if (row.some((cell) => cell.trim() !== '')) {
    records.push(row);
  }

  if (records.length === 0) {
    return { headers: [], rows: [], error: 'No data rows found in CSV file.' };
  }

  const headers = records[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const dataRecords = records.slice(1);
  if (dataRecords.length > MAX_CSV_ROWS) {
    return {
      headers,
      rows: [],
      error: `CSV contains ${dataRecords.length} rows, exceeding the ${MAX_CSV_ROWS}-row limit per import. Split into smaller batches.`,
    };
  }

  const rows: ParsedCsvRow[] = dataRecords.map((cols, idx) => {
    const values: Record<string, string> = {};
    headers.forEach((header, colIdx) => {
      values[header] = (cols[colIdx] ?? '').trim();
    });
    return { rowNumber: idx + 2, values };
  });

  return { headers, rows };
}

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) before quoting for CSV export.
 */
export function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const needsFormulaEscape = /^[=+\-@\t\r]/.test(raw);
  const neutralized = needsFormulaEscape ? `'${raw}` : raw;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function buildCsvString(headers: string[], rows: Record<string, unknown>[]): string {
  const headerLine = headers.map((h) => sanitizeCsvCell(h)).join(',');
  const dataLines = rows.map((row) => headers.map((h) => sanitizeCsvCell(row[h])).join(','));
  return '\uFEFF' + [headerLine, ...dataLines].join('\r\n');
}

export function getCsvTemplate(entityType: CsvImportEntityType): { fileName: string; content: string } {
  if (entityType === 'products') {
    const headers = [
      'name',
      'sku',
      'barcode',
      'category',
      'unit',
      'selling_price_kes',
      'purchase_cost_kes',
      'opening_stock',
      'reorder_threshold',
      'supplier',
      'description',
    ];
    return {
      fileName: 'deliverpin_products_template.csv',
      content: buildCsvString(headers, [
        {
          name: 'Cooking Oil 1L',
          sku: 'OIL-1L',
          barcode: '6161101234567',
          category: 'Groceries',
          unit: 'bottle',
          selling_price_kes: '320.00',
          purchase_cost_kes: '260.00',
          opening_stock: '40',
          reorder_threshold: '10',
          supplier: 'Pwani Distributors',
          description: 'Vegetable cooking oil 1 litre bottle',
        },
      ]),
    };
  }
  if (entityType === 'customers') {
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
      'notes',
    ];
    return {
      fileName: 'deliverpin_customers_template.csv',
      content: buildCsvString(headers, [
        {
          name: 'Mama Njeri Shop',
          business_name: 'Njeri Mini Mart',
          phone: '0712345678',
          alternative_phone: '',
          email: '',
          category: 'Regular Customer',
          neighbourhood: 'Kilimani',
          physical_address: 'Argwings Kodhek Rd',
          landmark: 'Opposite petrol station',
          notes: 'Call before delivery',
        },
      ]),
    };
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
    'sale_discount_kes',
    'amount_paid_kes',
    'payment_method',
    'payment_reference',
    'notes',
  ];
  return {
    fileName: 'deliverpin_historical_sales_template.csv',
    content: buildCsvString(headers, [
      {
        sale_reference: 'HIST-001',
        sale_date: '2026-12-01',
        customer_name: 'Mama Njeri Shop',
        item_name: 'Cooking Oil 1L',
        sku: 'OIL-1L',
        quantity: '2',
        unit: 'bottle',
        unit_price_kes: '320.00',
        unit_cost_kes: '260.00',
        line_discount_kes: '0',
        sale_discount_kes: '0',
        amount_paid_kes: '940.00',
        payment_method: 'mpesa',
        payment_reference: 'SJK123ABC',
        notes: 'Historical import example',
      },
      {
        sale_reference: 'HIST-001',
        sale_date: '2026-12-01',
        customer_name: 'Mama Njeri Shop',
        item_name: 'Sugar 2kg',
        sku: 'SUG-2K',
        quantity: '1',
        unit: 'pack',
        unit_price_kes: '300.00',
        unit_cost_kes: '',
        line_discount_kes: '0',
        sale_discount_kes: '0',
        amount_paid_kes: '940.00',
        payment_method: 'mpesa',
        payment_reference: 'SJK123ABC',
        notes: 'Leave unit_cost_kes blank if unknown — DeliverPin will flag it',
      },
    ]),
  };
}

export interface ProductImportValidation {
  validProducts: Product[];
  duplicateSkusOrNames: string[];
  issues: CsvValidationIssue[];
}

export function validateProductCsvRows(
  rows: ParsedCsvRow[],
  existingProducts: Product[],
  businessId: string,
  actorUid: string
): ProductImportValidation {
  const existingSkus = new Set(existingProducts.map((p) => p.sku.trim().toLowerCase()).filter(Boolean));
  const existingNames = new Set(existingProducts.map((p) => p.name.trim().toLowerCase()).filter(Boolean));
  const seenSkus = new Set<string>();
  const seenNames = new Set<string>();

  const validProducts: Product[] = [];
  const duplicateSkusOrNames: string[] = [];
  const issues: CsvValidationIssue[] = [];
  const now = Date.now();

  for (const row of rows) {
    const v = row.values;
    const name = v.name || '';
    if (!name) {
      issues.push({ rowNumber: row.rowNumber, field: 'name', severity: 'error', message: 'Product name is required.' });
      continue;
    }

    const sku = v.sku || '';
    const normSku = sku.toLowerCase();
    const normName = name.toLowerCase();

    if ((normSku && (existingSkus.has(normSku) || seenSkus.has(normSku))) || existingNames.has(normName) || seenNames.has(normName)) {
      const key = sku ? `SKU ${sku}` : name;
      duplicateSkusOrNames.push(key);
      issues.push({
        rowNumber: row.rowNumber,
        field: sku ? 'sku' : 'name',
        severity: 'warning',
        message: `Duplicate product (${key}) — will be skipped to avoid overwriting existing stock.`,
      });
      continue;
    }

    const sellingMinor = parseMoneyToMinor(v.selling_price_kes || v.selling_price || '');
    if (sellingMinor === null || sellingMinor < 0) {
      issues.push({
        rowNumber: row.rowNumber,
        field: 'selling_price_kes',
        severity: 'error',
        message: 'Valid selling price (KES) is required.',
      });
      continue;
    }

    const rawCost = v.purchase_cost_kes || v.cost_price_kes || v.cost_price || '';
    let costMinor: number | null = null;
    if (rawCost !== '') {
      const parsedCost = parseMoneyToMinor(rawCost);
      if (parsedCost === null || parsedCost < 0) {
        issues.push({
          rowNumber: row.rowNumber,
          field: 'purchase_cost_kes',
          severity: 'error',
          message: 'Purchase cost must be a valid non-negative amount or blank.',
        });
        continue;
      }
      costMinor = parsedCost;
    } else {
      issues.push({
        rowNumber: row.rowNumber,
        field: 'purchase_cost_kes',
        severity: 'warning',
        message: 'Purchase cost is blank; profit calculations will flag this item until cost is recorded.',
      });
    }

    const openingStockRaw = v.opening_stock || '';
    const openingStock = openingStockRaw === '' ? 0 : Number(openingStockRaw);
    if (!Number.isFinite(openingStock) || openingStock < 0) {
      issues.push({
        rowNumber: row.rowNumber,
        field: 'opening_stock',
        severity: 'error',
        message: 'Opening stock must be a non-negative number.',
      });
      continue;
    }

    const reorderRaw = v.reorder_threshold || '';
    const reorderThreshold = reorderRaw === '' ? null : Number(reorderRaw);
    if (reorderThreshold !== null && (!Number.isFinite(reorderThreshold) || reorderThreshold < 0)) {
      issues.push({
        rowNumber: row.rowNumber,
        field: 'reorder_threshold',
        severity: 'error',
        message: 'Reorder threshold must be a non-negative number or blank.',
      });
      continue;
    }

    if (normSku) seenSkus.add(normSku);
    seenNames.add(normName);

    validProducts.push({
      id: generateId('prd'),
      businessId,
      name,
      sku,
      barcode: v.barcode || '',
      category: v.category || 'General',
      unit: v.unit || 'pcs',
      sellingPriceMinor: sellingMinor,
      costPriceMinor: costMinor,
      trackInventory: true,
      stockQuantity: openingStock,
      reorderThreshold,
      supplier: v.supplier || '',
      description: v.description || '',
      active: true,
      createdAt: now,
      updatedAt: now,
      updatedBy: actorUid,
      version: 1,
    });
  }

  return { validProducts, duplicateSkusOrNames, issues };
}

const VALID_CUSTOMER_CATEGORIES: CustomerCategory[] = [
  'Regular Customer',
  'Wholesale',
  'VIP',
  'Credit',
  'Shop',
  'Home',
  'Office',
  'Other',
];

export interface CustomerImportValidation {
  validCustomers: Customer[];
  duplicates: string[];
  issues: CsvValidationIssue[];
}

export function validateCustomerCsvRows(
  rows: ParsedCsvRow[],
  existingCustomers: Customer[],
  businessId: string,
  actorUid: string
): CustomerImportValidation {
  const existingPhones = new Set(
    existingCustomers.map((c) => c.phone.replace(/\s+/g, '').toLowerCase()).filter(Boolean)
  );
  const existingNames = new Set(existingCustomers.map((c) => c.name.trim().toLowerCase()).filter(Boolean));
  const seenKeys = new Set<string>();

  const validCustomers: Customer[] = [];
  const duplicates: string[] = [];
  const issues: CsvValidationIssue[] = [];
  const now = Date.now();

  for (const row of rows) {
    const v = row.values;
    const name = v.name || '';
    if (!name) {
      issues.push({ rowNumber: row.rowNumber, field: 'name', severity: 'error', message: 'Customer name is required.' });
      continue;
    }

    const phone = v.phone || '';
    const normPhone = phone.replace(/\s+/g, '').toLowerCase();
    const normName = name.toLowerCase();
    const key = normPhone ? `phone:${normPhone}` : `name:${normName}`;

    if ((normPhone && existingPhones.has(normPhone)) || (!normPhone && existingNames.has(normName)) || seenKeys.has(key)) {
      duplicates.push(phone ? `${name} (${phone})` : name);
      issues.push({
        rowNumber: row.rowNumber,
        field: normPhone ? 'phone' : 'name',
        severity: 'warning',
        message: `Duplicate customer (${name}) — will be skipped to protect existing pins.`,
      });
      continue;
    }

    seenKeys.add(key);
    const catCandidate = v.category as CustomerCategory;
    const category = VALID_CUSTOMER_CATEGORIES.includes(catCandidate) ? catCandidate : 'Regular Customer';

    validCustomers.push({
      id: generateId('cust'),
      businessId,
      name,
      businessName: v.business_name || '',
      phone,
      alternativePhone: v.alternative_phone || '',
      email: v.email || '',
      category,
      notes: v.notes || '',
      tags: [],
      hasPin: false,
      latitude: null,
      longitude: null,
      accuracyMeters: null,
      locationSource: null,
      pinLabel: 'Shop',
      physicalAddress: v.physical_address || '',
      neighbourhood: v.neighbourhood || '',
      landmark: v.landmark || '',
      locationDescription: '',
      outstandingBalanceMinor: 0,
      createdAt: now,
      updatedAt: now,
      createdBy: actorUid,
      updatedBy: actorUid,
      version: 1,
    });
  }

  return { validCustomers, duplicates, issues };
}

export interface HistoricalSalesImportValidation {
  validSales: Sale[];
  duplicates: string[];
  missingCostSaleCount: number;
  issues: CsvValidationIssue[];
}

function normalizePaymentMethod(raw: string): PaymentMethod {
  const m = raw.trim().toLowerCase();
  if (m.includes('mpesa') || m.includes('m-pesa')) return 'mpesa';
  if (m.includes('bank')) return 'bank_transfer';
  if (m.includes('credit')) return 'credit';
  if (m.includes('cash')) return 'cash';
  return 'other';
}

export function validateHistoricalSalesCsvRows(
  rows: ParsedCsvRow[],
  existingSales: Sale[],
  existingProducts: Product[],
  existingCustomers: Customer[],
  businessId: string,
  actorUid: string
): HistoricalSalesImportValidation {
  const existingRefs = new Set(existingSales.map((s) => s.saleNumber.trim().toLowerCase()));
  const productBySku = new Map(
    existingProducts.filter((p) => p.sku).map((p) => [p.sku.trim().toLowerCase(), p])
  );
  const productByName = new Map(existingProducts.map((p) => [p.name.trim().toLowerCase(), p]));
  const customerByName = new Map(existingCustomers.map((c) => [c.name.trim().toLowerCase(), c]));

  const groups = new Map<string, ParsedCsvRow[]>();
  const issues: CsvValidationIssue[] = [];

  for (const row of rows) {
    const ref = row.values.sale_reference || '';
    if (!ref) {
      issues.push({
        rowNumber: row.rowNumber,
        field: 'sale_reference',
        severity: 'error',
        message: 'sale_reference is required to group multi-line historical sales.',
      });
      continue;
    }
    const existing = groups.get(ref) || [];
    existing.push(row);
    groups.set(ref, existing);
  }

  const validSales: Sale[] = [];
  const duplicates: string[] = [];
  let missingCostSaleCount = 0;

  for (const [ref, groupRows] of groups.entries()) {
    if (existingRefs.has(ref.toLowerCase())) {
      duplicates.push(ref);
      issues.push({
        rowNumber: groupRows[0].rowNumber,
        field: 'sale_reference',
        severity: 'warning',
        message: `Sale reference "${ref}" already exists — skipped to prevent double counting.`,
      });
      continue;
    }

    const first = groupRows[0].values;
    let saleTimestamp = Date.now();
    if (first.sale_date) {
      if (isValidDateKey(first.sale_date)) {
        saleTimestamp = parseDateInputToNairobiMs(first.sale_date, 'midday');
      } else {
        const parsedDate = Date.parse(first.sale_date);
        if (Number.isFinite(parsedDate)) {
          saleTimestamp = parsedDate;
        } else {
          issues.push({
            rowNumber: groupRows[0].rowNumber,
            field: 'sale_date',
            severity: 'warning',
            message: `Invalid date "${first.sale_date}" on "${ref}"; defaulted to import time.`,
          });
        }
      }
    }

    const items: SaleLineItem[] = [];
    let groupInvalid = false;
    let missingCost = false;
    let subtotalMinor = 0;

    for (const r of groupRows) {
      const rv = r.values;
      const qty = Number(rv.quantity);
      const unitPriceMinor = parseMoneyToMinor(rv.unit_price_kes || '');
      if (!rv.item_name || !Number.isFinite(qty) || qty <= 0 || unitPriceMinor === null || unitPriceMinor < 0) {
        issues.push({
          rowNumber: r.rowNumber,
          field: 'item_name/quantity/unit_price_kes',
          severity: 'error',
          message: `Sale "${ref}" has invalid line item values.`,
        });
        groupInvalid = true;
        continue;
      }

      const lineDiscountMinor = rv.line_discount_kes ? Math.max(0, parseMoneyToMinor(rv.line_discount_kes) || 0) : 0;
      const lineTotalMinor = Math.max(0, Math.round(qty * unitPriceMinor) - lineDiscountMinor);
      const matchedProduct =
        (rv.sku ? productBySku.get(rv.sku.toLowerCase()) : undefined) ||
        productByName.get(rv.item_name.toLowerCase());

      let unitCostSnapshot: number | null = null;
      if (rv.unit_cost_kes && rv.unit_cost_kes !== '') {
        const parsedCost = parseMoneyToMinor(rv.unit_cost_kes);
        if (parsedCost !== null && parsedCost >= 0) {
          unitCostSnapshot = parsedCost;
        }
      } else {
        // NEVER invent a historical cost when blank! Flag it explicitly.
        unitCostSnapshot = null;
        missingCost = true;
      }

      subtotalMinor += lineTotalMinor;
      items.push({
        id: generateId('li'),
        productId: matchedProduct?.id || null,
        sku: rv.sku || matchedProduct?.sku || undefined,
        name: rv.item_name,
        unit: rv.unit || matchedProduct?.unit || 'pcs',
        quantity: qty,
        unitPriceMinor,
        unitCostMinorSnapshot: unitCostSnapshot,
        discountMinor: lineDiscountMinor,
        lineTotalMinor,
      });
    }

    if (groupInvalid || items.length === 0) continue;

    if (missingCost) {
      missingCostSaleCount++;
      issues.push({
        rowNumber: groupRows[0].rowNumber,
        field: 'unit_cost_kes',
        severity: 'warning',
        message: `Sale "${ref}" has item(s) without historical purchase cost; gross profit reports will flag this sale.`,
      });
    }

    const saleDiscountMinor = first.sale_discount_kes
      ? Math.max(0, parseMoneyToMinor(first.sale_discount_kes) || 0)
      : 0;
    const totalMinor = Math.max(0, subtotalMinor - saleDiscountMinor);
    const amountPaidParsed =
      first.amount_paid_kes !== '' && first.amount_paid_kes !== undefined
        ? parseMoneyToMinor(first.amount_paid_kes)
        : totalMinor;
    const amountPaidMinor = Math.max(0, Math.min(totalMinor, amountPaidParsed ?? totalMinor));

    let paymentStatus: PaymentStatus = 'unpaid';
    if (amountPaidMinor >= totalMinor && totalMinor > 0) paymentStatus = 'paid';
    else if (amountPaidMinor > 0) paymentStatus = 'partial';
    else if (totalMinor === 0) paymentStatus = 'paid';

    const matchedCust = first.customer_name
      ? customerByName.get(first.customer_name.trim().toLowerCase())
      : undefined;
    const method = normalizePaymentMethod(first.payment_method || (amountPaidMinor === 0 ? 'credit' : 'cash'));

    validSales.push({
      id: generateId('sale'),
      businessId,
      saleNumber: ref,
      receiptNumber: ref,
      customerId: matchedCust?.id || null,
      customerName: first.customer_name || 'Walk-in Customer',
      items,
      subtotalMinor,
      discountMinor: saleDiscountMinor,
      totalMinor,
      amountPaidMinor,
      paymentStatus,
      paymentMethod: method,
      mpesaReference: method === 'mpesa' ? first.payment_reference || undefined : undefined,
      paymentHistory:
        amountPaidMinor > 0
          ? [
              {
                id: generateId('pay'),
                method,
                amountMinor: amountPaidMinor,
                reference: first.payment_reference || undefined,
                notes: 'Imported historical payment',
                recordedBy: actorUid,
                recordedAt: saleTimestamp,
                verificationType: 'manual',
              },
            ]
          : [],
      source: 'csv_import',
      missingCostFlag: missingCost,
      hasMissingCost: missingCost,
      missingCostItemCount: items.filter((it) => it.unitCostMinorSnapshot === null || it.unitCostMinorSnapshot === undefined).length,
      saleDate: saleTimestamp,
      notes: first.notes || 'Imported via CSV',
      createdBy: actorUid,
      createdAt: saleTimestamp,
      updatedAt: Date.now(),
      version: 1,
    });
  }

  return { validSales, duplicates, missingCostSaleCount, issues };
}

export function triggerCsvDownload(fileName: string, content: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
