import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit3,
  History,
  Receipt,
  RotateCcw,
} from 'lucide-react';
import { ModalSheet } from '../../components/ModalSheet';
import { formatNairobiDateTime, getSaleTransactionDate } from '../../core/datePeriods';
import { computeSaleProfitBreakdown } from '../../core/financials';
import { formatMoney, parseMoneyToMinor } from '../../core/money';
import type { HistoricalCostStatus, PaymentMethod, Sale } from '../../core/types';

const METHOD_LABEL: Record<PaymentMethod, string> = {
  mpesa: 'M-Pesa',
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
  credit: 'Credit',
  other: 'Other',
};

const COST_STATUS_BADGE: Record<HistoricalCostStatus, { label: string; className: string }> = {
  recorded: { label: 'Recorded', className: 'dp-badge-success' },
  adjusted: { label: 'Adjusted', className: 'dp-badge-info' },
  missing: { label: 'Missing', className: 'dp-badge-warning' },
};

interface SaleDetailsModalProps {
  open: boolean;
  sale: Sale | null;
  canAdjustCost: boolean;
  canManagePayments: boolean;
  onClose: () => void;
  onAdjustCost: (
    saleId: string,
    lineItemId: string,
    newUnitCostMinor: number,
    reason: string
  ) => Promise<void>;
  onOpenReceipt: (sale: Sale) => void;
  onRecordPayment: (sale: Sale) => void;
  onRecordRefund: (sale: Sale) => void;
  onOpenOrder?: (orderId: string) => void;
}

export const SaleDetailsModal: React.FC<SaleDetailsModalProps> = ({
  open,
  sale,
  canAdjustCost,
  canManagePayments,
  onClose,
  onAdjustCost,
  onOpenReceipt,
  onRecordPayment,
  onRecordRefund,
  onOpenOrder,
}) => {
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  const [costInput, setCostInput] = useState('');
  const [reasonInput, setReasonInput] = useState('');
  const [savingLine, setSavingLine] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [paymentsOpen, setPaymentsOpen] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);

  const breakdown = useMemo(() => (sale ? computeSaleProfitBreakdown(sale) : null), [sale]);

  if (!sale || !breakdown) return null;

  const balanceMinor = Math.max(0, sale.totalMinor - sale.amountPaidMinor);
  const txDate = getSaleTransactionDate(sale);
  const payments = [...(sale.paymentHistory || [])].sort((a, b) => (a.recordedAt || 0) - (b.recordedAt || 0));
  const auditHistory = [...(sale.costAdjustmentHistory || [])].sort((a, b) => b.adjustedAt - a.adjustedAt);

  const startEdit = (lineItemId: string, currentUnitCostMinor: number | null) => {
    setEditingLineId(lineItemId);
    setCostInput(currentUnitCostMinor !== null ? (currentUnitCostMinor / 100).toFixed(2) : '');
    setReasonInput('');
    setError(null);
    setFeedback(null);
  };

  const cancelEdit = () => {
    setEditingLineId(null);
    setCostInput('');
    setReasonInput('');
    setError(null);
  };

  const handleSaveCost = async (e: React.FormEvent, lineItemId: string, itemName: string) => {
    e.preventDefault();
    if (savingLine) return;
    setError(null);
    setFeedback(null);

    const parsedMinor = parseMoneyToMinor(costInput);
    if (parsedMinor === null || parsedMinor < 0) {
      setError('Enter a valid non-negative unit cost (KES).');
      return;
    }
    const reason = reasonInput.trim();
    if (!reason) {
      setError('Enter a short reason for this historical cost adjustment.');
      return;
    }

    setSavingLine(true);
    try {
      await onAdjustCost(sale.id, lineItemId, parsedMinor, reason);
      setEditingLineId(null);
      setCostInput('');
      setReasonInput('');
      setFeedback(`Updated historical cost for "${itemName}". Product catalog & inventory were not changed.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save historical cost adjustment.');
    } finally {
      setSavingLine(false);
    }
  };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={`Sale ${sale.saleNumber}`}
      subtitle={`${sale.customerName || 'Walk-in customer'} · ${formatNairobiDateTime(txDate)} EAT`}
      size="lg"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onOpenReceipt(sale)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F] dark:text-slate-100"
          >
            <Receipt className="w-3.5 h-3.5" />
            Receipt
          </button>
          <div className="flex flex-wrap items-center gap-2">
            {sale.amountPaidMinor > 0 && canManagePayments && (
              <button
                type="button"
                onClick={() => onRecordRefund(sale)}
                className="inline-flex items-center gap-1 px-3.5 py-2 rounded-full border border-red-200/80 bg-red-50/75 text-red-700 text-xs font-semibold"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Refund
              </button>
            )}
            {balanceMinor > 0 && canManagePayments && (
              <button
                type="button"
                onClick={() => onRecordPayment(sale)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-gradient-to-b from-[#14B8A6] to-[#0D9488] text-white text-xs font-bold shadow-sm border border-white/25"
              >
                <Banknote className="w-3.5 h-3.5" />
                Record Payment
              </button>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Financial Summary */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          <div className="rounded-2xl dp-metric-card p-3">
            <p className="text-[0.625rem] font-semibold text-slate-500 dark:text-slate-400 uppercase">Sale revenue</p>
            <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100 tabular-nums mt-0.5">
              {formatMoney(sale.totalMinor)}
            </p>
            {breakdown.discountsMinor > 0 && (
              <p className="text-[0.625rem] text-slate-500 tabular-nums">
                Disc: {formatMoney(breakdown.discountsMinor)}
              </p>
            )}
          </div>
          <div className="rounded-2xl dp-metric-card p-3">
            <p className="text-[0.625rem] font-semibold text-slate-500 dark:text-slate-400 uppercase">
              {breakdown.hasMissingCost ? 'Confirmed COGS' : 'Total COGS'}
            </p>
            <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100 tabular-nums mt-0.5">
              {formatMoney(breakdown.confirmedCogsMinor)}
            </p>
            {breakdown.hasMissingCost && (
              <p className="text-[0.625rem] text-amber-700 font-semibold">
                {breakdown.missingCostItemCount} item(s) missing cost
              </p>
            )}
          </div>
          <div className="rounded-2xl dp-metric-card-emphasis p-3">
            <p className="text-[0.625rem] font-semibold text-slate-600 dark:text-slate-300 uppercase">
              {breakdown.hasMissingCost ? 'Confirmed GP' : 'Gross Profit'}
            </p>
            <p
              className={`text-sm font-bold tabular-nums mt-0.5 ${
                breakdown.confirmedGrossProfitMinor >= 0
                  ? 'text-[#0D9488] dark:text-teal-300'
                  : 'text-red-700 dark:text-red-300'
              }`}
            >
              {formatMoney(breakdown.confirmedGrossProfitMinor)}
            </p>
            {breakdown.hasMissingCost && (
              <p className="text-[0.625rem] text-amber-700">Costed items only</p>
            )}
          </div>
          <div className="rounded-2xl dp-metric-card p-3">
            <p className="text-[0.625rem] font-semibold text-slate-500 dark:text-slate-400 uppercase">Amount paid</p>
            <p className="text-sm font-bold text-[#0D9488] dark:text-teal-300 tabular-nums mt-0.5">
              {formatMoney(sale.amountPaidMinor)}
            </p>
            <p className="text-[0.625rem] text-slate-500 capitalize">
              {sale.paymentStatus} · {METHOD_LABEL[sale.paymentMethod]}
            </p>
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
            <p className="text-[0.625rem] font-semibold text-slate-500 dark:text-slate-400 uppercase">Source</p>
            <p className="text-xs font-bold text-[#0A1C3F] dark:text-slate-100 mt-1 capitalize">
              {(sale.source || 'standard').replace('_', ' ')}
            </p>
            {sale.orderNumber && (
              sale.orderId && onOpenOrder ? (
                <button
                  type="button"
                  onClick={() => onOpenOrder(sale.orderId!)}
                  className="text-[0.625rem] font-mono text-[#0D9488] dark:text-teal-300 hover:underline text-left"
                >
                  {sale.orderNumber}
                </button>
              ) : (
                <p className="text-[0.625rem] font-mono text-[#0D9488] dark:text-teal-300">{sale.orderNumber}</p>
              )
            )}
          </div>
        </div>

        {breakdown.hasMissingCost && (
          <div className="rounded-2xl dp-badge-warning p-3 flex items-start gap-2 text-xs">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Historical purchase cost missing on {breakdown.missingCostItemCount} item(s)</p>
              <p className="mt-0.5">
                Missing costs are never treated as zero. Add the unit cost below to include these items in confirmed gross profit.
              </p>
            </div>
          </div>
        )}

        {feedback && (
          <div className="rounded-2xl dp-badge-success p-3 flex items-start gap-2 text-xs font-medium">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{feedback}</span>
          </div>
        )}

        {error && (
          <div className="rounded-2xl bg-red-50 border border-red-200 p-3 text-xs text-red-700 font-medium">
            {error}
          </div>
        )}

        {/* Line Items & Historical Cost Adjustment */}
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-bold text-[#0A1C3F] dark:text-slate-100 uppercase tracking-wide">
              Line Items &amp; Historical Cost Snapshots ({breakdown.lineBreakdowns.length})
            </h4>
            <span className="text-[0.625rem] text-slate-500">
              Accounting only — never alters stock or product cost
            </span>
          </div>

          <div className="space-y-2.5">
            {breakdown.lineBreakdowns.map((lb) => {
              const badge = COST_STATUS_BADGE[lb.costStatus];
              const isEditing = editingLineId === lb.lineItemId;

              return (
                <div key={lb.lineItemId} className="rounded-2xl dp-surface-row p-3 space-y-2 border border-slate-200/70 dark:border-white/10">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="text-xs sm:text-sm font-bold text-[#0A1C3F] dark:text-slate-100">
                          {lb.name}
                        </p>
                        <span className={`px-2 py-0.5 rounded-full text-[0.625rem] font-bold ${badge.className}`}>
                          {badge.label}
                        </span>
                      </div>
                      <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300 mt-0.5 tabular-nums">
                        Qty: <strong>{lb.quantity}</strong> {lb.unit} × {formatMoney(lb.unitPriceMinor)}
                        {lb.allocatedSaleDiscountMinor + lb.lineDiscountMinor > 0
                          ? ` · Disc: −${formatMoney(lb.allocatedSaleDiscountMinor + lb.lineDiscountMinor)}`
                          : ''}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-xs font-bold text-[#0A1C3F] dark:text-slate-100 tabular-nums">
                        Rev: {formatMoney(lb.netRevenueMinor)}
                      </p>
                      <p
                        className={`text-[0.6875rem] font-semibold tabular-nums ${
                          lb.grossProfitMinor === null
                            ? 'text-amber-700 dark:text-amber-300'
                            : lb.grossProfitMinor >= 0
                              ? 'text-[#0D9488] dark:text-teal-300'
                              : 'text-red-700 dark:text-red-300'
                        }`}
                      >
                        GP: {lb.grossProfitMinor === null ? 'Cost needed' : formatMoney(lb.grossProfitMinor)}
                      </p>
                    </div>
                  </div>

                  {/* Cost Snapshot Row */}
                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-200/60 dark:border-white/10 text-[0.6875rem]">
                    <div>
                      <p className="text-slate-500 dark:text-slate-400">Original unit cost</p>
                      <p className="font-semibold text-[#0A1C3F] dark:text-slate-100 tabular-nums">
                        {lb.originalUnitCostMinor !== null ? formatMoney(lb.originalUnitCostMinor) : 'Missing'}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500 dark:text-slate-400">Effective unit cost</p>
                      <p className="font-semibold text-[#0A1C3F] dark:text-slate-100 tabular-nums">
                        {lb.effectiveUnitCostMinor !== null ? formatMoney(lb.effectiveUnitCostMinor) : 'Missing'}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-slate-500 dark:text-slate-400">Total item cost</p>
                      <p className="font-bold text-[#0A1C3F] dark:text-slate-100 tabular-nums">
                        {lb.totalCostMinor !== null ? formatMoney(lb.totalCostMinor) : '—'}
                      </p>
                    </div>
                  </div>

                  {lb.costStatus === 'adjusted' && lb.costAdjustmentReason && (
                    <p className="text-[0.625rem] text-slate-500 dark:text-slate-400">
                      Last adjusted {lb.costAdjustedAt ? formatNairobiDateTime(lb.costAdjustedAt) : ''}
                      {lb.costAdjustedByName ? ` by ${lb.costAdjustedByName}` : ''}: &ldquo;{lb.costAdjustmentReason}&rdquo;
                    </p>
                  )}

                  {canAdjustCost && !isEditing && (
                    <div className="pt-1 flex justify-end">
                      <button
                        type="button"
                        onClick={() => startEdit(lb.lineItemId, lb.effectiveUnitCostMinor)}
                        className="inline-flex items-center gap-1 px-3 py-1 rounded-full dp-glass-control text-[0.6875rem] font-semibold text-[#0A1C3F] dark:text-slate-100"
                      >
                        <Edit3 className="w-3 h-3" />
                        {lb.costStatus === 'missing' ? 'Add Unit Cost' : 'Edit Historical Cost'}
                      </button>
                    </div>
                  )}

                  {canAdjustCost && isEditing && (
                    <form
                      onSubmit={(e) => void handleSaveCost(e, lb.lineItemId, lb.name)}
                      className="pt-2 border-t border-slate-200/60 dark:border-white/10 space-y-2"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[0.625rem] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                            Historical Unit Cost (KES) *
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            required
                            value={costInput}
                            onChange={(e) => setCostInput(e.target.value)}
                            placeholder="e.g. 260.00"
                            className="w-full h-9 px-3 rounded-full dp-glass-input text-xs font-mono tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[0.625rem] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                            Reason for adjustment *
                          </label>
                          <input
                            type="text"
                            required
                            value={reasonInput}
                            onChange={(e) => setReasonInput(e.target.value)}
                            placeholder="e.g. Confirmed supplier invoice #42"
                            className="w-full h-9 px-3 rounded-full dp-glass-input text-xs"
                          />
                        </div>
                      </div>
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={cancelEdit}
                          className="px-3 py-1.5 rounded-full dp-glass-control text-xs font-semibold"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={savingLine}
                          className="px-4 py-1.5 rounded-full dp-glass-orange-cta text-xs font-bold disabled:opacity-50"
                        >
                          {savingLine ? 'Saving…' : 'Save Cost'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Expandable Payment & Refund History */}
        <section className="space-y-2">
          <button
            type="button"
            onClick={() => setPaymentsOpen((v) => !v)}
            className="w-full flex items-center justify-between text-xs font-bold text-[#0A1C3F] dark:text-slate-100 uppercase tracking-wide py-1"
          >
            <span>Payments &amp; Refunds ({payments.length})</span>
            {paymentsOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
          {paymentsOpen && (
            payments.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {sale.amountPaidMinor > 0
                  ? `Legacy payment record: ${formatMoney(sale.amountPaidMinor)} (${METHOD_LABEL[sale.paymentMethod]}).`
                  : 'No payments recorded yet.'}
              </p>
            ) : (
              <div className="rounded-2xl border border-slate-200/70 dark:border-white/10 divide-y divide-slate-200/60 dark:divide-white/10 overflow-hidden">
                {payments.map((p) => (
                  <div key={p.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs dp-surface-row">
                    <div className="min-w-0">
                      <p className="font-semibold text-[#0A1C3F] dark:text-slate-100">
                        {p.type === 'refund' ? 'Refund · ' : ''}
                        {METHOD_LABEL[p.method]}
                        {p.reference ? ` · ${p.reference}` : ''}
                      </p>
                      <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400">
                        {formatNairobiDateTime(p.recordedAt)} EAT
                        {p.orderId ? ' · Carried from order' : ''}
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

        {/* Historical Cost Audit Trail */}
        {auditHistory.length > 0 && (
          <section className="space-y-2">
            <button
              type="button"
              onClick={() => setAuditOpen((v) => !v)}
              className="w-full flex items-center justify-between text-xs font-bold text-[#0A1C3F] dark:text-slate-100 uppercase tracking-wide py-1"
            >
              <span className="inline-flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-[#FF6B00]" />
                Cost Adjustment Audit Trail ({auditHistory.length})
              </span>
              {auditOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {auditOpen && (
              <div className="rounded-2xl border border-slate-200/70 dark:border-white/10 divide-y divide-slate-200/60 dark:divide-white/10 overflow-hidden">
                {auditHistory.map((ev) => (
                  <div key={ev.id} className="px-3 py-2 text-[0.6875rem] dp-surface-row space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-[#0A1C3F] dark:text-slate-100">{ev.productName}</span>
                      <span className="text-slate-500 tabular-nums">{formatNairobiDateTime(ev.adjustedAt)} EAT</span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-300 tabular-nums">
                      {ev.previousUnitCostMinor !== null ? formatMoney(ev.previousUnitCostMinor) : 'Missing'} →{' '}
                      <strong className="text-[#0A1C3F] dark:text-slate-100">{formatMoney(ev.newUnitCostMinor)}</strong>{' '}
                      per unit (×{ev.quantity}) · by <strong>{ev.adjustedByName}</strong>
                    </p>
                    <p className="text-slate-500 italic">&ldquo;{ev.reason}&rdquo;</p>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </ModalSheet>
  );
};
