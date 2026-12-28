import React, { useEffect, useMemo, useState } from 'react';
import { Image as ImageIcon, Plus, Receipt, Search, Trash2, X } from 'lucide-react';
import { DatePeriodFilter } from '../../components/DatePeriodFilter';
import { GlassSelect } from '../../components/GlassSelect';
import {
  DEFAULT_LIST_PAGE_SIZE,
  ListPagination,
  paginateItems,
} from '../../components/ListPagination';
import { ModalSheet } from '../../components/ModalSheet';
import { useApp } from '../../core/AppContext';
import {
  formatNairobiDateTime,
  getExpenseTransactionDate,
  getNairobiDateKey,
  getTodayNairobiDateKey,
  isTimestampInPeriod,
  jumpToCurrentPeriod,
  parseDateInputToNairobiMs,
  type DatePeriod,
} from '../../core/datePeriods';
import { getExpenseScope } from '../../core/financials';
import { formatMoney, parseMoneyToMinor } from '../../core/money';
import {
  EXPENSE_CATEGORIES,
  type Expense,
  type ExpenseCategory,
  type ExpenseScope,
  type PaymentMethod,
} from '../../core/types';
import { generateId } from '../../core/validation';
import { ExpenseDetailsModal } from './ExpenseDetailsModal';

async function compressReceiptToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read receipt image.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Unsupported image format.'));
      img.onload = () => {
        const maxSide = 960;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Canvas unavailable.'));
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
        if (dataUrl.length > 260_000) {
          resolve(canvas.toDataURL('image/jpeg', 0.52));
        } else {
          resolve(dataUrl);
        }
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

interface ExpensesViewProps {
  period?: DatePeriod;
  onChangePeriod?: (next: DatePeriod) => void;
}

export const ExpensesView: React.FC<ExpensesViewProps> = ({ period, onChangePeriod }) => {
  const { workspaceId, user, expenses, permissions, isOwner, saveExpense } = useApp();
  const canManage = isOwner || permissions.canManageExpenses;

  const [localPeriod, setLocalPeriod] = useState<DatePeriod>(() => jumpToCurrentPeriod('monthly'));
  const activePeriod = period ?? localPeriod;
  const setActivePeriod = onChangePeriod ?? setLocalPeriod;

  const [search, setSearch] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'all' | ExpenseScope>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | ExpenseCategory>('all');
  const [page, setPage] = useState(1);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [detailExpenseId, setDetailExpenseId] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [expenseScope, setExpenseScope] = useState<ExpenseScope>('business');
  const [category, setCategory] = useState<ExpenseCategory>('Transport');
  const [amountKes, setAmountKes] = useState('');
  const [dateStr, setDateStr] = useState(() => getTodayNairobiDateKey());
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [supplier, setSupplier] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [description, setDescription] = useState('');
  const [receiptDataUrl, setReceiptDataUrl] = useState<string | undefined>(undefined);
  const [receiptName, setReceiptName] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const detailExpense = useMemo(
    () => (detailExpenseId ? expenses.find((e) => e.id === detailExpenseId) || null : null),
    [expenses, detailExpenseId]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return expenses
      .filter((e) => {
        if (scopeFilter !== 'all' && getExpenseScope(e) !== scopeFilter) return false;
        if (categoryFilter !== 'all' && e.category !== categoryFilter) return false;
        if (!isTimestampInPeriod(getExpenseTransactionDate(e), activePeriod)) {
          return false;
        }
        if (!q) return true;
        return (
          e.name.toLowerCase().includes(q) ||
          e.supplier.toLowerCase().includes(q) ||
          e.referenceNumber.toLowerCase().includes(q) ||
          e.category.toLowerCase().includes(q) ||
          e.description.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => getExpenseTransactionDate(b) - getExpenseTransactionDate(a));
  }, [expenses, search, scopeFilter, categoryFilter, activePeriod]);

  useEffect(() => {
    setPage(1);
  }, [search, scopeFilter, categoryFilter, activePeriod.startDateKey, activePeriod.endDateKey]);

  const pagedExpenses = useMemo(
    () => paginateItems(filtered, page, DEFAULT_LIST_PAGE_SIZE),
    [filtered, page]
  );

  const openCreate = () => {
    setEditing(null);
    setName('');
    setExpenseScope(scopeFilter === 'personal' ? 'personal' : 'business');
    setCategory('Transport');
    setAmountKes('');
    setDateStr(getTodayNairobiDateKey());
    setPaymentMethod('cash');
    setSupplier('');
    setReferenceNumber('');
    setDescription('');
    setReceiptDataUrl(undefined);
    setReceiptName(undefined);
    setError(null);
    setModalOpen(true);
  };

  const openEdit = (exp: Expense) => {
    setDetailExpenseId(null);
    setEditing(exp);
    setName(exp.name);
    setExpenseScope(getExpenseScope(exp));
    setCategory(exp.category);
    setAmountKes((exp.amountMinor / 100).toFixed(2));
    setDateStr(getNairobiDateKey(getExpenseTransactionDate(exp)));
    setPaymentMethod(exp.paymentMethod);
    setSupplier(exp.supplier);
    setReferenceNumber(exp.referenceNumber);
    setDescription(exp.description);
    setReceiptDataUrl(exp.receiptDataUrl);
    setReceiptName(exp.receiptName);
    setError(null);
    setModalOpen(true);
  };

  const handleReceiptPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Attach a JPG, PNG, or WebP receipt image.');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setError('Receipt image must be smaller than 8 MB.');
      return;
    }
    try {
      const compressed = await compressReceiptToDataUrl(file);
      setReceiptDataUrl(compressed);
      setReceiptName(file.name);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not attach receipt.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Expense description is required.');
      return;
    }
    const amtMinor = parseMoneyToMinor(amountKes);
    if (amtMinor === null || amtMinor <= 0) {
      setError('Enter a valid amount greater than KES 0.');
      return;
    }
    const expenseDate = parseDateInputToNairobiMs(dateStr, 'midday');

    if (
      !editing &&
      referenceNumber.trim() &&
      expenses.some(
        (x) =>
          x.referenceNumber &&
          x.referenceNumber.toLowerCase() === referenceNumber.trim().toLowerCase() &&
          x.amountMinor === amtMinor
      )
    ) {
      setError('An expense with this exact reference number and amount already exists.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const now = Date.now();
      await saveExpense({
        id: editing?.id || generateId('exp'),
        businessId: workspaceId,
        name: name.trim(),
        expenseScope,
        category,
        amountMinor: amtMinor,
        expenseDate,
        paymentMethod,
        supplier: supplier.trim(),
        description: description.trim(),
        referenceNumber: referenceNumber.trim(),
        receiptDataUrl,
        receiptName,
        createdBy: editing?.createdBy || user?.uid || 'local',
        createdByName: editing?.createdByName || user?.displayName || user?.email || 'Local User',
        createdAt: editing?.createdAt || now,
        updatedAt: now,
        version: editing?.version || 0,
      });
      setModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save expense.');
    } finally {
      setSaving(false);
    }
  };

  const handleSoftDelete = async (exp: Expense) => {
    await saveExpense({ ...exp, deletedAt: Date.now() });
    setModalOpen(false);
    setDetailExpenseId(null);
  };

  return (
    <div className="space-y-3.5">
      <DatePeriodFilter
        period={activePeriod}
        onChange={setActivePeriod}
        trailing={
          canManage ? (
            <button
              type="button"
              onClick={openCreate}
              className="min-h-[36px] px-4 rounded-full dp-glass-orange-cta text-xs font-bold inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Expense
            </button>
          ) : undefined
        }
      />

      {/* Minimalist Toolbar matching Inventory benchmark */}
      <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_170px_170px] gap-2">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search description, ref, supplier…"
            aria-label="Search expenses"
            className="w-full h-10 pl-10 pr-9 rounded-full dp-glass-input text-xs"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear expense search"
              className="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full dp-glass-control flex items-center justify-center"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
        <GlassSelect
          size="sm"
          value={scopeFilter}
          onChange={(v) => setScopeFilter(v as 'all' | ExpenseScope)}
          options={[
            { value: 'all', label: 'All types' },
            { value: 'business', label: 'Business expenses' },
            { value: 'personal', label: 'Personal expenses' },
          ]}
          ariaLabel="Filter by expense type"
        />
        <GlassSelect
          size="sm"
          value={categoryFilter}
          onChange={(v) => setCategoryFilter(v as 'all' | ExpenseCategory)}
          options={[
            { value: 'all', label: 'All categories' },
            ...EXPENSE_CATEGORIES.map((c) => ({ value: c, label: c })),
          ]}
          ariaLabel="Filter by expense category"
        />
      </div>

      {/* Minimalist Transaction List (summaries live in Reports) */}
      {filtered.length === 0 ? (
        <div className="rounded-[24px] dp-glass-regular py-10 px-4 text-center space-y-2">
          <Receipt className="w-7 h-7 mx-auto text-slate-400" />
          <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">
            No expenses in {activePeriod.label}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Record business operating expenses or personal expenses separately.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="rounded-[24px] dp-glass-regular divide-y divide-slate-200/50 dark:divide-white/10 overflow-hidden">
            {pagedExpenses.map((exp) => {
              const scope = getExpenseScope(exp);
              const refLabel = exp.referenceNumber || exp.id.slice(-6).toUpperCase();
              return (
                <div key={exp.id} className="px-4 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-[#0A1C3F] dark:text-slate-100 truncate">
                      {exp.name}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate tabular-nums">
                      <span className="font-mono">{refLabel}</span> ·{' '}
                      {formatNairobiDateTime(getExpenseTransactionDate(exp), { includeTime: false })} ·{' '}
                      {exp.category} · {scope === 'personal' ? 'Personal' : 'Business'}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100 tabular-nums">
                      {formatMoney(exp.amountMinor)}
                    </p>
                    <button
                      type="button"
                      onClick={() => setDetailExpenseId(exp.id)}
                      className="min-h-[34px] px-3 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F] dark:text-slate-100"
                    >
                      Details
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          <ListPagination
            page={page}
            pageSize={DEFAULT_LIST_PAGE_SIZE}
            totalItems={filtered.length}
            onPageChange={setPage}
          />
        </div>
      )}

      <ExpenseDetailsModal
        open={Boolean(detailExpense)}
        expense={detailExpense}
        canManage={canManage}
        onClose={() => setDetailExpenseId(null)}
        onEdit={openEdit}
        onDelete={(exp) => void handleSoftDelete(exp)}
      />

      <ModalSheet
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Edit Expense' : 'Record Expense'}
        subtitle="Choose Business (operating cost) or Personal (kept out of business profit)"
        size="md"
      >
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] dark:text-slate-200 mb-1">
              Expense Type
            </label>
            <GlassSelect
              value={expenseScope}
              onChange={(v) => setExpenseScope(v as ExpenseScope)}
              options={[
                { value: 'business', label: 'Business Expense', sublabel: 'Deducted from net business profit' },
                { value: 'personal', label: 'Personal Expense', sublabel: 'Tracked separately — never reduces business profit' },
              ]}
              ariaLabel="Expense type"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] dark:text-slate-200 mb-1">
              Description / Name *
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Delivery motorbike fuel"
              className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] dark:text-slate-200 mb-1">Category</label>
              <GlassSelect
                value={category}
                onChange={(v) => setCategory(v as ExpenseCategory)}
                options={EXPENSE_CATEGORIES.map((c) => ({ value: c, label: c }))}
                ariaLabel="Expense category"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] dark:text-slate-200 mb-1">Amount (KES) *</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={amountKes}
                onChange={(e) => setAmountKes(e.target.value)}
                placeholder="0.00"
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] dark:text-slate-200 mb-1">Date</label>
              <input
                type="date"
                value={dateStr}
                onChange={(e) => setDateStr(e.target.value)}
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] dark:text-slate-200 mb-1">Payment Method</label>
              <GlassSelect
                value={paymentMethod}
                onChange={(v) => setPaymentMethod(v as PaymentMethod)}
                options={[
                  { value: 'cash', label: 'Cash' },
                  { value: 'mpesa', label: 'M-Pesa' },
                  { value: 'bank_transfer', label: 'Bank Transfer' },
                  { value: 'credit', label: 'Credit' },
                  { value: 'other', label: 'Other' },
                ]}
                ariaLabel="Expense payment method"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] dark:text-slate-200 mb-1">Supplier / Payee</label>
              <input
                type="text"
                value={supplier}
                onChange={(e) => setSupplier(e.target.value)}
                placeholder="e.g. Shell Station"
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] dark:text-slate-200 mb-1">Reference Number</label>
              <input
                type="text"
                value={referenceNumber}
                onChange={(e) => setReferenceNumber(e.target.value)}
                placeholder="Receipt / M-Pesa ref"
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] dark:text-slate-200 mb-1">Notes</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional notes"
              className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-[#0A1C3F] dark:text-slate-200">
              Receipt Attachment (optional)
            </label>
            <label className="inline-flex items-center gap-2 min-h-[40px] px-4 rounded-full dp-glass-control text-xs font-semibold cursor-pointer">
              <ImageIcon className="w-4 h-4" />
              {receiptName ? `Attached: ${receiptName}` : 'Upload compressed receipt image'}
              <input type="file" accept="image/*" onChange={handleReceiptPick} className="sr-only" />
            </label>
            {receiptDataUrl && (
              <div className="flex items-center gap-3 pt-1">
                <img
                  src={receiptDataUrl}
                  alt="Receipt preview"
                  className="w-16 h-16 rounded-xl object-cover border border-slate-200"
                />
                <button
                  type="button"
                  onClick={() => {
                    setReceiptDataUrl(undefined);
                    setReceiptName(undefined);
                  }}
                  className="text-xs font-semibold text-red-600 hover:underline"
                >
                  Remove receipt
                </button>
              </div>
            )}
          </div>
          {error && (
            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-2xl px-3.5 py-2">
              {error}
            </p>
          )}
          <div className="flex items-center justify-between gap-2 pt-2">
            {editing ? (
              <button
                type="button"
                onClick={() => void handleSoftDelete(editing)}
                className="min-h-[42px] px-4 rounded-full bg-red-50 text-red-700 border border-red-200 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete
              </button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="min-h-[42px] px-4 rounded-full dp-glass-control text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="min-h-[42px] px-5 rounded-full dp-glass-orange-cta text-xs font-bold disabled:opacity-50"
              >
                {saving ? 'Saving…' : editing ? 'Save Changes' : 'Save Expense'}
              </button>
            </div>
          </div>
        </form>
      </ModalSheet>
    </div>
  );
};
