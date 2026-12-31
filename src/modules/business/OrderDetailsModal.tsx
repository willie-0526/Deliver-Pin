import React, { useState } from 'react';
import {
  Banknote,
  ChevronDown,
  ChevronUp,
  Copy,
  Edit3,
  Receipt,
  ShoppingBag,
  Trash2,
  Truck,
} from 'lucide-react';
import { ModalSheet } from '../../components/ModalSheet';
import { formatNairobiDateTime, getOrderTransactionDate } from '../../core/datePeriods';
import { formatMoney } from '../../core/money';
import type { Delivery, Order, PaymentMethod, PaymentStatus } from '../../core/types';

const METHOD_LABEL: Record<PaymentMethod, string> = {
  mpesa: 'M-Pesa',
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
  credit: 'Credit',
  other: 'Other',
};

const getOrderAmountPaidMinor = (o: Order): number => o.amountPaidMinor ?? 0;

const getOrderPaymentStatus = (o: Order): PaymentStatus => {
  if (o.paymentStatus) return o.paymentStatus;
  const paid = getOrderAmountPaidMinor(o);
  if (o.totalMinor > 0 && paid >= o.totalMinor) return 'paid';
  if (paid > 0) return 'partial';
  return 'unpaid';
};

interface OrderDetailsModalProps {
  open: boolean;
  order: Order | null;
  delivery?: Delivery | null;
  canManageOrders: boolean;
  canManageSales: boolean;
  converting?: boolean;
  onClose: () => void;
  onRecordPayment: (order: Order) => void;
  onFulfillAndConvert: (order: Order) => void;
  onEdit: (order: Order) => void;
  onRepeat: (order: Order) => void;
  onCancel: (order: Order) => void;
  onOpenSale?: (saleId: string) => void;
  onNavigateToDeliveries?: () => void;
}

export const OrderDetailsModal: React.FC<OrderDetailsModalProps> = ({
  open,
  order,
  delivery,
  canManageOrders,
  canManageSales,
  converting = false,
  onClose,
  onRecordPayment,
  onFulfillAndConvert,
  onEdit,
  onRepeat,
  onCancel,
  onOpenSale,
  onNavigateToDeliveries,
}) => {
  const [paymentsOpen, setPaymentsOpen] = useState(false);
  const [deliveryOpen, setDeliveryOpen] = useState(false);

  if (!order) return null;

  const paidMinor = getOrderAmountPaidMinor(order);
  const balanceMinor = order.status === 'cancelled' ? 0 : Math.max(0, order.totalMinor - paidMinor);
  const payStatus = getOrderPaymentStatus(order);
  const txDate = getOrderTransactionDate(order);
  const payments = [...(order.paymentHistory || [])].sort((a, b) => (a.recordedAt || 0) - (b.recordedAt || 0));
  const isOpenOrder = !order.saleId && order.status !== 'cancelled';

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={`Delivery ${order.orderNumber}`}
      subtitle={`${order.customerName} · ${formatNairobiDateTime(txDate)} EAT`}
      size="lg"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {canManageOrders && (
              <button
                type="button"
                onClick={() => onRepeat(order)}
                className="inline-flex items-center gap-1 px-3.5 py-2 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F] dark:text-slate-100"
              >
                <Copy className="w-3.5 h-3.5" />
                Repeat
              </button>
            )}
            {isOpenOrder && canManageOrders && (
              <button
                type="button"
                onClick={() => onEdit(order)}
                className="inline-flex items-center gap-1 px-3.5 py-2 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F] dark:text-slate-100"
              >
                <Edit3 className="w-3.5 h-3.5" />
                Edit
              </button>
            )}
            {isOpenOrder && canManageOrders && (
              <button
                type="button"
                onClick={() => onCancel(order)}
                className="inline-flex items-center gap-1 px-3.5 py-2 rounded-full border border-red-200/80 bg-red-50/75 text-red-700 dark:bg-red-900/25 dark:border-red-700/40 dark:text-red-300 text-xs font-semibold"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Cancel
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {order.saleId && onOpenSale && (
              <button
                type="button"
                onClick={() => onOpenSale(order.saleId!)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full dp-glass-control text-xs font-semibold text-[#0F766E] dark:text-teal-300"
              >
                <Receipt className="w-3.5 h-3.5" />
                View / Pay Sale
              </button>
            )}
            {isOpenOrder && balanceMinor > 0 && canManageOrders && (
              <button
                type="button"
                onClick={() => onRecordPayment(order)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-gradient-to-b from-[#14B8A6] to-[#0D9488] text-white text-xs font-bold shadow-sm border border-white/25"
              >
                <Banknote className="w-3.5 h-3.5" />
                Record Payment
              </button>
            )}
            {isOpenOrder && canManageOrders && canManageSales && (
              <button
                type="button"
                disabled={converting}
                onClick={() => onFulfillAndConvert(order)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full dp-glass-orange-cta text-xs font-bold disabled:opacity-50"
              >
                <ShoppingBag className="w-3.5 h-3.5" />
                {converting ? 'Converting…' : 'Fulfill & Convert'}
              </button>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Core Order Summary */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="rounded-2xl dp-metric-card p-3">
            <p className="text-[0.625rem] font-semibold text-slate-500 dark:text-slate-400 uppercase">Delivery total</p>
            <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100 tabular-nums mt-0.5">
              {formatMoney(order.totalMinor)}
            </p>
            {(order.discountMinor || 0) > 0 && (
              <p className="text-[0.625rem] text-slate-500 tabular-nums">
                Disc: {formatMoney(order.discountMinor || 0)}
              </p>
            )}
          </div>
          <div className="rounded-2xl dp-metric-card p-3">
            <p className="text-[0.625rem] font-semibold text-slate-500 dark:text-slate-400 uppercase">Paid / Advance</p>
            <p className="text-sm font-bold text-[#0D9488] dark:text-teal-300 tabular-nums mt-0.5">
              {formatMoney(paidMinor)}
            </p>
            <p className="text-[0.625rem] text-slate-500 capitalize">{payStatus}</p>
          </div>
          <div className="rounded-2xl dp-metric-card p-3">
            <p className="text-[0.625rem] font-semibold text-slate-500 dark:text-slate-400 uppercase">Balance owed</p>
            <p
              className={`text-sm font-bold tabular-nums mt-0.5 ${
                balanceMinor > 0 ? 'text-amber-700 dark:text-amber-300' : 'text-[#0A1C3F] dark:text-slate-100'
              }`}
            >
              {formatMoney(balanceMinor)}
            </p>
          </div>
          <div className="rounded-2xl dp-metric-card p-3">
            <p className="text-[0.625rem] font-semibold text-slate-500 dark:text-slate-400 uppercase">Fulfilment</p>
            <p className="text-xs font-bold text-[#0A1C3F] dark:text-slate-100 mt-1 capitalize">
              {order.status.replace('_', ' ')}
            </p>
            {order.saleId && (
              <p className="text-[0.625rem] font-mono text-[#0D9488] dark:text-teal-300 truncate">
                {order.saleNumber || order.saleId.slice(-6)}
              </p>
            )}
          </div>
        </div>

        {/* Linked Sale Note */}
        {order.saleId && (
          <div className="rounded-2xl dp-surface-row border border-slate-200/70 dark:border-white/10 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
            <div>
              <p className="font-semibold text-[#0A1C3F] dark:text-slate-100">
                Converted to Sale {order.saleNumber || order.saleId.slice(-6)}
              </p>
              <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400">
                Payments and revenue are tracked on the linked sale to avoid double-counting.
              </p>
            </div>
            {onOpenSale && (
              <button
                type="button"
                onClick={() => onOpenSale(order.saleId!)}
                className="text-xs font-semibold text-[#0D9488] dark:text-teal-300 hover:underline shrink-0"
              >
                Open Sale
              </button>
            )}
          </div>
        )}

        {/* Cancelled Info */}
        {order.status === 'cancelled' && (
          <div className="rounded-2xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700/40 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
            <p className="font-bold">Delivery cancelled</p>
            {order.cancelReason && <p className="mt-0.5">{order.cancelReason}</p>}
          </div>
        )}

        {/* Line Items */}
        <section className="space-y-2">
          <h4 className="text-xs font-bold text-[#0A1C3F] dark:text-slate-100 uppercase tracking-wide">
            Items ({order.items.length})
          </h4>
          <div className="rounded-2xl border border-slate-200/70 dark:border-white/10 divide-y divide-slate-200/60 dark:divide-white/10 overflow-hidden">
            {order.items.map((item) => (
              <div key={item.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs dp-surface-row">
                <div className="min-w-0">
                  <p className="font-semibold text-[#0A1C3F] dark:text-slate-100 truncate">{item.name}</p>
                  <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400 tabular-nums">
                    {item.quantity} {item.unit} × {formatMoney(item.unitPriceMinor)}
                    {(item.discountMinor || 0) > 0 ? ` · Disc: −${formatMoney(item.discountMinor || 0)}` : ''}
                  </p>
                </div>
                <span className="font-bold text-[#0A1C3F] dark:text-slate-100 tabular-nums shrink-0">
                  {formatMoney(item.lineTotalMinor)}
                </span>
              </div>
            ))}
          </div>
        </section>

        {/* Expandable Payments & Advances */}
        <section className="space-y-2">
          <button
            type="button"
            onClick={() => setPaymentsOpen((v) => !v)}
            className="w-full flex items-center justify-between text-xs font-bold text-[#0A1C3F] dark:text-slate-100 uppercase tracking-wide py-1"
          >
            <span>Payments &amp; Advances ({payments.length})</span>
            {paymentsOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
          {paymentsOpen && (
            payments.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {paidMinor > 0
                  ? `Recorded advance: ${formatMoney(paidMinor)}.`
                  : 'No payments recorded yet.'}
              </p>
            ) : (
              <div className="rounded-2xl border border-slate-200/70 dark:border-white/10 divide-y divide-slate-200/60 dark:divide-white/10 overflow-hidden">
                {payments.map((p) => (
                  <div key={p.id} className="px-3.5 py-2 flex items-center justify-between gap-2 text-xs dp-surface-row">
                    <div className="min-w-0">
                      <p className="font-semibold text-[#0A1C3F] dark:text-slate-100">
                        {p.type === 'refund' ? 'Refund · ' : ''}
                        {METHOD_LABEL[p.method]}
                        {p.reference ? ` · ${p.reference}` : ''}
                      </p>
                      <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400">
                        {formatNairobiDateTime(p.recordedAt)} EAT
                        {p.notes ? ` · ${p.notes}` : ''}
                      </p>
                    </div>
                    <span
                      className={`font-bold tabular-nums shrink-0 ${
                        p.type === 'refund' ? 'text-red-700 dark:text-red-300' : 'text-[#0D9488] dark:text-teal-300'
                      }`}
                    >
                      {p.type === 'refund' ? `−${formatMoney(p.amountMinor)}` : formatMoney(p.amountMinor)}
                    </span>
                  </div>
                ))}
              </div>
            )
          )}
        </section>

        {/* Expandable Delivery & Notes */}
        <section className="space-y-2">
          <button
            type="button"
            onClick={() => setDeliveryOpen((v) => !v)}
            className="w-full flex items-center justify-between text-xs font-bold text-[#0A1C3F] dark:text-slate-100 uppercase tracking-wide py-1"
          >
            <span className="inline-flex items-center gap-1.5">
              <Truck className="w-3.5 h-3.5 text-slate-500" />
              Delivery &amp; Notes
            </span>
            {deliveryOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
          {deliveryOpen && (
            <div className="rounded-2xl border border-slate-200/70 dark:border-white/10 p-3.5 dp-surface-row space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-[#0A1C3F] dark:text-slate-100">
                    {order.deliveryRequired ? 'Delivery required' : 'Customer pickup'}
                  </p>
                  {delivery && (
                    <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400 mt-0.5 capitalize">
                      {delivery.deliveryNumber} · {delivery.status.replace('_', ' ')}
                      {delivery.assignedToName ? ` · Rider: ${delivery.assignedToName}` : ''}
                    </p>
                  )}
                </div>
                {order.deliveryRequired && onNavigateToDeliveries && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigateToDeliveries();
                    }}
                    className="text-xs font-semibold text-[#FF6B00] hover:underline"
                  >
                    View delivery
                  </button>
                )}
              </div>
              {order.notes && (
                <div className="pt-2 border-t border-slate-200/60 dark:border-white/10">
                  <p className="text-[0.6875rem] font-semibold text-slate-500 dark:text-slate-400">Notes</p>
                  <p className="text-slate-700 dark:text-slate-200 mt-0.5">{order.notes}</p>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </ModalSheet>
  );
};
