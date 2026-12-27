import React, { useMemo, useState } from 'react';
import { Image as ImageIcon, Plus, Receipt, Search, Trash2 } from 'lucide-react';
import { GlassSelect } from '../../components/GlassSelect';
import { ModalSheet } from '../../components/ModalSheet';
import { useApp } from '../../core/AppContext';
import { formatMoney, parseMoneyToMinor } from '../../core/money';
import { EXPENSE_CATEGORIES, type Expense, type ExpenseCategory, type PaymentMethod } from '../../core/types';
import { generateId } from '../../core/validation';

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

export const ExpensesView: React.FC = () => {
  const { workspaceId, user, expenses, permissions, isOwner, saveExpense } = useApp();
  const canManage = isOwner || permissions.canManageExpenses;

  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | ExpenseCategory>('all');
  const [monthFilter, setMonthFilter] = useState('all');

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [receiptPreview, setReceiptPreview] = useState<Expense | null>(null);

  const [name, setName] = useState('');
  const [category, setCategory] = useState<ExpenseCategory>('Transport');
  const [amountKes, setAmountKes] = useState('');
  const [dateStr, setDateStr] = useState(() => new Date().toISOString().slice(0, 10));
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [supplier, setSupplier] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [description, setDescription] = useState('');
  const [receiptDataUrl, setReceiptDataUrl] = useState<string | undefined>(undefined);
  const [receiptName, setReceiptName] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const monthOptions = useMemo(() => {
    const months = new Set<string>();
    for (const e of expenses) {
      months.add(new Date(e.expenseDate).toISOString().slice(0, 7));
    }
    return [...months].sort().reverse();
  }, [expenses]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return expenses.filter((e) => {
      if (categoryFilter !== 'all' && e.category !== categoryFilter) return false;
      if (monthFilter !== 'all' && new Date(e.expenseDate).toISOString().slice(0, 7) !== monthFilter) {
        return false;
      }
      if (!q) return true;
      return (
        e.name.toLowerCase().includes(q) ||
        e.supplier.toLowerCase().includes(q) ||
        e.referenceNumber.toLowerCase().includes(q) ||
        e.category.toLowerCase().includes(q)
      );
    });
  }, [expenses, search, categoryFilter, monthFilter]);

  const filteredTotalMinor = useMemo(
    () => filtered.reduce((sum, e) => sum + Math.max(0, e.amountMinor), 0),
    [filtered]
  );

  const openCreate = () => {
    setEditing(null);
    setName('');
    setCategory('Transport');
    setAmountKes('');
    setDateStr(new Date().toISOString().slice(0, 10));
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
    setEditing(exp);
    setName(exp.name);
    setCategory(exp.category);
    setAmountKes((exp.amountMinor / 100).toFixed(2));
    setDateStr(new Date(exp.expenseDate).toISOString().slice(0, 10));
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
      setError('Expense name is required.');
      return;
    }
    const amtMinor = parseMoneyToMinor(amountKes);
    if (amtMinor === null || amtMinor <= 0) {
      setError('Enter a valid amount greater than KES 0.');
      return;
    }
    const parsedDate = Date.parse(dateStr);
    const expenseDate = Number.isFinite(parsedDate) ? parsedDate : Date.now();

    // Duplicate reference warning/guard when creating new expense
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
  };

  return (
    <div className="space-y-4">
      <div className="rounded-[24px] dp-glass-prominent p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[0.6875rem] font-semibold text-slate-500 uppercase tracking-wider">
            Filtered Expenses Total ({filtered.length})
          </p>
          <p className="text-2xl font-bold text-[#0A1C3F] tabular-nums mt-0.5">
            {formatMoney(filteredTotalMinor)}
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={openCreate}
            className="min-h-[42px] px-5 rounded-full dp-glass-orange-cta text-xs font-bold inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            Add Expense
          </button>
        )}
      </div>

      <div className="grid sm:grid-cols-3 gap-2.5">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search expense, supplier, ref…"
            className="w-full h-11 pl-10 pr-4 rounded-full dp-glass-input text-xs"
          />
        </div>
        <GlassSelect
          value={categoryFilter}
          onChange={(v) => setCategoryFilter(v as 'all' | ExpenseCategory)}
          options={[
            { value: 'all', label: 'All categories' },
            ...EXPENSE_CATEGORIES.map((c) => ({ value: c, label: c })),
          ]}
          ariaLabel="Filter by expense category"
        />
        <GlassSelect
          value={monthFilter}
          onChange={setMonthFilter}
          options={[
            { value: 'all', label: 'All months' },
            ...monthOptions.map((m) => ({ value: m, label: m })),
          ]}
          ariaLabel="Filter by month"
        />
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-[24px] dp-glass-regular py-10 px-4 text-center space-y-2">
          <Receipt className="w-7 h-7 mx-auto text-slate-400" />
          <p className="text-sm font-bold text-[#0A1C3F]">No expenses recorded yet</p>
          <p className="text-xs text-slate-500">
            Log rent, fuel, transport, utilities, salaries, and other operating costs to track real operating profit.
          </p>
        </div>
      ) : (
        <div className="rounded-[24px] dp-glass-regular divide-y divide-slate-100 overflow-hidden">
          {filtered.map((exp) => (
            <div key={exp.id} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="font-bold text-[#0A1C3F] truncate">{exp.name}</p>
                  <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[0.625rem] font-semibold">
                    {exp.category}
                  </span>
                </div>
                <p className="text-slate-500 mt-0.5">
                  {new Date(exp.expenseDate).toLocaleDateString('en-KE', { dateStyle: 'medium' })} ·{' '}
                  {exp.paymentMethod.replace('_', ' ')}
                  {exp.supplier ? ` · ${exp.supplier}` : ''}
                  {exp.referenceNumber ? ` · Ref: ${exp.referenceNumber}` : ''}
                </p>
                {exp.description && <p className="text-slate-600 mt-0.5 truncate">{exp.description}</p>}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {exp.receiptDataUrl && (
                  <button
                    type="button"
                    onClick={() => setReceiptPreview(exp)}
                    className="p-2 rounded-full dp-glass-control text-[#0A1C3F]"
                    title="View receipt"
                    aria-label="View receipt"
                  >
                    <ImageIcon className="w-4 h-4" />
                  </button>
                )}
                <div className="text-right">
                  <p className="text-sm font-bold text-[#0A1C3F] tabular-nums">
                    {formatMoney(exp.amountMinor)}
                  </p>
                  {canManage && (
                    <button
                      type="button"
                      onClick={() => openEdit(exp)}
                      className="text-[0.6875rem] font-semibold text-[#FF6B00] hover:underline"
                    >
                      Edit
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <ModalSheet
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Edit Expense' : 'Record Expense'}
        subtitle="Operating cost entry (separate from sales & inventory purchases)"
        size="md"
      >
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Expense Name *</label>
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
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Category</label>
              <GlassSelect
                value={category}
                onChange={(v) => setCategory(v as ExpenseCategory)}
                options={EXPENSE_CATEGORIES.map((c) => ({ value: c, label: c }))}
                ariaLabel="Expense category"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Amount (KES) *</label>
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
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Date</label>
              <input
                type="date"
                value={dateStr}
                onChange={(e) => setDateStr(e.target.value)}
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Payment Method</label>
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
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Supplier / Payee</label>
              <input
                type="text"
                value={supplier}
                onChange={(e) => setSupplier(e.target.value)}
                placeholder="e.g. Shell Station"
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Reference Number</label>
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
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Description / Notes</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional notes"
              className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-[#0A1C3F]">Receipt Attachment (optional)</label>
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

      <ModalSheet
        open={Boolean(receiptPreview)}
        onClose={() => setReceiptPreview(null)}
        title={receiptPreview?.name || 'Receipt'}
        subtitle={receiptPreview ? formatMoney(receiptPreview.amountMinor) : undefined}
        size="md"
      >
        {receiptPreview?.receiptDataUrl && (
          <img
            src={receiptPreview.receiptDataUrl}
            alt="Expense receipt"
            className="w-full rounded-2xl border border-slate-200 object-contain max-h-[65dvh]"
          />
        )}
      </ModalSheet>
    </div>
  );
};
