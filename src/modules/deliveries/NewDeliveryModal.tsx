import React, { useEffect, useMemo, useState } from 'react';
import { GlassSelect } from '../../components/GlassSelect';
import { ModalSheet } from '../../components/ModalSheet';
import { useApp } from '../../core/AppContext';
import {
  classifySubmittedPayment,
  getDeterministicPaymentRecordId,
} from '../../core/deliveryWorkflow';
import { formatMoney, toMinorUnits } from '../../core/money';
import type {
  Customer,
  Delivery,
  Order,
  PaymentMethod,
  PaymentRecord,
  PaymentStatus,
  Product,
  SaleLineItem,
} from '../../core/types';
import { clampString, generateId, generateSequenceNumber, LIMITS } from '../../core/validation';
import { LineItemsEditor } from './LineItemsEditor';

const getOrderAmountPaidMinor = (o: Order): number => o.amountPaidMinor ?? 0;

const getOrderPaymentStatus = (o: Order): PaymentStatus => {
  if (o.paymentStatus) return o.paymentStatus;
  const paid = getOrderAmountPaidMinor(o);
  if (o.totalMinor > 0 && paid >= o.totalMinor) return 'paid';
  if (paid > 0) return 'partial';
  return 'unpaid';
};

export interface NewDeliveryModalProps {
  open: boolean;
  customers: Customer[];
  products: Product[];
  defaultCustomer?: Customer | null;
  editingOrder?: Order | null;
  repeatFromOrder?: Order | null;
  onClose: () => void;
  onSave: (order: Order, customerBalanceDeltaMinor: number, delivery: Delivery | null) => Promise<void>;
}

/**
 * Single authoritative New Delivery creation experience (previously CreateOrderModal inside Customer Details).
 * Reused verbatim from Customer Details, Deliveries, and Sales edit/repeat actions so every entry point
 * shares identical screens, layout, validation, duplicate guards, payment classification, and persistence.
 */
export const NewDeliveryModal: React.FC<NewDeliveryModalProps> = ({
  open,
  customers,
  products,
  defaultCustomer = null,
  editingOrder = null,
  repeatFromOrder = null,
  onClose,
  onSave,
}) => {
  const { saveProduct } = useApp();
  const [customerId, setCustomerId] = useState(defaultCustomer?.id || '');
  const [items, setItems] = useState<SaleLineItem[]>([]);
  const [discountInput, setDiscountInput] = useState('0');
  const [initialPaymentStatus, setInitialPaymentStatus] = useState<PaymentStatus>('unpaid');
  const [initialMethod, setInitialMethod] = useState<PaymentMethod>('mpesa');
  const [initialPaidInput, setInitialPaidInput] = useState('');
  const [initialRef, setInitialRef] = useState('');
  const [deliveryRequired, setDeliveryRequired] = useState(true);
  const [instructions, setInstructions] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draftOrderIdRef = React.useRef<string | null>(null);
  const draftDeliveryIdRef = React.useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    draftOrderIdRef.current = editingOrder?.id || null;
    draftDeliveryIdRef.current = editingOrder?.deliveryId || null;
    if (editingOrder) {
      setCustomerId(editingOrder.customerId);
      setItems(editingOrder.items.map((i) => ({ ...i })));
      setDiscountInput(editingOrder.discountMinor ? String(editingOrder.discountMinor / 100) : '0');
      setInitialPaymentStatus(getOrderPaymentStatus(editingOrder));
      setInitialPaidInput(
        editingOrder.amountPaidMinor ? String(editingOrder.amountPaidMinor / 100) : ''
      );
      setDeliveryRequired(editingOrder.deliveryRequired);
      setNotes(editingOrder.notes || '');
      setInstructions('');
    } else if (repeatFromOrder) {
      setCustomerId(repeatFromOrder.customerId);
      setItems(repeatFromOrder.items.map((i) => ({ ...i, id: generateId('li') })));
      setDiscountInput(repeatFromOrder.discountMinor ? String(repeatFromOrder.discountMinor / 100) : '0');
      setInitialPaymentStatus('unpaid');
      setInitialPaidInput('');
      setInitialRef('');
      setDeliveryRequired(repeatFromOrder.deliveryRequired);
      setNotes(repeatFromOrder.notes || '');
      setInstructions('');
    } else {
      setCustomerId(defaultCustomer?.id || '');
      setItems([]);
      setDiscountInput('0');
      setInitialPaymentStatus('unpaid');
      setInitialMethod('mpesa');
      setInitialPaidInput('');
      setInitialRef('');
      setDeliveryRequired(true);
      setInstructions('');
      setNotes('');
    }
  }, [open, editingOrder, repeatFromOrder, defaultCustomer]);

  const subtotalMinor = useMemo(() => items.reduce((s, i) => s + i.lineTotalMinor, 0), [items]);
  const rawDiscountNum = discountInput.trim() ? Number(discountInput) : 0;
  const discountMinor =
    !Number.isFinite(rawDiscountNum) || rawDiscountNum < 0 || toMinorUnits(discountInput || '0') > subtotalMinor
      ? 0
      : toMinorUnits(discountInput || '0');
  const totalMinor = Math.max(0, subtotalMinor - discountMinor);

  const previewPaidMinor = useMemo(() => {
    if (editingOrder) return getOrderAmountPaidMinor(editingOrder);
    if (initialPaymentStatus === 'paid') return totalMinor;
    if (initialPaymentStatus === 'partial') {
      const n = Number(initialPaidInput);
      if (Number.isFinite(n) && n >= 0) return Math.min(totalMinor, toMinorUnits(initialPaidInput));
    }
    return 0;
  }, [editingOrder, initialPaymentStatus, initialPaidInput, totalMinor]);

  const balanceMinor = Math.max(0, totalMinor - previewPaidMinor);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    const customer = customers.find((c) => c.id === customerId);
    if (!customer) {
      setError('Select a customer for this delivery.');
      return;
    }
    if (items.length === 0) {
      setError('Add at least one item before saving the delivery.');
      return;
    }
    if (!Number.isFinite(rawDiscountNum) || rawDiscountNum < 0) {
      setError('Discount cannot be negative.');
      return;
    }
    if (toMinorUnits(discountInput || '0') > subtotalMinor) {
      setError('Discount cannot exceed subtotal.');
      return;
    }

    let amountPaidMinor = editingOrder ? getOrderAmountPaidMinor(editingOrder) : 0;
    let paymentHistory: PaymentRecord[] = editingOrder?.paymentHistory ? [...editingOrder.paymentHistory] : [];
    const now = Date.now();

    if (!editingOrder) {
      if (initialPaymentStatus === 'paid') {
        amountPaidMinor = totalMinor;
      } else if (initialPaymentStatus === 'partial') {
        const rawPaid = Number(initialPaidInput);
        if (!initialPaidInput.trim() || !Number.isFinite(rawPaid) || rawPaid < 0) {
          setError('Enter a valid non-negative initial payment amount.');
          return;
        }
        const parsed = toMinorUnits(initialPaidInput);
        if (parsed > totalMinor) {
          setError('Initial payment cannot exceed total delivery amount.');
          return;
        }
        amountPaidMinor = parsed;
      }
      if (amountPaidMinor > 0) {
        const ordIdForPay = draftOrderIdRef.current || generateId('ord');
        if (!draftOrderIdRef.current) {
          draftOrderIdRef.current = ordIdForPay;
        }
        paymentHistory = [
          classifySubmittedPayment({
            id: getDeterministicPaymentRecordId(ordIdForPay, initialMethod, initialRef, amountPaidMinor),
            businessId: 'local',
            orderId: ordIdForPay,
            method: initialMethod,
            amountMinor: amountPaidMinor,
            reference: clampString(initialRef, 40) || undefined,
            notes: 'Initial payment recorded with delivery',
            recordedBy: 'local',
            recordedByName: 'Business',
            source: 'order',
            paidDirectlyToBusiness: initialMethod === 'mpesa' || initialMethod === 'bank_transfer',
          }),
        ];
      }
    }

    const nextPaymentStatus: PaymentStatus =
      totalMinor > 0 && amountPaidMinor >= totalMinor
        ? 'paid'
        : amountPaidMinor > 0
          ? 'partial'
          : 'unpaid';

    const orderId = editingOrder?.id || draftOrderIdRef.current || generateId('ord');
    if (!editingOrder) draftOrderIdRef.current = orderId;
    const createDelivery = deliveryRequired && (!editingOrder || !editingOrder.deliveryId);
    const deliveryId =
      editingOrder?.deliveryId ||
      (createDelivery ? draftDeliveryIdRef.current || generateId('del') : null);
    if (createDelivery && deliveryId && !editingOrder) draftDeliveryIdRef.current = deliveryId;

    const newBalanceMinor = Math.max(0, totalMinor - amountPaidMinor);
    const oldBalanceMinor = editingOrder
      ? Math.max(0, editingOrder.totalMinor - getOrderAmountPaidMinor(editingOrder))
      : 0;
    const balanceDeltaMinor = newBalanceMinor - oldBalanceMinor;

    const order: Order = {
      id: orderId,
      businessId: editingOrder?.businessId || 'local',
      orderNumber: editingOrder?.orderNumber || generateSequenceNumber('ORD'),
      customerId: customer.id,
      customerName: customer.name,
      items,
      subtotalMinor,
      discountMinor,
      totalMinor,
      amountPaidMinor,
      paymentStatus: nextPaymentStatus,
      paymentHistory,
      status: editingOrder?.status || (deliveryRequired ? 'in_delivery' : 'confirmed'),
      deliveryRequired,
      deliveryId,
      saleId: editingOrder?.saleId || null,
      notes: clampString(notes, LIMITS.NOTES_MAX),
      orderDate: editingOrder?.orderDate || editingOrder?.createdAt || now,
      createdBy: editingOrder?.createdBy || 'local',
      createdAt: editingOrder?.createdAt || now,
      updatedAt: now,
      version: editingOrder?.version || 0,
    };

    const delivery: Delivery | null =
      createDelivery && deliveryId
        ? {
            id: deliveryId,
            businessId: 'local',
            deliveryNumber: generateSequenceNumber('DEL'),
            customerId: customer.id,
            customerName: customer.name,
            customerPhone: customer.phone,
            orderId,
            orderNumber: order.orderNumber,
            orderTotalMinor: totalMinor,
            orderAmountPaidMinor: amountPaidMinor,
            // Immutable destination snapshot preserved even if customer permanent pin changes later
            destinationSnapshot:
              customer.hasPin && customer.latitude !== null && customer.longitude !== null
                ? {
                    latitude: customer.latitude,
                    longitude: customer.longitude,
                    accuracyMeters: customer.accuracyMeters,
                    address: customer.physicalAddress,
                    neighbourhood: customer.neighbourhood,
                    landmark: customer.landmark,
                    locationDescription: customer.locationDescription,
                    pinLabel: customer.pinLabel,
                    source: customer.locationSource || 'manual',
                    capturedAt: now,
                  }
                : null,
            destinationLocked: true,
            instructions: clampString(instructions || customer.notes, LIMITS.NOTES_MAX),
            status: 'unassigned',
            assignmentMode: null,
            assignedToUid: null,
            assignedToName: null,
            assignedToRole: null,
            activeDispatchId: null,
            scheduledAt: null,
            acceptedAt: null,
            startedAt: null,
            completedAt: null,
            completionNotes: '',
            recipientConfirmationName: '',
            amountToCollectMinor: newBalanceMinor,
            createdBy: 'local',
            createdAt: now,
            updatedAt: now,
            version: 0,
          }
        : null;

    setSaving(true);
    try {
      await onSave(order, balanceDeltaMinor, delivery);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save delivery.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={editingOrder ? `Edit ${editingOrder.orderNumber}` : repeatFromOrder ? 'Repeat Delivery' : 'New Delivery'}
      subtitle={
        editingOrder
          ? 'Updates delivery totals and customer balance in place'
          : undefined
      }
      size="lg"
      footer={
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[0.6875rem] text-slate-500">Delivery total</p>
            <p className="text-base font-bold text-[#0A1C3F] tabular-nums">{formatMoney(totalMinor)}</p>
          </div>
          <button
            type="submit"
            form="new-delivery-form"
            disabled={saving || !customerId || items.length === 0}
            className="min-h-[46px] px-6 rounded-full dp-glass-orange-cta text-sm font-bold disabled:opacity-50"
          >
            {saving ? 'Saving...' : editingOrder ? 'Save Changes' : 'New Delivery'}
          </button>
        </div>
      }
    >
      <form id="new-delivery-form" onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
            {error}
          </div>
        )}
        <div>
          <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Customer *</label>
          <GlassSelect
            required
            size="sm"
            disabled={Boolean(editingOrder)}
            value={customerId}
            onChange={setCustomerId}
            placeholder="Choose customer"
            ariaLabel="Delivery customer"
            options={customers.map((c) => ({
              value: c.id,
              label: `${c.name} ${c.hasPin ? '(Pinned)' : '(No GPS pin)'}`,
            }))}
          />
        </div>

        <LineItemsEditor
          products={products}
          items={items}
          onChange={setItems}
          heading="Delivery Items"
          onCreateCatalogProduct={async (product) => {
            await saveProduct(product);
            return product;
          }}
        />

        {/* Live Review Summary */}
        <div className="p-3.5 rounded-2xl dp-glass-regular border border-slate-200 space-y-1.5 text-xs">
          <div className="flex items-center justify-between text-slate-600">
            <span>Subtotal ({items.reduce((s, i) => s + i.quantity, 0)} qty)</span>
            <span className="font-semibold tabular-nums">{formatMoney(subtotalMinor)}</span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <label className="text-slate-600">Discount (KES)</label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={discountInput}
              onChange={(e) => setDiscountInput(e.target.value)}
              className="w-28 h-8 px-2.5 rounded-lg dp-glass-input text-xs font-mono tabular-nums text-right"
            />
          </div>
          <div className="flex items-center justify-between text-[#0A1C3F] font-bold pt-1.5 border-t border-slate-200">
            <span>Total</span>
            <span className="tabular-nums">{formatMoney(totalMinor)}</span>
          </div>
          <div className="flex items-center justify-between text-slate-600">
            <span>Paid / Balance</span>
            <span className="tabular-nums">
              <strong className="text-[#0D9488]">{formatMoney(previewPaidMinor)}</strong> /{' '}
              <strong className={balanceMinor > 0 ? 'text-amber-700' : 'text-[#0D9488]'}>
                {formatMoney(balanceMinor)}
              </strong>
            </span>
          </div>
        </div>

        {!editingOrder && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Initial payment</label>
              <GlassSelect
                size="sm"
                value={initialPaymentStatus}
                onChange={(val) => setInitialPaymentStatus(val as PaymentStatus)}
                ariaLabel="Initial payment status"
                options={[
                  { value: 'unpaid', label: 'Pay later / Unpaid' },
                  { value: 'partial', label: 'Partial payment now' },
                  { value: 'paid', label: 'Paid in full now' },
                ]}
              />
            </div>
            {initialPaymentStatus !== 'unpaid' && (
              <div>
                <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Method</label>
                <GlassSelect
                  size="sm"
                  value={initialMethod}
                  onChange={(val) => setInitialMethod(val as PaymentMethod)}
                  ariaLabel="Initial payment method"
                  options={[
                    { value: 'mpesa', label: 'M-Pesa' },
                    { value: 'cash', label: 'Cash' },
                    { value: 'bank_transfer', label: 'Bank transfer' },
                    { value: 'credit', label: 'Credit note' },
                    { value: 'other', label: 'Other' },
                  ]}
                />
              </div>
            )}
            {initialPaymentStatus === 'partial' && (
              <div>
                <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Amount paid now (KES)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={initialPaidInput}
                  onChange={(e) => setInitialPaidInput(e.target.value)}
                  className="w-full h-10 px-4 rounded-full dp-glass-input text-xs font-mono tabular-nums"
                />
              </div>
            )}
            {initialPaymentStatus !== 'unpaid' && initialMethod === 'mpesa' && (
              <div>
                <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">M-Pesa code (optional)</label>
                <input
                  type="text"
                  value={initialRef}
                  onChange={(e) => setInitialRef(e.target.value)}
                  placeholder="e.g. SLK4..."
                  className="w-full h-10 px-4 rounded-full dp-glass-input text-xs font-mono uppercase"
                />
              </div>
            )}
          </div>
        )}

        <label className="flex items-center gap-2 text-xs font-semibold text-[#0A1C3F]">
          <input
            type="checkbox"
            checked={deliveryRequired}
            onChange={(e) => setDeliveryRequired(e.target.checked)}
            className="rounded border-slate-300"
          />
          Requires delivery (creates linked delivery with locked GPS snapshot)
        </label>
        {deliveryRequired && (!editingOrder || !editingOrder.deliveryId) && (
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Delivery instructions</label>
            <input
              type="text"
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="Gate code, call on arrival..."
              className="w-full h-10 px-4 rounded-full dp-glass-input text-sm"
            />
          </div>
        )}
        <div>
          <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Delivery notes</label>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full h-10 px-4 rounded-full dp-glass-input text-sm"
          />
        </div>
      </form>
    </ModalSheet>
  );
};
