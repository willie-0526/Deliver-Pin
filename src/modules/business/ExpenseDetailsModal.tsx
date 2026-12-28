import React from 'react';
import { Edit3, Trash2 } from 'lucide-react';
import { ModalSheet } from '../../components/ModalSheet';
import { formatNairobiDateTime, getExpenseTransactionDate } from '../../core/datePeriods';
import { getExpenseScope } from '../../core/financials';
import { formatMoney } from '../../core/money';
import type { Expense, PaymentMethod } from '../../core/types';

const METHOD_LABEL: Record<PaymentMethod, string> = {
  mpesa: 'M-Pesa',
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
  credit: 'Credit',
  other: 'Other',
};

interface ExpenseDetailsModalProps {
  open: boolean;
  expense: Expense | null;
  canManage: boolean;
  onClose: () => void;
  onEdit?: (expense: Expense) => void;
  onDelete?: (expense: Expense) => void;
}

export const ExpenseDetailsModal: React.FC<ExpenseDetailsModalProps> = ({
  open,
  expense,
  canManage,
  onClose,
  onEdit,
  onDelete,
}) => {
  if (!expense) return null;

  const scope = getExpenseScope(expense);
  const txDate = getExpenseTransactionDate(expense);

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={expense.name}
      subtitle={`${scope === 'personal' ? 'Personal Expense' : 'Business Expense'} · ${formatNairobiDateTime(txDate, { includeTime: false })} EAT`}
      size="md"
      footer={
        canManage && (onEdit || onDelete) ? (
          <div className="flex items-center justify-between gap-2">
            {onDelete ? (
              <button
                type="button"
                onClick={() => onDelete(expense)}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-full border border-red-200/80 bg-red-50/75 text-red-700 dark:bg-red-900/25 dark:border-red-700/40 dark:text-red-300 text-xs font-semibold"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete
              </button>
            ) : (
              <span />
            )}
            {onEdit && (
              <button
                type="button"
                onClick={() => onEdit(expense)}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-5 rounded-full dp-glass-orange-cta text-xs font-bold"
              >
                <Edit3 className="w-3.5 h-3.5" />
                Edit Expense
              </button>
            )}
          </div>
        ) : undefined
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-2xl dp-metric-card-emphasis p-3">
            <p className="text-[0.625rem] font-semibold text-slate-600 dark:text-slate-300 uppercase">Amount</p>
            <p className="text-base font-bold text-[#0A1C3F] dark:text-slate-100 tabular-nums mt-0.5">
              {formatMoney(expense.amountMinor)}
            </p>
          </div>
          <div className="rounded-2xl dp-metric-card p-3">
            <p className="text-[0.625rem] font-semibold text-slate-500 dark:text-slate-400 uppercase">Expense type</p>
            <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100 mt-0.5">
              {scope === 'personal' ? 'Personal' : 'Business'}
            </p>
            <p className="text-[0.625rem] text-slate-500 dark:text-slate-400">
              {scope === 'personal' ? 'Excluded from business profit' : 'Operating cost'}
            </p>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/70 dark:border-white/10 divide-y divide-slate-200/60 dark:divide-white/10 overflow-hidden text-xs">
          <DetailRow label="Category" value={expense.category} />
          <DetailRow label="Date" value={`${formatNairobiDateTime(txDate, { includeTime: false })} EAT`} />
          <DetailRow label="Payment method" value={METHOD_LABEL[expense.paymentMethod]} />
          <DetailRow label="Reference" value={expense.referenceNumber || '—'} mono />
          <DetailRow label="Supplier / Payee" value={expense.supplier || '—'} />
          <DetailRow label="Recorded by" value={expense.createdByName || '—'} />
          {expense.description && (
            <div className="px-3.5 py-2.5 dp-surface-row space-y-0.5">
              <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400">Description / Notes</p>
              <p className="text-slate-700 dark:text-slate-200 leading-relaxed">{expense.description}</p>
            </div>
          )}
        </div>

        {expense.receiptDataUrl && (
          <div className="space-y-1.5">
            <p className="text-xs font-bold text-[#0A1C3F] dark:text-slate-100 uppercase tracking-wide">
              Receipt Attachment
            </p>
            <img
              src={expense.receiptDataUrl}
              alt={expense.receiptName || 'Expense receipt'}
              className="w-full rounded-2xl border border-slate-200 dark:border-white/10 object-contain max-h-[50dvh] dp-surface-row"
            />
          </div>
        )}
      </div>
    </ModalSheet>
  );
};

const DetailRow: React.FC<{ label: string; value: string; mono?: boolean }> = ({ label, value, mono }) => (
  <div className="px-3.5 py-2.5 dp-surface-row flex items-center justify-between gap-3">
    <span className="text-slate-500 dark:text-slate-400 shrink-0">{label}</span>
    <span className={`font-semibold text-[#0A1C3F] dark:text-slate-100 text-right break-words ${mono ? 'font-mono' : ''}`}>
      {value}
    </span>
  </div>
);
