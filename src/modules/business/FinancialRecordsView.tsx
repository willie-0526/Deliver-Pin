import React, { useEffect, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, Search, X } from 'lucide-react';
import { DatePeriodFilter } from '../../components/DatePeriodFilter';
import { GlassSelect } from '../../components/GlassSelect';
import {
  DEFAULT_LIST_PAGE_SIZE,
  ListPagination,
  paginateItems,
} from '../../components/ListPagination';
import { ModalSheet } from '../../components/ModalSheet';
import { useApp } from '../../core/AppContext';
import { formatNairobiDateTime, type DatePeriod } from '../../core/datePeriods';
import {
  buildFinancialLedgerEntries,
  type FinancialLedgerEntry,
  type LedgerEntryType,
} from '../../core/financials';
import { formatMoney } from '../../core/money';
import { exportLedgerCsv, exportLedgerExcel } from '../../core/reportExport';
import { ExpenseDetailsModal } from './ExpenseDetailsModal';

interface FinancialRecordsViewProps {
  period: DatePeriod;
  onChangePeriod: (next: DatePeriod) => void;
  onOpenSale?: (saleId: string) => void;
  onOpenOrder?: (orderId: string) => void;
}

type FilterType = 'all' | LedgerEntryType;

const TYPE_OPTIONS: { value: FilterType; label: string }[] = [
  { value: 'all', label: 'All types' },
  { value: 'income', label: 'Income (Sales)' },
  { value: 'customer_payment', label: 'Customer Payments' },
  { value: 'customer_advance', label: 'Customer Advances' },
  { value: 'expense', label: 'Business Expenses' },
  { value: 'personal_expense', label: 'Personal Expenses' },
  { value: 'inventory_purchase', label: 'Inventory Purchases' },
  { value: 'supplier_payment', label: 'Supplier Payments' },
  { value: 'refund', label: 'Refunds' },
];

export const FinancialRecordsView: React.FC<FinancialRecordsViewProps> = ({
  period,
  onChangePeriod,
  onOpenSale,
  onOpenOrder,
}) => {
  const { sales, orders, expenses, inventoryMovements, permissions, isOwner } = useApp();
  const canView =
    isOwner ||
    permissions.canViewFinancialReports ||
    permissions.canManageSales ||
    permissions.canManageExpenses;

  const [typeFilter, setTypeFilter] = useState<FilterType>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const [detailEntry, setDetailEntry] = useState<FinancialLedgerEntry | null>(null);
  const [detailExpenseId, setDetailExpenseId] = useState<string | null>(null);

  const detailExpense = useMemo(
    () => (detailExpenseId ? expenses.find((e) => e.id === detailExpenseId) || null : null),
    [expenses, detailExpenseId]
  );

  const allEntries = useMemo(
    () =>
      buildFinancialLedgerEntries({
        sales,
        orders,
        expenses,
        inventoryMovements,
        range: { fromMs: period.fromMs, toMs: period.toMs },
      }),
    [sales, orders, expenses, inventoryMovements, period.fromMs, period.toMs]
  );

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const e of allEntries) set.add(e.category);
    return [...set].sort();
  }, [allEntries]);

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allEntries.filter((e) => {
      if (typeFilter === 'supplier_payment') {
        if (!e.isSupplierPayment) return false;
      } else if (typeFilter !== 'all' && e.type !== typeFilter) {
        return false;
      }
      if (categoryFilter !== 'all' && e.category !== categoryFilter) return false;
      if (!q) return true;
      const hay = [e.title, e.subtitle, e.category, e.partyName, e.reference, e.paymentMethod]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [allEntries, typeFilter, categoryFilter, search]);

  useEffect(() => {
    setPage(1);
  }, [typeFilter, categoryFilter, search, period.startDateKey, period.endDateKey]);

  const pagedEntries = useMemo(
    () => paginateItems(filteredEntries, page, DEFAULT_LIST_PAGE_SIZE),
    [filteredEntries, page]
  );

  const handleOpenDetails = (entry: FinancialLedgerEntry) => {
    if (entry.sourceKind === 'sale' && onOpenSale) {
      onOpenSale(entry.sourceRecordId);
      return;
    }
    if (entry.sourceKind === 'order' && onOpenOrder) {
      onOpenOrder(entry.sourceRecordId);
      return;
    }
    if (entry.sourceKind === 'expense') {
      setDetailExpenseId(entry.sourceRecordId);
      return;
    }
    setDetailEntry(entry);
  };

  if (!canView) {
    return (
      <div className="rounded-[24px] dp-glass-regular p-8 text-center space-y-2">
        <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">Financial records restricted</p>
        <p className="text-xs text-slate-600 dark:text-slate-300">
          Ask your business owner for financial or sales permission to inspect the transaction ledger.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3.5">
      <DatePeriodFilter
        period={period}
        onChange={onChangePeriod}
        trailing={
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => exportLedgerExcel(filteredEntries, period.label)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full dp-glass-control text-[0.6875rem] font-semibold text-[#0A1C3F] dark:text-slate-100"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Excel
            </button>
            <button
              type="button"
              onClick={() => exportLedgerCsv(filteredEntries, period.label)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full dp-glass-control text-[0.6875rem] font-semibold text-[#0A1C3F] dark:text-slate-100"
            >
              <Download className="w-3.5 h-3.5" />
              CSV
            </button>
          </div>
        }
      />

      {/* Minimalist Toolbar */}
      <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_180px_170px] gap-2">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search description, ref, party…"
            aria-label="Search financial records"
            className="w-full h-10 pl-10 pr-9 rounded-full dp-glass-input text-xs"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear ledger search"
              className="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full dp-glass-control flex items-center justify-center"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
        <GlassSelect
          size="sm"
          value={typeFilter}
          onChange={(v) => setTypeFilter(v as FilterType)}
          ariaLabel="Filter by transaction type"
          options={TYPE_OPTIONS}
        />
        <GlassSelect
          size="sm"
          value={categoryFilter}
          onChange={setCategoryFilter}
          ariaLabel="Filter by category"
          options={[
            { value: 'all', label: 'All categories' },
            ...categories.map((c) => ({ value: c, label: c })),
          ]}
        />
      </div>

      {/* Minimalist Ledger List (summaries live in Reports) */}
      {filteredEntries.length === 0 ? (
        <div className="rounded-[24px] dp-glass-regular py-10 px-4 text-center space-y-1.5">
          <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">
            No financial records in this period
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Switch the date period or clear filters to inspect other transactions.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="rounded-[24px] dp-glass-regular divide-y divide-slate-200/50 dark:divide-white/10 overflow-hidden">
            {pagedEntries.map((entry) => {
              const isOut = entry.direction === 'out';
              return (
                <div key={entry.id} className="px-4 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-[#0A1C3F] dark:text-slate-100 truncate">
                      {entry.title}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate tabular-nums">
                      <span className="font-mono">{entry.reference}</span> ·{' '}
                      {formatNairobiDateTime(entry.timestamp, { includeTime: false })} ·{' '}
                      {entry.category}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <p
                      className={`text-sm font-bold tabular-nums ${
                        entry.type === 'refund'
                          ? 'text-red-700 dark:text-red-300'
                          : isOut
                            ? 'text-amber-700 dark:text-amber-300'
                            : 'text-[#0D9488] dark:text-teal-300'
                      }`}
                    >
                      {isOut ? `−${formatMoney(entry.amountMinor)}` : formatMoney(entry.amountMinor)}
                    </p>
                    <button
                      type="button"
                      onClick={() => handleOpenDetails(entry)}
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
            totalItems={filteredEntries.length}
            onPageChange={setPage}
          />
        </div>
      )}

      {/* Expense Details Modal (read-only from Records ledger; full editing lives in Expenses) */}
      <ExpenseDetailsModal
        open={Boolean(detailExpense)}
        expense={detailExpense}
        canManage={false}
        onClose={() => setDetailExpenseId(null)}
      />

      {/* Fallback Record Details Modal (for inventory purchases & unlinked entries) */}
      <ModalSheet
        open={Boolean(detailEntry)}
        onClose={() => setDetailEntry(null)}
        title={detailEntry?.title || 'Record Details'}
        subtitle={
          detailEntry
            ? `${detailEntry.category} · ${formatNairobiDateTime(detailEntry.timestamp)} EAT`
            : undefined
        }
        size="md"
      >
        {detailEntry && (
          <div className="rounded-2xl border border-slate-200/70 dark:border-white/10 divide-y divide-slate-200/60 dark:divide-white/10 overflow-hidden text-xs">
            <RecordRow label="Reference" value={detailEntry.reference} mono />
            <RecordRow label="Category" value={detailEntry.category} />
            <RecordRow label="Party" value={detailEntry.partyName} />
            <RecordRow
              label="Amount"
              value={
                detailEntry.direction === 'out'
                  ? `−${formatMoney(detailEntry.amountMinor)}`
                  : formatMoney(detailEntry.amountMinor)
              }
            />
            {detailEntry.paymentMethod && (
              <RecordRow label="Method" value={detailEntry.paymentMethod.replace('_', ' ')} />
            )}
            <RecordRow label="Details" value={detailEntry.subtitle} />
          </div>
        )}
      </ModalSheet>
    </div>
  );
};

const RecordRow: React.FC<{ label: string; value: string; mono?: boolean }> = ({
  label,
  value,
  mono,
}) => (
  <div className="px-3.5 py-2.5 dp-surface-row flex items-center justify-between gap-3">
    <span className="text-slate-500 dark:text-slate-400 shrink-0">{label}</span>
    <span
      className={`font-semibold text-[#0A1C3F] dark:text-slate-100 text-right break-words ${
        mono ? 'font-mono' : ''
      }`}
    >
      {value}
    </span>
  </div>
);
