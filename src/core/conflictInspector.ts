import { DELIVERY_STATUS_LABELS } from './deliveryWorkflow';
import { formatNairobiDateTime } from './datePeriods';
import { formatMoney } from './money';
import type {
  BusinessMembership,
  ConflictRecord,
  Customer,
  Delivery,
  InventoryMovement,
  Order,
  PaymentRecord,
  Product,
  Sale,
  SaleLineItem,
} from './types';

export interface ConflictRelatedData {
  customers?: Customer[];
  products?: Product[];
  orders?: Order[];
  deliveries?: Delivery[];
  sales?: Sale[];
  inventoryMovements?: InventoryMovement[];
  teamMembers?: BusinessMembership[];
}

export interface ConflictDetailItem {
  label: string;
  value: string;
  emphasis?: 'normal' | 'strong' | 'warn';
}

export interface ConflictDetailSection {
  id: string;
  title: string;
  rows: ConflictDetailItem[];
  listItems?: string[];
}

export interface ConflictComparisonField {
  key: string;
  label: string;
  localValue: string;
  remoteValue: string;
  differs: boolean;
  localOnly?: boolean;
  remoteOnly?: boolean;
  isAmount?: boolean;
}

export interface ConflictSideMeta {
  side: 'local' | 'remote';
  label: 'This Device' | 'Cloud Copy';
  sublabel: 'Local version' | 'Server version';
  versionLabel: string;
  updatedAt: number;
  updatedAtLabel: string;
  isNewer: boolean;
  detailSections: ConflictDetailSection[];
}

export interface ConflictInspection {
  conflictId: string;
  entityType: ConflictRecord['entityType'];
  categoryLabel: string;
  title: string;
  subtitle: string;
  referenceLabel: string | null;
  transactionDateLabel: string;
  transactionTimeLabel: string;
  statusLabel: string;
  newerSide: 'local' | 'remote' | 'same' | 'unknown';
  local: ConflictSideMeta;
  remote: ConflictSideMeta;
  summaryFields: ConflictComparisonField[];
  differences: string[];
  hasBusinessDifferences: boolean;
  missingDataNotes: string[];
  supportsDirectResolution: boolean;
  keepLocalConsequence: string;
  useRemoteConsequence: string;
  resolutionWarning: string | null;
  collapsedSummary: {
    primaryLine: string;
    metaLine: string;
    amountLabel: string | null;
  };
}

type Rec = Record<string, unknown>;

const HANDLED_BY_ENGINE = new Set<ConflictRecord['entityType']>([
  'locationPhotos',
  'customers',
  'products',
  'inventoryMovements',
  'sales',
  'orders',
  'expenses',
  'csvImports',
  'deliveries',
  'businessProfile',
  'depotLocation',
]);

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'Cash',
  mpesa: 'M-Pesa',
  bank_transfer: 'Bank transfer',
  credit: 'Credit note',
  other: 'Other',
};

const PAYMENT_STATUS_LABELS: Record<string, string> = {
  paid: 'Paid',
  partial: 'Partial payment',
  unpaid: 'Unpaid',
};

const VERIFICATION_STATUS_LABELS: Record<string, string> = {
  verified: 'Verified',
  awaiting_verification: 'Awaiting verification',
  rejected: 'Rejected',
  unverified: 'Unverified',
};

const ORDER_STATUS_LABELS: Record<string, string> = {
  draft: 'Draft',
  confirmed: 'Confirmed',
  in_delivery: 'In delivery',
  fulfilled: 'Fulfilled',
  cancelled: 'Cancelled',
};

const MOVEMENT_TYPE_LABELS: Record<string, string> = {
  opening_stock: 'Opening stock',
  purchase: 'Purchase (Stock in)',
  sale: 'Sale (Stock out)',
  customer_return: 'Customer return',
  damaged: 'Damaged / Write-off',
  adjustment: 'Manual adjustment',
};

const ASSIGNMENT_MODE_LABELS: Record<string, string> = {
  owner_self: 'Me (Owner)',
  specific_rider: 'My Rider',
  auto_broadcast: 'My Rider (Broadcast)',
  external_rider: 'DeliverPin Rider',
};

function asRec(value: unknown): Rec {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Rec;
  }
  return {};
}

function isPresent(v: unknown): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v === 'string') return v.trim().length > 0;
  return true;
}

function str(v: unknown): string | null {
  if (typeof v === 'string') {
    const t = v.trim();
    return t.length > 0 && t !== 'undefined' && t !== 'null' ? t : null;
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  return null;
}

function bool(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v;
  return null;
}

function moneyOr(v: unknown, fallback = 'Not recorded'): string {
  const n = num(v);
  if (n === null) return fallback;
  return formatMoney(Math.round(n));
}

function formatDateTime(ts: unknown, fallback = 'Date not recorded'): string {
  const n = num(ts);
  if (n === null || n <= 0) return fallback;
  return `${formatNairobiDateTime(n)} EAT`;
}

function formatDateOnly(ts: unknown): string {
  const n = num(ts);
  if (n === null || n <= 0) return 'Date not recorded';
  try {
    return new Intl.DateTimeFormat('en-KE', {
      timeZone: 'Africa/Nairobi',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(new Date(n));
  } catch {
    return new Date(n).toLocaleDateString('en-KE');
  }
}

function formatTimeOnly(ts: unknown): string {
  const n = num(ts);
  if (n === null || n <= 0) return 'Time not recorded';
  try {
    return `${new Intl.DateTimeFormat('en-KE', {
      timeZone: 'Africa/Nairobi',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(n))} EAT`;
  } catch {
    return new Date(n).toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit' });
  }
}

function formatLabel(raw: string | null, map: Record<string, string>, fallback = 'Not recorded'): string {
  if (!raw) return fallback;
  return map[raw] || raw.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
}

function formatQty(q: number | null, unit?: string | null): string {
  if (q === null) return 'Not recorded';
  const rounded = Number.isInteger(q) ? String(q) : String(Number(q.toFixed(2)));
  if (unit) return `${rounded} ${unit}`;
  return `${rounded} ${q === 1 ? 'unit' : 'units'}`;
}

function parseItems(rec: Rec): SaleLineItem[] {
  const raw = rec.items;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Rec => Boolean(item && typeof item === 'object'))
    .map((item, idx) => ({
      id: str(item.id) || `item_${idx}`,
      productId: str(item.productId),
      sku: str(item.sku) || undefined,
      name: str(item.name) || 'Unknown product',
      unit: str(item.unit) || 'unit',
      quantity: num(item.quantity) ?? 0,
      unitPriceMinor: num(item.unitPriceMinor) ?? 0,
      unitCostMinorSnapshot: num(item.unitCostMinorSnapshot),
      adjustedUnitCostMinor: num(item.adjustedUnitCostMinor),
      discountMinor: num(item.discountMinor) ?? undefined,
      lineTotalMinor: num(item.lineTotalMinor) ?? 0,
    }));
}

function parsePayments(rec: Rec): PaymentRecord[] {
  const list: PaymentRecord[] = [];
  const pushFrom = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const entry of arr) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Rec;
      list.push({
        id: str(e.id) || `pay_${list.length}`,
        type: e.type === 'refund' ? 'refund' : 'payment',
        method: (str(e.method) as PaymentRecord['method']) || 'other',
        amountMinor: num(e.amountMinor) ?? 0,
        reference: str(e.reference) || undefined,
        notes: str(e.notes) || undefined,
        recordedBy: str(e.recordedBy) || '',
        recordedByName: str(e.recordedByName) || undefined,
        recordedAt: num(e.recordedAt) ?? 0,
        verificationType: e.verificationType === 'trusted_api' ? 'trusted_api' : 'manual',
        verificationStatus: (str(e.verificationStatus) as PaymentRecord['verificationStatus']) || undefined,
        verifiedAt: num(e.verifiedAt),
        verifiedByName: str(e.verifiedByName),
        rejectionReason: str(e.rejectionReason),
      });
    }
  };
  pushFrom(rec.paymentHistory);
  if (list.length === 0) pushFrom(rec.splitPayments);
  return list;
}

function formatPaymentEntry(p: PaymentRecord): string {
  const kind = p.type === 'refund' ? 'Refund' : 'Payment';
  const method = formatLabel(p.method, PAYMENT_METHOD_LABELS, 'Other');
  const ver = p.verificationStatus
    ? ` · ${formatLabel(p.verificationStatus, VERIFICATION_STATUS_LABELS)}`
    : '';
  const ref = p.reference ? ` · Ref ${p.reference}` : '';
  const when = p.recordedAt > 0 ? ` · ${formatDateTime(p.recordedAt)}` : '';
  return `${kind}: ${formatMoney(p.amountMinor)} (${method}${ver}${ref}${when})`;
}

function formatPaymentMethodsSummary(rec: Rec, payments: PaymentRecord[]): string {
  const set = new Set<string>();
  for (const p of payments) {
    set.add(formatLabel(p.method, PAYMENT_METHOD_LABELS, 'Other'));
  }
  const directMethod = str(rec.paymentMethod);
  if (set.size === 0 && directMethod) {
    set.add(formatLabel(directMethod, PAYMENT_METHOD_LABELS, 'Other'));
  }
  return set.size > 0 ? Array.from(set).join(', ') : 'Not recorded';
}

function formatLocationSnapshot(snapRaw: unknown): string {
  const s = asRec(snapRaw);
  const parts = [str(s.pinLabel), str(s.address), str(s.neighbourhood), str(s.landmark)].filter(
    (x): x is string => Boolean(x)
  );
  if (parts.length > 0) return parts.join(' · ');
  const lat = num(s.latitude);
  const lng = num(s.longitude);
  if (lat !== null && lng !== null) {
    return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  }
  return 'Location unavailable';
}

function formatCustomerLocation(rec: Rec): string {
  const parts = [
    str(rec.pinLabel),
    str(rec.physicalAddress),
    str(rec.neighbourhood),
    str(rec.landmark),
  ].filter((x): x is string => Boolean(x));
  if (parts.length > 0) return parts.join(' · ');
  const lat = num(rec.latitude);
  const lng = num(rec.longitude);
  if (lat !== null && lng !== null) {
    return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  }
  return 'Location unavailable';
}

function itemsSummaryLine(items: SaleLineItem[]): string {
  if (items.length === 0) return 'Not recorded';
  const totalQty = items.reduce((s, i) => s + i.quantity, 0);
  if (items.length === 1) {
    return `${items[0].name} (${formatQty(items[0].quantity, items[0].unit)})`;
  }
  return `${items.length} items (${formatQty(totalQty)} total)`;
}

function makeField(
  key: string,
  label: string,
  localValue: string,
  remoteValue: string,
  options?: { isAmount?: boolean; localPresent?: boolean; remotePresent?: boolean }
): ConflictComparisonField {
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ');
  const differs = norm(localValue) !== norm(remoteValue);
  const lp = options?.localPresent ?? !isMissingText(localValue);
  const rp = options?.remotePresent ?? !isMissingText(remoteValue);
  return {
    key,
    label,
    localValue,
    remoteValue,
    differs,
    localOnly: differs && lp && !rp,
    remoteOnly: differs && !lp && rp,
    isAmount: options?.isAmount,
  };
}

function isMissingText(s: string): boolean {
  return (
    s === 'Not recorded' ||
    s === 'Location unavailable' ||
    s === 'Unknown customer' ||
    s === 'Unknown product' ||
    s === 'Date not recorded' ||
    s === 'Time not recorded' ||
    s === 'None' ||
    s === 'Not available'
  );
}

function summarizeItemDiffs(localItems: SaleLineItem[], remoteItems: SaleLineItem[], diffs: string[]): void {
  const keyOf = (i: SaleLineItem) => i.productId || i.name.toLowerCase().trim();
  const localMap = new Map<string, SaleLineItem>();
  const remoteMap = new Map<string, SaleLineItem>();
  for (const item of localItems) {
    const k = keyOf(item);
    const prev = localMap.get(k);
    if (prev) {
      localMap.set(k, {
        ...prev,
        quantity: prev.quantity + item.quantity,
        lineTotalMinor: prev.lineTotalMinor + item.lineTotalMinor,
      });
    } else {
      localMap.set(k, item);
    }
  }
  for (const item of remoteItems) {
    const k = keyOf(item);
    const prev = remoteMap.get(k);
    if (prev) {
      remoteMap.set(k, {
        ...prev,
        quantity: prev.quantity + item.quantity,
        lineTotalMinor: prev.lineTotalMinor + item.lineTotalMinor,
      });
    } else {
      remoteMap.set(k, item);
    }
  }
  const allKeys = new Set([...localMap.keys(), ...remoteMap.keys()]);
  for (const k of allKeys) {
    const l = localMap.get(k);
    const r = remoteMap.get(k);
    if (l && !r) {
      diffs.push(`"${l.name}" (${formatQty(l.quantity, l.unit)}) is only on This Device.`);
    } else if (!l && r) {
      diffs.push(`"${r.name}" (${formatQty(r.quantity, r.unit)}) is only in the Cloud Copy.`);
    } else if (l && r) {
      if (l.quantity !== r.quantity) {
        diffs.push(`Quantity for ${l.name} changed from ${l.quantity} to ${r.quantity}.`);
      }
      if (l.unitPriceMinor !== r.unitPriceMinor) {
        diffs.push(
          `Unit price for ${l.name} changed from ${formatMoney(l.unitPriceMinor)} to ${formatMoney(r.unitPriceMinor)}.`
        );
      }
    }
  }
}

function summarizePaymentDiffs(
  localPayments: PaymentRecord[],
  remotePayments: PaymentRecord[],
  diffs: string[]
): void {
  if (localPayments.length === remotePayments.length) {
    const lById = new Map(localPayments.map((p) => [p.id, p]));
    const rById = new Map(remotePayments.map((p) => [p.id, p]));
    let changed = false;
    for (const [id, lp] of lById) {
      const rp = rById.get(id);
      if (!rp) {
        changed = true;
        break;
      }
      if (
        lp.amountMinor !== rp.amountMinor ||
        lp.method !== rp.method ||
        lp.verificationStatus !== rp.verificationStatus ||
        lp.reference !== rp.reference
      ) {
        if (lp.verificationStatus !== rp.verificationStatus) {
          diffs.push(
            `Payment verification status differs (${formatLabel(lp.verificationStatus || null, VERIFICATION_STATUS_LABELS)} vs ${formatLabel(rp.verificationStatus || null, VERIFICATION_STATUS_LABELS)}).`
          );
        } else {
          diffs.push('Payment entry details differ between the two versions.');
        }
        changed = true;
        break;
      }
    }
    if (!changed && localPayments.length > 0 && lById.size !== rById.size) {
      diffs.push('Payment histories contain different entries.');
    }
    return;
  }
  const diff = remotePayments.length - localPayments.length;
  if (diff === 1) {
    diffs.push('Cloud copy contains an additional payment entry.');
  } else if (diff > 1) {
    diffs.push(`Cloud copy contains ${diff} additional payment entries.`);
  } else if (diff === -1) {
    diffs.push('This device contains an additional payment entry.');
  } else {
    diffs.push(`This device contains ${Math.abs(diff)} additional payment entries.`);
  }
}

function computeOrderPaid(rec: Rec): number | null {
  const direct = num(rec.amountPaidMinor);
  if (direct !== null) return direct;
  const payments = parsePayments(rec);
  if (payments.length > 0) {
    return payments.reduce((sum, p) => sum + (p.type === 'refund' ? -p.amountMinor : p.amountMinor), 0);
  }
  return null;
}

function findLinkedCustomer(
  rec: Rec,
  related: ConflictRelatedData
): Customer | undefined {
  const id = str(rec.customerId);
  if (!id || !related.customers) return undefined;
  return related.customers.find((c) => c.id === id);
}

function findLinkedOrder(
  orderId: string | null,
  related: ConflictRelatedData
): Order | undefined {
  if (!orderId || !related.orders) return undefined;
  return related.orders.find((o) => o.id === orderId);
}

function findLinkedDelivery(
  deliveryId: string | null,
  related: ConflictRelatedData
): Delivery | undefined {
  if (!deliveryId || !related.deliveries) return undefined;
  return related.deliveries.find((d) => d.id === deliveryId);
}

function findLinkedProduct(
  productId: string | null,
  related: ConflictRelatedData
): Product | undefined {
  if (!productId || !related.products) return undefined;
  return related.products.find((p) => p.id === productId);
}

function findRiderDisplayName(
  rec: Rec,
  related: ConflictRelatedData
): string | null {
  const direct = str(rec.assignedToName);
  if (direct) return direct;
  const uid = str(rec.assignedToUid);
  if (uid && related.teamMembers) {
    const member = related.teamMembers.find((m) => m.uid === uid);
    if (member?.displayName) return member.displayName;
  }
  return null;
}

function buildItemsDetailSection(items: SaleLineItem[], idPrefix: string): ConflictDetailSection {
  if (items.length === 0) {
    return {
      id: `${idPrefix}_items`,
      title: 'Items',
      rows: [{ label: 'Item list', value: 'Not recorded' }],
    };
  }
  const rows: ConflictDetailItem[] = [];
  const listItems = items.map((item) => {
    const base = `${item.name} — ${formatQty(item.quantity, item.unit)} × ${formatMoney(item.unitPriceMinor)} = ${formatMoney(item.lineTotalMinor)}`;
    const costPart =
      item.adjustedUnitCostMinor !== null && item.adjustedUnitCostMinor !== undefined
        ? ` (Adjusted cost: ${formatMoney(item.adjustedUnitCostMinor)}/${item.unit})`
        : item.unitCostMinorSnapshot !== null && item.unitCostMinorSnapshot !== undefined
          ? ` (Unit cost: ${formatMoney(item.unitCostMinorSnapshot)}/${item.unit})`
          : '';
    return `${base}${costPart}`;
  });
  return {
    id: `${idPrefix}_items`,
    title: `Items (${items.length})`,
    rows,
    listItems,
  };
}

function buildPaymentsDetailSection(payments: PaymentRecord[], idPrefix: string): ConflictDetailSection {
  if (payments.length === 0) {
    return {
      id: `${idPrefix}_payments`,
      title: 'Payment History',
      rows: [{ label: 'Payments recorded', value: 'None recorded in this version' }],
    };
  }
  return {
    id: `${idPrefix}_payments`,
    title: `Payment History (${payments.length})`,
    rows: [],
    listItems: payments.map(formatPaymentEntry),
  };
}

function pickNewerSide(localTs: number, remoteTs: number): 'local' | 'remote' | 'same' | 'unknown' {
  if (localTs <= 0 && remoteTs <= 0) return 'unknown';
  if (localTs > remoteTs) return 'local';
  if (remoteTs > localTs) return 'remote';
  return 'same';
}

/**
 * Transforms a raw ConflictRecord (plus optional locally available related records)
 * into a human-readable, side-by-side business comparison with zero database jargon.
 * Never mutates records, never invents missing values, and never auto-resolves.
 */
export function inspectConflictRecord(
  conflict: ConflictRecord,
  related: ConflictRelatedData = {}
): ConflictInspection {
  const localRec = asRec(conflict.localRecord);
  const remoteRec = asRec(conflict.remoteRecord);
  const localTs = num(conflict.localUpdatedAt) ?? num(localRec.updatedAt) ?? 0;
  const remoteTs = num(conflict.remoteUpdatedAt) ?? num(remoteRec.updatedAt) ?? 0;
  const newerSide = pickNewerSide(localTs, remoteTs);
  const missingDataNotes: string[] = [];
  const differences: string[] = [];
  let categoryLabel = 'Record';
  let title = 'Conflicting business record';
  let subtitle = 'Two versions need review';
  let referenceLabel: string | null = null;
  let txTimestamp: number | null = null;
  let summaryFields: ConflictComparisonField[] = [];
  const localDetailSections: ConflictDetailSection[] = [];
  const remoteDetailSections: ConflictDetailSection[] = [];

  const linkedCust =
    findLinkedCustomer(localRec, related) || findLinkedCustomer(remoteRec, related);

  if (conflict.entityType === 'deliveries') {
    categoryLabel = 'Delivery';
    const orderId = str(localRec.orderId) || str(remoteRec.orderId);
    const linkedOrder = findLinkedOrder(orderId, related);
    if (orderId && !linkedOrder) {
      missingDataNotes.push('Linked transaction details are not available on this device. Showing saved delivery fields only.');
    }
    const custId = str(localRec.customerId) || str(remoteRec.customerId);
    if (custId && !linkedCust && !str(localRec.customerName) && !str(remoteRec.customerName)) {
      missingDataNotes.push('Customer profile could not be loaded on this device.');
    }

    const custLocal = str(localRec.customerName) || linkedCust?.name || 'Unknown customer';
    const custRemote = str(remoteRec.customerName) || linkedCust?.name || 'Unknown customer';
    const customerDisplay =
      custLocal !== 'Unknown customer' ? custLocal : custRemote !== 'Unknown customer' ? custRemote : null;
    title = customerDisplay ? `Delivery for ${customerDisplay}` : 'Unassigned delivery';
    referenceLabel =
      str(localRec.deliveryNumber) ||
      str(remoteRec.deliveryNumber) ||
      str(localRec.orderNumber) ||
      str(remoteRec.orderNumber) ||
      null;
    txTimestamp = num(localRec.createdAt) ?? num(remoteRec.createdAt) ?? num(linkedOrder?.orderDate) ?? num(linkedOrder?.createdAt);

    const statusLocal = formatLabel(str(localRec.status), DELIVERY_STATUS_LABELS, 'Not recorded');
    const statusRemote = formatLabel(str(remoteRec.status), DELIVERY_STATUS_LABELS, 'Not recorded');
    const totalLocalNum = num(localRec.orderTotalMinor) ?? (linkedOrder ? linkedOrder.totalMinor : null);
    const totalRemoteNum = num(remoteRec.orderTotalMinor) ?? (linkedOrder ? linkedOrder.totalMinor : null);
    const paidLocalNum = num(localRec.orderAmountPaidMinor) ?? (linkedOrder ? linkedOrder.amountPaidMinor ?? 0 : null);
    const paidRemoteNum = num(remoteRec.orderAmountPaidMinor) ?? (linkedOrder ? linkedOrder.amountPaidMinor ?? 0 : null);
    const dueLocalNum = num(localRec.amountToCollectMinor);
    const dueRemoteNum = num(remoteRec.amountToCollectMinor);
    const feeLocalNum = num(localRec.deliveryFeeMinor);
    const feeRemoteNum = num(remoteRec.deliveryFeeMinor);
    const locLocal = formatLocationSnapshot(localRec.destinationSnapshot);
    const locRemote = formatLocationSnapshot(remoteRec.destinationSnapshot);
    const riderLocal = findRiderDisplayName(localRec, related) || 'Unassigned';
    const riderRemote = findRiderDisplayName(remoteRec, related) || 'Unassigned';
    const payVerLocal = formatLabel(str(localRec.paymentVerificationStatus), VERIFICATION_STATUS_LABELS, 'Not recorded');
    const payVerRemote = formatLabel(str(remoteRec.paymentVerificationStatus), VERIFICATION_STATUS_LABELS, 'Not recorded');

    summaryFields.push(
      makeField('customer', 'Customer', custLocal, custRemote),
      makeField('status', 'Delivery status', statusLocal, statusRemote),
      makeField('rider', 'Assigned rider', riderLocal, riderRemote),
      makeField('location', 'Delivery location', locLocal, locRemote),
      makeField('total', 'Order total', moneyOr(totalLocalNum), moneyOr(totalRemoteNum), { isAmount: true }),
      makeField('paid', 'Amount paid', moneyOr(paidLocalNum), moneyOr(paidRemoteNum), { isAmount: true }),
      makeField('balance', 'Balance to collect', moneyOr(dueLocalNum), moneyOr(dueRemoteNum), { isAmount: true }),
      makeField('pay_ver', 'Payment verification', payVerLocal, payVerRemote)
    );
    if (feeLocalNum !== null || feeRemoteNum !== null) {
      summaryFields.push(
        makeField('fee', 'Delivery charge', moneyOr(feeLocalNum), moneyOr(feeRemoteNum), { isAmount: true })
      );
    }

    if (linkedOrder) {
      const itemText = itemsSummaryLine(linkedOrder.items);
      summaryFields.push(makeField('items_ref', 'Products (linked record)', itemText, itemText));
    }

    if (statusLocal !== statusRemote) {
      differences.push(`Delivery status differs: ${statusLocal} vs ${statusRemote}.`);
    }
    if (totalLocalNum !== totalRemoteNum && (totalLocalNum !== null || totalRemoteNum !== null)) {
      differences.push(`Total amount changed from ${moneyOr(totalLocalNum)} to ${moneyOr(totalRemoteNum)}.`);
    }
    if (dueLocalNum !== dueRemoteNum && (dueLocalNum !== null || dueRemoteNum !== null)) {
      differences.push(`Balance to collect changed from ${moneyOr(dueLocalNum)} to ${moneyOr(dueRemoteNum)}.`);
    }
    if (paidLocalNum !== paidRemoteNum && (paidLocalNum !== null || paidRemoteNum !== null)) {
      differences.push(`Amount paid changed from ${moneyOr(paidLocalNum)} to ${moneyOr(paidRemoteNum)}.`);
    }
    if (riderLocal !== riderRemote) {
      differences.push(`Assigned rider differs: ${riderLocal} vs ${riderRemote}.`);
    }
    if (payVerLocal !== payVerRemote) {
      differences.push(`Payment verification status differs: ${payVerLocal} vs ${payVerRemote}.`);
    }
    if (locLocal !== locRemote) {
      differences.push('Delivery location differs between the two versions.');
    }
    if (str(localRec.instructions) !== str(remoteRec.instructions)) {
      differences.push('Delivery instructions were updated.');
    }
    if (str(localRec.completionNotes) !== str(remoteRec.completionNotes)) {
      differences.push('Delivery completion notes differ.');
    }

    const buildDelDetails = (rec: Rec, idPrefix: string): ConflictDetailSection[] => {
      const sections: ConflictDetailSection[] = [
        {
          id: `${idPrefix}_summary`,
          title: 'Delivery Details',
          rows: [
            { label: 'Customer', value: str(rec.customerName) || linkedCust?.name || 'Unknown customer' },
            { label: 'Phone', value: str(rec.customerPhone) || linkedCust?.phone || 'Not recorded' },
            { label: 'Status', value: formatLabel(str(rec.status), DELIVERY_STATUS_LABELS, 'Not recorded'), emphasis: 'strong' },
            { label: 'Assignment mode', value: formatLabel(str(rec.assignmentMode), ASSIGNMENT_MODE_LABELS, 'Not assigned') },
            { label: 'Assigned rider', value: str(rec.assignedToName) || 'Unassigned' },
            { label: 'Location', value: formatLocationSnapshot(rec.destinationSnapshot) },
            { label: 'Instructions', value: str(rec.instructions) || 'None' },
            { label: 'Completion notes', value: str(rec.completionNotes) || 'None' },
            { label: 'Recipient confirmed', value: str(rec.recipientConfirmationName) || 'Not recorded' },
            { label: 'Delivery outcome', value: formatLabel(str(rec.deliveryOutcome), {}, 'Not recorded') },
            { label: 'Collection outcome', value: formatLabel(str(rec.collectionOutcome), {}, 'Not recorded') },
          ],
        },
        {
          id: `${idPrefix}_amounts`,
          title: 'Amounts & Payment',
          rows: [
            { label: 'Order total', value: moneyOr(num(rec.orderTotalMinor) ?? (linkedOrder ? linkedOrder.totalMinor : null)) },
            { label: 'Amount paid', value: moneyOr(num(rec.orderAmountPaidMinor) ?? (linkedOrder ? linkedOrder.amountPaidMinor ?? 0 : null)) },
            { label: 'Balance to collect', value: moneyOr(num(rec.amountToCollectMinor)), emphasis: 'strong' },
            { label: 'Collected on delivery', value: moneyOr(num(rec.collectedTotalMinor)) },
            { label: 'Delivery charge', value: moneyOr(num(rec.deliveryFeeMinor)) },
            { label: 'Payment verification', value: formatLabel(str(rec.paymentVerificationStatus), VERIFICATION_STATUS_LABELS, 'Not recorded') },
          ],
        },
        {
          id: `${idPrefix}_timestamps`,
          title: 'Timestamps',
          rows: [
            { label: 'Created', value: formatDateTime(rec.createdAt) },
            { label: 'Scheduled', value: formatDateTime(rec.scheduledAt) },
            { label: 'Accepted', value: formatDateTime(rec.acceptedAt) },
            { label: 'Started', value: formatDateTime(rec.startedAt) },
            { label: 'Arrived (GPS)', value: formatDateTime(rec.gpsArrivalAt) },
            { label: 'Handover confirmed', value: formatDateTime(rec.handoverConfirmedAt) },
            { label: 'Completed', value: formatDateTime(rec.completedAt) },
            { label: 'Last updated', value: formatDateTime(rec.updatedAt) },
          ],
        },
      ];
      if (linkedOrder) {
        sections.push(buildItemsDetailSection(linkedOrder.items, idPrefix));
        sections.push(buildPaymentsDetailSection(linkedOrder.paymentHistory || [], idPrefix));
      }
      return sections;
    };

    localDetailSections.push(...buildDelDetails(localRec, 'loc'));
    remoteDetailSections.push(...buildDelDetails(remoteRec, 'rem'));
  } else if (conflict.entityType === 'orders') {
    categoryLabel = 'Delivery';
    const deliveryId = str(localRec.deliveryId) || str(remoteRec.deliveryId);
    const linkedDelivery = findLinkedDelivery(deliveryId, related);
    if (deliveryId && !linkedDelivery) {
      missingDataNotes.push('Linked delivery dispatch record is not available on this device.');
    }
    const custLocal = str(localRec.customerName) || linkedCust?.name || 'Unknown customer';
    const custRemote = str(remoteRec.customerName) || linkedCust?.name || 'Unknown customer';
    const customerDisplay =
      custLocal !== 'Unknown customer' ? custLocal : custRemote !== 'Unknown customer' ? custRemote : null;
    title = customerDisplay ? `Delivery for ${customerDisplay}` : 'Unassigned delivery';
    referenceLabel =
      linkedDelivery?.deliveryNumber || str(localRec.orderNumber) || str(remoteRec.orderNumber) || null;
    txTimestamp =
      num(localRec.orderDate) ??
      num(remoteRec.orderDate) ??
      num(localRec.createdAt) ??
      num(remoteRec.createdAt);

    const localItems = parseItems(localRec);
    const remoteItems = parseItems(remoteRec);
    const localPayments = parsePayments(localRec);
    const remotePayments = parsePayments(remoteRec);
    const localTotal = num(localRec.totalMinor);
    const remoteTotal = num(remoteRec.totalMinor);
    const localSub = num(localRec.subtotalMinor) ?? (localItems.length > 0 ? localItems.reduce((s, i) => s + i.lineTotalMinor, 0) : null);
    const remoteSub = num(remoteRec.subtotalMinor) ?? (remoteItems.length > 0 ? remoteItems.reduce((s, i) => s + i.lineTotalMinor, 0) : null);
    const localDisc = num(localRec.discountMinor);
    const remoteDisc = num(remoteRec.discountMinor);
    const localPaid = computeOrderPaid(localRec);
    const remotePaid = computeOrderPaid(remoteRec);
    const localBal = localTotal !== null && localPaid !== null ? Math.max(0, localTotal - localPaid) : null;
    const remoteBal = remoteTotal !== null && remotePaid !== null ? Math.max(0, remoteTotal - remotePaid) : null;
    const statusLocal = formatLabel(str(localRec.status), ORDER_STATUS_LABELS, 'Not recorded');
    const statusRemote = formatLabel(str(remoteRec.status), ORDER_STATUS_LABELS, 'Not recorded');
    const payStatusLocal = formatLabel(str(localRec.paymentStatus), PAYMENT_STATUS_LABELS, 'Not recorded');
    const payStatusRemote = formatLabel(str(remoteRec.paymentStatus), PAYMENT_STATUS_LABELS, 'Not recorded');
    const payVerLocal = formatLabel(str(localRec.paymentVerificationStatus), VERIFICATION_STATUS_LABELS, 'Not recorded');
    const payVerRemote = formatLabel(str(remoteRec.paymentVerificationStatus), VERIFICATION_STATUS_LABELS, 'Not recorded');

    summaryFields.push(
      makeField('customer', 'Customer', custLocal, custRemote),
      makeField('items', 'Products', itemsSummaryLine(localItems), itemsSummaryLine(remoteItems)),
      makeField('subtotal', 'Subtotal', moneyOr(localSub), moneyOr(remoteSub), { isAmount: true })
    );
    if ((localDisc ?? 0) > 0 || (remoteDisc ?? 0) > 0) {
      summaryFields.push(
        makeField('discount', 'Discount', moneyOr(localDisc ?? 0), moneyOr(remoteDisc ?? 0), { isAmount: true })
      );
    }
    summaryFields.push(
      makeField('total', 'Total amount', moneyOr(localTotal), moneyOr(remoteTotal), { isAmount: true }),
      makeField('paid', 'Amount paid', moneyOr(localPaid), moneyOr(remotePaid), { isAmount: true }),
      makeField('balance', 'Outstanding balance', moneyOr(localBal), moneyOr(remoteBal), { isAmount: true }),
      makeField('pay_method', 'Payment method(s)', formatPaymentMethodsSummary(localRec, localPayments), formatPaymentMethodsSummary(remoteRec, remotePayments)),
      makeField('pay_status', 'Payment status', payStatusLocal, payStatusRemote),
      makeField('pay_ver', 'Payment verification', payVerLocal, payVerRemote),
      makeField('status', 'Fulfilment status', statusLocal, statusRemote)
    );
    if (linkedDelivery) {
      const loc = formatLocationSnapshot(linkedDelivery.destinationSnapshot);
      const rider = linkedDelivery.assignedToName || 'Unassigned';
      summaryFields.push(
        makeField('location', 'Delivery location', loc, loc),
        makeField('rider', 'Assigned rider', rider, rider)
      );
    }

    summarizeItemDiffs(localItems, remoteItems, differences);
    if (localTotal !== remoteTotal && (localTotal !== null || remoteTotal !== null)) {
      differences.push(`Total amount changed from ${moneyOr(localTotal)} to ${moneyOr(remoteTotal)}.`);
    }
    if (localDisc !== remoteDisc && ((localDisc ?? 0) > 0 || (remoteDisc ?? 0) > 0)) {
      differences.push(`Discount changed from ${moneyOr(localDisc ?? 0)} to ${moneyOr(remoteDisc ?? 0)}.`);
    }
    if (localPaid !== remotePaid && (localPaid !== null || remotePaid !== null)) {
      differences.push(`Amount paid changed from ${moneyOr(localPaid)} to ${moneyOr(remotePaid)}.`);
    }
    if (payStatusLocal !== payStatusRemote) {
      differences.push(`Payment status differs: ${payStatusLocal} vs ${payStatusRemote}.`);
    }
    if (statusLocal !== statusRemote) {
      differences.push(`Fulfilment status differs: ${statusLocal} vs ${statusRemote}.`);
    }
    summarizePaymentDiffs(localPayments, remotePayments, differences);
    if (str(localRec.notes) !== str(remoteRec.notes)) {
      differences.push('Notes were updated.');
    }
    if (str(localRec.deliveryInstructions) !== str(remoteRec.deliveryInstructions)) {
      differences.push('Delivery instructions were updated.');
    }

    const buildOrderDetails = (rec: Rec, items: SaleLineItem[], payments: PaymentRecord[], idPrefix: string): ConflictDetailSection[] => [
      {
        id: `${idPrefix}_summary`,
        title: 'Summary & Status',
        rows: [
          { label: 'Customer', value: str(rec.customerName) || linkedCust?.name || 'Unknown customer' },
          { label: 'Fulfilment status', value: formatLabel(str(rec.status), ORDER_STATUS_LABELS, 'Not recorded'), emphasis: 'strong' },
          { label: 'Payment status', value: formatLabel(str(rec.paymentStatus), PAYMENT_STATUS_LABELS, 'Not recorded') },
          { label: 'Payment verification', value: formatLabel(str(rec.paymentVerificationStatus), VERIFICATION_STATUS_LABELS, 'Not recorded') },
          { label: 'Subtotal', value: moneyOr(num(rec.subtotalMinor)) },
          { label: 'Discount', value: moneyOr(num(rec.discountMinor) ?? 0) },
          { label: 'Total amount', value: moneyOr(num(rec.totalMinor)), emphasis: 'strong' },
          { label: 'Amount paid', value: moneyOr(computeOrderPaid(rec)) },
          { label: 'Delivery instructions', value: str(rec.deliveryInstructions) || 'None' },
          { label: 'Notes', value: str(rec.notes) || 'None' },
          { label: 'Transaction date', value: formatDateTime(rec.orderDate ?? rec.createdAt) },
          { label: 'Fulfilled at', value: formatDateTime(rec.fulfilledAt) },
          { label: 'Cancelled at', value: formatDateTime(rec.cancelledAt) },
          ...(str(rec.cancelReason) ? [{ label: 'Cancel reason', value: str(rec.cancelReason)! }] : []),
          ...(linkedDelivery
            ? [
                { label: 'Delivery status', value: formatLabel(linkedDelivery.status, DELIVERY_STATUS_LABELS, 'Not recorded') },
                { label: 'Assigned rider', value: linkedDelivery.assignedToName || 'Unassigned' },
                { label: 'Delivery location', value: formatLocationSnapshot(linkedDelivery.destinationSnapshot) },
              ]
            : []),
        ],
      },
      buildItemsDetailSection(items, idPrefix),
      buildPaymentsDetailSection(payments, idPrefix),
    ];

    localDetailSections.push(...buildOrderDetails(localRec, localItems, localPayments, 'loc'));
    remoteDetailSections.push(...buildOrderDetails(remoteRec, remoteItems, remotePayments, 'rem'));
  } else if (conflict.entityType === 'sales') {
    categoryLabel = 'Sale';
    const deliveryId = str(localRec.deliveryId) || str(remoteRec.deliveryId);
    const linkedDelivery = findLinkedDelivery(deliveryId, related);
    const custLocal = str(localRec.customerName) || linkedCust?.name || 'Walk-in customer';
    const custRemote = str(remoteRec.customerName) || linkedCust?.name || 'Walk-in customer';
    const displayCust = str(localRec.customerName) || str(remoteRec.customerName) || linkedCust?.name;
    title = displayCust ? `Sale to ${displayCust}` : 'Sale (Walk-in customer)';
    referenceLabel =
      str(localRec.receiptNumber) ||
      str(remoteRec.receiptNumber) ||
      str(localRec.saleNumber) ||
      str(remoteRec.saleNumber) ||
      null;
    txTimestamp =
      num(localRec.saleDate) ??
      num(remoteRec.saleDate) ??
      num(localRec.createdAt) ??
      num(remoteRec.createdAt);

    const localItems = parseItems(localRec);
    const remoteItems = parseItems(remoteRec);
    const localPayments = parsePayments(localRec);
    const remotePayments = parsePayments(remoteRec);
    const localTotal = num(localRec.totalMinor);
    const remoteTotal = num(remoteRec.totalMinor);
    const localSub = num(localRec.subtotalMinor);
    const remoteSub = num(remoteRec.subtotalMinor);
    const localDisc = num(localRec.discountMinor);
    const remoteDisc = num(remoteRec.discountMinor);
    const localPaid = num(localRec.amountPaidMinor);
    const remotePaid = num(remoteRec.amountPaidMinor);
    const localBal = localTotal !== null && localPaid !== null ? Math.max(0, localTotal - localPaid) : null;
    const remoteBal = remoteTotal !== null && remotePaid !== null ? Math.max(0, remoteTotal - remotePaid) : null;
    const payStatusLocal = formatLabel(str(localRec.paymentStatus), PAYMENT_STATUS_LABELS, 'Not recorded');
    const payStatusRemote = formatLabel(str(remoteRec.paymentStatus), PAYMENT_STATUS_LABELS, 'Not recorded');

    summaryFields.push(
      makeField('customer', 'Customer', custLocal, custRemote),
      makeField('items', 'Products', itemsSummaryLine(localItems), itemsSummaryLine(remoteItems)),
      makeField('subtotal', 'Subtotal', moneyOr(localSub), moneyOr(remoteSub), { isAmount: true })
    );
    if ((localDisc ?? 0) > 0 || (remoteDisc ?? 0) > 0) {
      summaryFields.push(
        makeField('discount', 'Discount', moneyOr(localDisc ?? 0), moneyOr(remoteDisc ?? 0), { isAmount: true })
      );
    }
    summaryFields.push(
      makeField('total', 'Total amount', moneyOr(localTotal), moneyOr(remoteTotal), { isAmount: true }),
      makeField('paid', 'Amount paid', moneyOr(localPaid), moneyOr(remotePaid), { isAmount: true }),
      makeField('balance', 'Outstanding balance', moneyOr(localBal), moneyOr(remoteBal), { isAmount: true }),
      makeField('pay_method', 'Payment method(s)', formatPaymentMethodsSummary(localRec, localPayments), formatPaymentMethodsSummary(remoteRec, remotePayments)),
      makeField('pay_status', 'Payment status', payStatusLocal, payStatusRemote),
      makeField('payments_count', 'Payment entries', `${localPayments.length} recorded`, `${remotePayments.length} recorded`)
    );
    if (linkedDelivery) {
      summaryFields.push(
        makeField(
          'del_status',
          'Delivery status',
          formatLabel(linkedDelivery.status, DELIVERY_STATUS_LABELS, 'Not recorded'),
          formatLabel(linkedDelivery.status, DELIVERY_STATUS_LABELS, 'Not recorded')
        )
      );
    }

    summarizeItemDiffs(localItems, remoteItems, differences);
    if (localTotal !== remoteTotal && (localTotal !== null || remoteTotal !== null)) {
      differences.push(`Total amount changed from ${moneyOr(localTotal)} to ${moneyOr(remoteTotal)}.`);
    }
    if (localPaid !== remotePaid && (localPaid !== null || remotePaid !== null)) {
      differences.push(`Amount paid changed from ${moneyOr(localPaid)} to ${moneyOr(remotePaid)}.`);
    }
    if (payStatusLocal !== payStatusRemote) {
      differences.push(`Payment status differs: ${payStatusLocal} vs ${payStatusRemote}.`);
    }
    summarizePaymentDiffs(localPayments, remotePayments, differences);
    if (str(localRec.mpesaReference) !== str(remoteRec.mpesaReference)) {
      differences.push('M-Pesa reference differs between the two versions.');
    }
    if (str(localRec.notes) !== str(remoteRec.notes)) {
      differences.push('Sale notes were updated.');
    }

    const buildSaleDetails = (rec: Rec, items: SaleLineItem[], payments: PaymentRecord[], idPrefix: string): ConflictDetailSection[] => [
      {
        id: `${idPrefix}_summary`,
        title: 'Sale Summary',
        rows: [
          { label: 'Customer', value: str(rec.customerName) || 'Walk-in customer' },
          { label: 'Source', value: formatLabel(str(rec.source), { standard: 'Standard sale', pos: 'POS checkout', csv_import: 'CSV import', order_conversion: 'Converted delivery' }, 'Standard sale') },
          { label: 'Subtotal', value: moneyOr(num(rec.subtotalMinor)) },
          { label: 'Discount', value: moneyOr(num(rec.discountMinor) ?? 0) },
          { label: 'Total amount', value: moneyOr(num(rec.totalMinor)), emphasis: 'strong' },
          { label: 'Amount paid', value: moneyOr(num(rec.amountPaidMinor)) },
          { label: 'Payment status', value: formatLabel(str(rec.paymentStatus), PAYMENT_STATUS_LABELS, 'Not recorded') },
          { label: 'M-Pesa reference', value: str(rec.mpesaReference) || 'None' },
          { label: 'Stock deducted', value: bool(rec.inventoryDeducted) === null ? 'Not recorded' : rec.inventoryDeducted ? 'Yes' : 'No' },
          { label: 'Notes', value: str(rec.notes) || 'None' },
          { label: 'Transaction date', value: formatDateTime(rec.saleDate ?? rec.createdAt) },
          { label: 'Last updated', value: formatDateTime(rec.updatedAt) },
        ],
      },
      buildItemsDetailSection(items, idPrefix),
      buildPaymentsDetailSection(payments, idPrefix),
    ];

    localDetailSections.push(...buildSaleDetails(localRec, localItems, localPayments, 'loc'));
    remoteDetailSections.push(...buildSaleDetails(remoteRec, remoteItems, remotePayments, 'rem'));
  } else if (conflict.entityType === 'inventoryMovements') {
    const isPurchase =
      str(localRec.type) === 'purchase' ||
      str(remoteRec.type) === 'purchase' ||
      isPresent(localRec.supplier) ||
      isPresent(remoteRec.supplier);
    categoryLabel = isPurchase ? 'Purchase' : 'Stock Movement';
    const prodId = str(localRec.productId) || str(remoteRec.productId);
    const linkedProd = findLinkedProduct(prodId, related);
    if (prodId && !linkedProd && !str(localRec.productName) && !str(remoteRec.productName)) {
      missingDataNotes.push('Linked product record is not available on this device.');
    }
    const supplier = str(localRec.supplier) || str(remoteRec.supplier);
    const prodName = str(localRec.productName) || str(remoteRec.productName) || linkedProd?.name || 'Unknown product';
    title = isPurchase
      ? supplier
        ? `Purchase from ${supplier}`
        : `Purchase: ${prodName}`
      : `Stock update: ${prodName}`;
    txTimestamp = num(localRec.timestamp) ?? num(remoteRec.timestamp) ?? num(localRec.updatedAt) ?? num(remoteRec.updatedAt);

    const localItems = parseItems(localRec);
    const remoteItems = parseItems(remoteRec);
    const lQty = num(localRec.quantityDelta);
    const rQty = num(remoteRec.quantityDelta);
    const lCost = num(localRec.unitCostMinorSnapshot);
    const rCost = num(remoteRec.unitCostMinorSnapshot);
    const lTotal =
      num(localRec.totalMinor) ??
      (lQty !== null && lCost !== null ? Math.round(Math.abs(lQty) * lCost) : null);
    const rTotal =
      num(remoteRec.totalMinor) ??
      (rQty !== null && rCost !== null ? Math.round(Math.abs(rQty) * rCost) : null);

    if (supplier || isPurchase) {
      summaryFields.push(
        makeField('supplier', 'Supplier', str(localRec.supplier) || 'Not recorded', str(remoteRec.supplier) || 'Not recorded')
      );
    }
    if (localItems.length > 0 || remoteItems.length > 0) {
      summaryFields.push(
        makeField('items', 'Products', itemsSummaryLine(localItems), itemsSummaryLine(remoteItems))
      );
      summarizeItemDiffs(localItems, remoteItems, differences);
    } else {
      summaryFields.push(
        makeField('product', 'Product', str(localRec.productName) || linkedProd?.name || 'Unknown product', str(remoteRec.productName) || linkedProd?.name || 'Unknown product'),
        makeField('qty', 'Quantity change', lQty === null ? 'Not recorded' : `${lQty > 0 ? '+' : ''}${lQty}`, rQty === null ? 'Not recorded' : `${rQty > 0 ? '+' : ''}${rQty}`),
        makeField('unit_cost', 'Unit cost', moneyOr(lCost), moneyOr(rCost), { isAmount: true })
      );
      if (lQty !== rQty && (lQty !== null || rQty !== null)) {
        differences.push(`Quantity changed from ${lQty ?? 'not recorded'} to ${rQty ?? 'not recorded'}.`);
      }
      if (lCost !== rCost && (lCost !== null || rCost !== null)) {
        differences.push(`Unit cost changed from ${moneyOr(lCost)} to ${moneyOr(rCost)}.`);
      }
    }
    summaryFields.push(
      makeField('total', isPurchase ? 'Total purchase amount' : 'Estimated value', moneyOr(lTotal), moneyOr(rTotal), { isAmount: true }),
      makeField('type', 'Movement type', formatLabel(str(localRec.type), MOVEMENT_TYPE_LABELS, 'Not recorded'), formatLabel(str(remoteRec.type), MOVEMENT_TYPE_LABELS, 'Not recorded')),
      makeField('stock_after', 'Stock after movement', num(localRec.newStock) !== null ? String(localRec.newStock) : 'Not recorded', num(remoteRec.newStock) !== null ? String(remoteRec.newStock) : 'Not recorded')
    );
    if (isPurchase && (isPresent(localRec.paymentStatus) || isPresent(remoteRec.paymentStatus))) {
      summaryFields.push(
        makeField('pay_status', 'Payment status', formatLabel(str(localRec.paymentStatus), PAYMENT_STATUS_LABELS, 'Not recorded'), formatLabel(str(remoteRec.paymentStatus), PAYMENT_STATUS_LABELS, 'Not recorded'))
      );
    }
    if (lTotal !== rTotal && (lTotal !== null || rTotal !== null)) {
      differences.push(`Total amount changed from ${moneyOr(lTotal)} to ${moneyOr(rTotal)}.`);
    }
    if (str(localRec.supplier) !== str(remoteRec.supplier)) {
      differences.push('Supplier name was updated.');
    }
    if (str(localRec.reason) !== str(remoteRec.reason)) {
      differences.push('Reason / description differs between the two versions.');
    }

    const buildMovDetails = (rec: Rec, items: SaleLineItem[], idPrefix: string): ConflictDetailSection[] => {
      const sections: ConflictDetailSection[] = [
        {
          id: `${idPrefix}_mov`,
          title: isPurchase ? 'Purchase Details' : 'Stock Movement Details',
          rows: [
            { label: 'Product', value: str(rec.productName) || linkedProd?.name || 'Unknown product' },
            { label: 'Supplier', value: str(rec.supplier) || 'Not recorded' },
            { label: 'Movement type', value: formatLabel(str(rec.type), MOVEMENT_TYPE_LABELS, 'Not recorded') },
            { label: 'Quantity change', value: num(rec.quantityDelta) !== null ? String(rec.quantityDelta) : 'Not recorded', emphasis: 'strong' },
            { label: 'Previous stock', value: num(rec.previousStock) !== null ? String(rec.previousStock) : 'Not recorded' },
            { label: 'New stock', value: num(rec.newStock) !== null ? String(rec.newStock) : 'Not recorded' },
            { label: 'Unit cost', value: moneyOr(num(rec.unitCostMinorSnapshot)) },
            { label: 'Reason', value: str(rec.reason) || 'None' },
            { label: 'Recorded by', value: str(rec.actorName) || 'Not recorded' },
            { label: 'Date', value: formatDateTime(rec.timestamp ?? rec.updatedAt) },
          ],
        },
      ];
      if (items.length > 0) sections.push(buildItemsDetailSection(items, idPrefix));
      return sections;
    };

    localDetailSections.push(...buildMovDetails(localRec, localItems, 'loc'));
    remoteDetailSections.push(...buildMovDetails(remoteRec, remoteItems, 'rem'));
  } else if (conflict.entityType === 'customers') {
    categoryLabel = 'Customer';
    const nameLocal = str(localRec.name) || 'Unknown customer';
    const nameRemote = str(remoteRec.name) || 'Unknown customer';
    const dispName = nameLocal !== 'Unknown customer' ? nameLocal : nameRemote !== 'Unknown customer' ? nameRemote : null;
    title = dispName ? `Customer: ${dispName}` : 'Unknown customer';
    txTimestamp = num(localRec.updatedAt) ?? num(remoteRec.updatedAt) ?? num(localRec.createdAt) ?? num(remoteRec.createdAt);

    const locLocal = formatCustomerLocation(localRec);
    const locRemote = formatCustomerLocation(remoteRec);
    summaryFields.push(
      makeField('name', 'Customer name', nameLocal, nameRemote),
      makeField('biz', 'Business name', str(localRec.businessName) || 'Not recorded', str(remoteRec.businessName) || 'Not recorded'),
      makeField('phone', 'Phone number', str(localRec.phone) || 'Not recorded', str(remoteRec.phone) || 'Not recorded'),
      makeField('alt_phone', 'Alternative phone', str(localRec.alternativePhone) || 'None', str(remoteRec.alternativePhone) || 'None'),
      makeField('email', 'Email', str(localRec.email) || 'None', str(remoteRec.email) || 'None'),
      makeField('balance', 'Outstanding balance', moneyOr(num(localRec.outstandingBalanceMinor)), moneyOr(num(remoteRec.outstandingBalanceMinor)), { isAmount: true }),
      makeField('location', 'Saved location', locLocal, locRemote)
    );

    if (nameLocal !== nameRemote) differences.push(`Customer name changed from "${nameLocal}" to "${nameRemote}".`);
    if (str(localRec.phone) !== str(remoteRec.phone)) differences.push('Customer phone number was updated.');
    if (str(localRec.alternativePhone) !== str(remoteRec.alternativePhone)) differences.push('Alternative phone number was updated.');
    if (str(localRec.email) !== str(remoteRec.email)) differences.push('Customer email address was updated.');
    if (num(localRec.outstandingBalanceMinor) !== num(remoteRec.outstandingBalanceMinor)) {
      differences.push(`Outstanding balance changed from ${moneyOr(num(localRec.outstandingBalanceMinor))} to ${moneyOr(num(remoteRec.outstandingBalanceMinor))}.`);
    }
    if (locLocal !== locRemote) differences.push('Saved delivery location differs between the two versions.');
    if (str(localRec.notes) !== str(remoteRec.notes)) differences.push('Customer notes were updated.');

    const buildCustDetails = (rec: Rec, idPrefix: string): ConflictDetailSection[] => [
      {
        id: `${idPrefix}_cust`,
        title: 'Customer Profile',
        rows: [
          { label: 'Name', value: str(rec.name) || 'Unknown customer' },
          { label: 'Business name', value: str(rec.businessName) || 'Not recorded' },
          { label: 'Category', value: str(rec.category) || 'Not recorded' },
          { label: 'Phone', value: str(rec.phone) || 'Not recorded' },
          { label: 'Alternative phone', value: str(rec.alternativePhone) || 'None' },
          { label: 'Email', value: str(rec.email) || 'None' },
          { label: 'Outstanding balance', value: moneyOr(num(rec.outstandingBalanceMinor)), emphasis: 'strong' },
          { label: 'Location', value: formatCustomerLocation(rec) },
          { label: 'Description', value: str(rec.locationDescription) || 'None' },
          { label: 'Notes', value: str(rec.notes) || 'None' },
          { label: 'Last updated', value: formatDateTime(rec.updatedAt) },
        ],
      },
    ];
    localDetailSections.push(...buildCustDetails(localRec, 'loc'));
    remoteDetailSections.push(...buildCustDetails(remoteRec, 'rem'));
  } else if (conflict.entityType === 'products') {
    categoryLabel = 'Product';
    const nameLocal = str(localRec.name) || 'Unknown product';
    const nameRemote = str(remoteRec.name) || 'Unknown product';
    const dispName = nameLocal !== 'Unknown product' ? nameLocal : nameRemote !== 'Unknown product' ? nameRemote : null;
    title = dispName ? `Product: ${dispName}` : 'Unknown product';
    txTimestamp = num(localRec.updatedAt) ?? num(remoteRec.updatedAt) ?? num(localRec.createdAt) ?? num(remoteRec.createdAt);

    summaryFields.push(
      makeField('name', 'Product name', nameLocal, nameRemote),
      makeField('price', 'Selling price', moneyOr(num(localRec.sellingPriceMinor)), moneyOr(num(remoteRec.sellingPriceMinor)), { isAmount: true }),
      makeField('cost', 'Purchase / unit cost', moneyOr(num(localRec.costPriceMinor)), moneyOr(num(remoteRec.costPriceMinor)), { isAmount: true }),
      makeField('stock', 'Stock quantity', num(localRec.stockQuantity) !== null ? String(localRec.stockQuantity) : 'Not tracked', num(remoteRec.stockQuantity) !== null ? String(remoteRec.stockQuantity) : 'Not tracked'),
      makeField('unit', 'Unit', str(localRec.unit) || 'Not recorded', str(remoteRec.unit) || 'Not recorded'),
      makeField('category', 'Category', str(localRec.category) || 'None', str(remoteRec.category) || 'None'),
      makeField('active', 'Catalog status', bool(localRec.active) === false ? 'Inactive' : 'Active', bool(remoteRec.active) === false ? 'Inactive' : 'Active')
    );

    if (nameLocal !== nameRemote) differences.push(`Product name changed from "${nameLocal}" to "${nameRemote}".`);
    if (num(localRec.sellingPriceMinor) !== num(remoteRec.sellingPriceMinor)) {
      differences.push(`Selling price changed from ${moneyOr(num(localRec.sellingPriceMinor))} to ${moneyOr(num(remoteRec.sellingPriceMinor))}.`);
    }
    if (num(localRec.costPriceMinor) !== num(remoteRec.costPriceMinor)) {
      differences.push(`Unit cost changed from ${moneyOr(num(localRec.costPriceMinor))} to ${moneyOr(num(remoteRec.costPriceMinor))}.`);
    }
    if (num(localRec.stockQuantity) !== num(remoteRec.stockQuantity)) {
      differences.push(`Stock quantity changed from ${num(localRec.stockQuantity) ?? 'not tracked'} to ${num(remoteRec.stockQuantity) ?? 'not tracked'}.`);
    }
    if (bool(localRec.active) !== bool(remoteRec.active)) {
      differences.push('Catalog active/inactive status differs.');
    }
    if (str(localRec.supplier) !== str(remoteRec.supplier)) {
      differences.push('Supplier information was updated.');
    }

    const buildProdDetails = (rec: Rec, idPrefix: string): ConflictDetailSection[] => [
      {
        id: `${idPrefix}_prod`,
        title: 'Product Details',
        rows: [
          { label: 'Name', value: str(rec.name) || 'Unknown product' },
          { label: 'SKU', value: str(rec.sku) || 'None' },
          { label: 'Barcode', value: str(rec.barcode) || 'None' },
          { label: 'Category', value: str(rec.category) || 'None' },
          { label: 'Supplier', value: str(rec.supplier) || 'Not recorded' },
          { label: 'Selling price', value: moneyOr(num(rec.sellingPriceMinor)), emphasis: 'strong' },
          { label: 'Unit cost', value: moneyOr(num(rec.costPriceMinor)) },
          { label: 'Unit', value: str(rec.unit) || 'Not recorded' },
          { label: 'Track stock', value: bool(rec.trackInventory) ? 'Yes' : 'No' },
          { label: 'Stock quantity', value: num(rec.stockQuantity) !== null ? String(rec.stockQuantity) : 'Not tracked' },
          { label: 'Reorder alert level', value: num(rec.reorderThreshold) !== null ? String(rec.reorderThreshold) : 'None' },
          { label: 'Description', value: str(rec.description) || 'None' },
          { label: 'Last updated', value: formatDateTime(rec.updatedAt) },
        ],
      },
    ];
    localDetailSections.push(...buildProdDetails(localRec, 'loc'));
    remoteDetailSections.push(...buildProdDetails(remoteRec, 'rem'));
  } else if (conflict.entityType === 'expenses') {
    categoryLabel = 'Expense';
    const nameLocal = str(localRec.name) || str(remoteRec.name) || 'Business expense';
    const sup = str(localRec.supplier) || str(remoteRec.supplier);
    title = sup ? `Expense: ${nameLocal} (${sup})` : `Expense: ${nameLocal}`;
    txTimestamp = num(localRec.expenseDate) ?? num(remoteRec.expenseDate) ?? num(localRec.createdAt) ?? num(remoteRec.createdAt);

    summaryFields.push(
      makeField('name', 'Expense name', str(localRec.name) || 'Not recorded', str(remoteRec.name) || 'Not recorded'),
      makeField('category', 'Category', str(localRec.category) || 'Not recorded', str(remoteRec.category) || 'Not recorded'),
      makeField('amount', 'Amount', moneyOr(num(localRec.amountMinor)), moneyOr(num(remoteRec.amountMinor)), { isAmount: true }),
      makeField('supplier', 'Supplier / Payee', str(localRec.supplier) || 'Not recorded', str(remoteRec.supplier) || 'Not recorded'),
      makeField('method', 'Payment method', formatLabel(str(localRec.paymentMethod), PAYMENT_METHOD_LABELS, 'Not recorded'), formatLabel(str(remoteRec.paymentMethod), PAYMENT_METHOD_LABELS, 'Not recorded')),
      makeField('ref', 'Reference', str(localRec.referenceNumber) || 'None', str(remoteRec.referenceNumber) || 'None')
    );

    if (num(localRec.amountMinor) !== num(remoteRec.amountMinor)) {
      differences.push(`Amount changed from ${moneyOr(num(localRec.amountMinor))} to ${moneyOr(num(remoteRec.amountMinor))}.`);
    }
    if (str(localRec.category) !== str(remoteRec.category)) differences.push('Expense category differs.');
    if (str(localRec.supplier) !== str(remoteRec.supplier)) differences.push('Supplier / payee was updated.');
    if (str(localRec.description) !== str(remoteRec.description)) differences.push('Expense description was updated.');

    const buildExpDetails = (rec: Rec, idPrefix: string): ConflictDetailSection[] => [
      {
        id: `${idPrefix}_exp`,
        title: 'Expense Details',
        rows: [
          { label: 'Name', value: str(rec.name) || 'Not recorded' },
          { label: 'Category', value: str(rec.category) || 'Not recorded' },
          { label: 'Amount', value: moneyOr(num(rec.amountMinor)), emphasis: 'strong' },
          { label: 'Supplier / Payee', value: str(rec.supplier) || 'Not recorded' },
          { label: 'Payment method', value: formatLabel(str(rec.paymentMethod), PAYMENT_METHOD_LABELS, 'Not recorded') },
          { label: 'Reference', value: str(rec.referenceNumber) || 'None' },
          { label: 'Description', value: str(rec.description) || 'None' },
          { label: 'Date', value: formatDateTime(rec.expenseDate ?? rec.createdAt) },
        ],
      },
    ];
    localDetailSections.push(...buildExpDetails(localRec, 'loc'));
    remoteDetailSections.push(...buildExpDetails(remoteRec, 'rem'));
  } else {
    // Generic safe fallback for profile, depot, location photo, history, etc.
    const mapCategory: Record<string, string> = {
      businessProfile: 'Business Profile',
      depotLocation: 'Depot Location',
      locationPhotos: 'Location Photo',
      csvImports: 'CSV Import',
      deliveryCollections: 'Delivery Payment',
      locationHistory: 'Location History',
      assignmentHistory: 'Assignment History',
      communicationLogs: 'Message Log',
    };
    categoryLabel = mapCategory[conflict.entityType] || 'Record';
    const labelName =
      str(localRec.businessName) ||
      str(remoteRec.businessName) ||
      str(localRec.fileName) ||
      str(remoteRec.fileName) ||
      str(localRec.label) ||
      str(remoteRec.label) ||
      str(localRec.physicalAddress) ||
      str(remoteRec.physicalAddress) ||
      linkedCust?.name ||
      null;
    title = labelName ? `${categoryLabel}: ${labelName}` : categoryLabel;
    txTimestamp = num(localRec.updatedAt) ?? num(remoteRec.updatedAt) ?? num(localRec.timestamp) ?? num(remoteRec.timestamp);

    const ignore = new Set(['id', 'businessId', 'version', 'updatedAt', 'createdAt', 'dataUrl', 'thumbnailDataUrl']);
    const keys = Array.from(new Set([...Object.keys(localRec), ...Object.keys(remoteRec)])).filter(
      (k) => !ignore.has(k)
    );
    const fmtGeneric = (v: unknown): string => {
      if (!isPresent(v)) return 'Not recorded';
      if (typeof v === 'boolean') return v ? 'Yes' : 'No';
      if (typeof v === 'number') return String(v);
      if (typeof v === 'string') return v;
      if (Array.isArray(v)) return `${v.length} entries`;
      return 'Details saved';
    };
    for (const k of keys.slice(0, 8)) {
      const label = k
        .replace(/([A-Z])/g, ' $1')
        .replace(/_/g, ' ')
        .replace(/^\w/, (c) => c.toUpperCase());
      const lv = fmtGeneric(localRec[k]);
      const rv = fmtGeneric(remoteRec[k]);
      summaryFields.push(makeField(k, label, lv, rv));
      if (lv !== rv) {
        differences.push(`${label} differs between the two versions.`);
      }
    }
    const buildGenDetails = (rec: Rec, idPrefix: string): ConflictDetailSection[] => [
      {
        id: `${idPrefix}_gen`,
        title: `${categoryLabel} Details`,
        rows: keys.map((k) => ({
          label: k
            .replace(/([A-Z])/g, ' $1')
            .replace(/_/g, ' ')
            .replace(/^\w/, (c) => c.toUpperCase()),
          value: fmtGeneric(rec[k]),
        })),
      },
    ];
    localDetailSections.push(...buildGenDetails(localRec, 'loc'));
    remoteDetailSections.push(...buildGenDetails(remoteRec, 'rem'));
  }

  // Drop empty/irrelevant rows that are unavailable on both sides (keep essential identifier/status/total rows)
  const alwaysKeep = new Set(['customer', 'supplier', 'name', 'total', 'status', 'pay_status', 'location', 'price', 'amount']);
  summaryFields = summaryFields.filter(
    (f) => alwaysKeep.has(f.key) || f.differs || !isMissingText(f.localValue) || !isMissingText(f.remoteValue)
  );

  // Deduplicate difference messages
  const uniqueDiffs = Array.from(new Set(differences));
  const hasBusinessDifferences =
    uniqueDiffs.length > 0 || summaryFields.some((f) => f.differs);

  if (!hasBusinessDifferences) {
    uniqueDiffs.push(
      'No meaningful business-field differences found — the versions differ only in metadata or timestamps.'
    );
  } else if (uniqueDiffs.length === 0) {
    const changedLabels = summaryFields.filter((f) => f.differs).map((f) => f.label);
    if (changedLabels.length > 0) {
      uniqueDiffs.push(`Differences found in: ${changedLabels.join(', ')}.`);
    }
  }

  const transactionDateLabel = formatDateOnly(txTimestamp);
  const transactionTimeLabel = formatTimeOnly(txTimestamp);
  subtitle = `${categoryLabel} · ${transactionDateLabel}`;

  const supportsDirectResolution = HANDLED_BY_ENGINE.has(conflict.entityType);
  const resolutionWarning = supportsDirectResolution
    ? null
    : 'This record type is not automatically written back by the standard conflict resolver. Please review carefully before continuing.';

  const pickFieldValue = (keys: string[]): string | null => {
    for (const key of keys) {
      const f = summaryFields.find((item) => item.key === key);
      if (!f) continue;
      if (!isMissingText(f.localValue)) return f.localValue;
      if (!isMissingText(f.remoteValue)) return f.remoteValue;
    }
    return null;
  };

  const primaryLine = (() => {
    if (conflict.entityType === 'deliveries' || conflict.entityType === 'sales' || conflict.entityType === 'orders') {
      const cust = pickFieldValue(['customer']);
      return cust ? `${categoryLabel} · ${cust}` : title;
    }
    if (conflict.entityType === 'inventoryMovements') {
      const supplier = pickFieldValue(['supplier']);
      if (categoryLabel === 'Purchase' && supplier) {
        return `${categoryLabel} · ${supplier}`;
      }
      return title;
    }
    if (conflict.entityType === 'products') {
      const name = pickFieldValue(['name']);
      return name ? `Product · ${name}` : title;
    }
    if (conflict.entityType === 'customers') {
      const name = pickFieldValue(['name', 'customer']);
      return name ? `Customer · ${name}` : title;
    }
    return title.startsWith(categoryLabel) ? title : `${categoryLabel} · ${title}`;
  })();

  const amountLabel = (() => {
    const raw = pickFieldValue(['total', 'amount', 'price']);
    if (!raw) return null;
    if (/\bNot recorded\b|\bUnavailable\b|\bNot set\b/i.test(raw)) return null;
    return raw;
  })();

  const metaParts: string[] = [];
  if (conflict.entityType === 'products') {
    const sku = pickFieldValue(['sku', 'category', 'unit']);
    if (sku) metaParts.push(sku);
    const stock = pickFieldValue(['stock']);
    if (stock) metaParts.push(`Stock ${stock}`);
  } else if (conflict.entityType === 'customers') {
    const phone = pickFieldValue(['phone']);
    if (phone) metaParts.push(phone);
    const loc = pickFieldValue(['location']);
    if (loc) metaParts.push(loc);
    if (metaParts.length === 0 && transactionDateLabel !== 'Date not recorded') {
      metaParts.push(transactionDateLabel);
    }
  } else if (transactionDateLabel !== 'Date not recorded') {
    metaParts.push(transactionDateLabel);
  }
  if (amountLabel) {
    metaParts.push(amountLabel);
  }
  const metaLine =
    metaParts.length > 0 ? metaParts.join(' · ') : `${uniqueDiffs.length} difference${uniqueDiffs.length === 1 ? '' : 's'} to review`;

  return {
    conflictId: conflict.id,
    entityType: conflict.entityType,
    categoryLabel,
    title,
    subtitle,
    referenceLabel,
    transactionDateLabel,
    transactionTimeLabel,
    statusLabel: 'Needs review',
    newerSide,
    local: {
      side: 'local',
      label: 'This Device',
      sublabel: 'Local version',
      versionLabel: `Version ${conflict.localVersion}`,
      updatedAt: localTs,
      updatedAtLabel: formatDateTime(localTs),
      isNewer: newerSide === 'local',
      detailSections: localDetailSections,
    },
    remote: {
      side: 'remote',
      label: 'Cloud Copy',
      sublabel: 'Server version',
      versionLabel: `Version ${conflict.remoteVersion}`,
      updatedAt: remoteTs,
      updatedAtLabel: formatDateTime(remoteTs),
      isNewer: newerSide === 'remote',
      detailSections: remoteDetailSections,
    },
    summaryFields,
    differences: uniqueDiffs,
    hasBusinessDifferences,
    missingDataNotes,
    supportsDirectResolution,
    keepLocalConsequence:
      'Retains the device version locally, increments its version above the cloud version, clears the conflicting pending upload, and queues an upload so the cloud copy is replaced when online.',
    useRemoteConsequence:
      'Retains the cloud version, replaces the copy saved on this device with the cloud version, and discards the conflicting pending upload from this device.',
    resolutionWarning,
    collapsedSummary: {
      primaryLine,
      metaLine,
      amountLabel,
    },
  };
}
