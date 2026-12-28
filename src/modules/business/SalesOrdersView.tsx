import React, { useEffect, useMemo, useState } from 'react';
import {
  Banknote,
  Copy,
  Edit3,
  FileSpreadsheet,
  Package,
  Plus,
  Receipt,
  Search,
  ShoppingBag,
  Store,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import { CsvImportExportModal } from '../../components/CsvImportExportModal';
import { GlassSelect } from '../../components/GlassSelect';
import { ModalSheet } from '../../components/ModalSheet';
import { PageLayoutShell } from '../../components/PageLayoutShell';
import { useApp } from '../../core/AppContext';
import {
  appNavigationManager,
  type RouteId,
} from '../../core/navigation/hierarchicalNavigation';
import { computeFinancialReport } from '../../core/financials';
import { localDb } from '../../core/localDb';
import { formatMoney, multiplyMinor, toMinorUnits } from '../../core/money';
import type {
  Customer,
  Delivery,
  LocalSyncBadge,
  Order,
  PaymentMethod,
  PaymentRecord,
  PaymentStatus,
  Product,
  Sale,
  SaleLineItem,
} from '../../core/types';
import { clampString, generateId, generateSequenceNumber, LIMITS } from '../../core/validation';
import { ExpensesView } from './ExpensesView';
import { FinancialReportsView } from './FinancialReportsView';
import { InventoryLedgerPanel } from './InventoryLedgerPanel';
import { getSyncBadgeLabel, PosView, ReceiptModal } from './PosView';

const PRODUCT_UNITS = ['Piece', 'Kilogram', 'Litre', 'Box', 'Carton', 'Bottle'] as const;

const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  mpesa: 'M-Pesa',
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
  credit: 'Credit note',
  other: 'Other',
};

interface SalesOrdersViewProps {
  initialCustomerForOrder?: Customer | null;
  onClearInitialCustomer?: () => void;
  onNavigateToDeliveries?: () => void;
}

const getOrderAmountPaidMinor = (o: Order): number => o.amountPaidMinor ?? 0;

const getOrderPaymentStatus = (o: Order): PaymentStatus => {
  if (o.paymentStatus) return o.paymentStatus;
  const paid = getOrderAmountPaidMinor(o);
  if (o.totalMinor > 0 && paid >= o.totalMinor) return 'paid';
  if (paid > 0) return 'partial';
  return 'unpaid';
};

export const SalesOrdersView: React.FC<SalesOrdersViewProps> = ({
  initialCustomerForOrder,
  onClearInitialCustomer,
  onNavigateToDeliveries,
}) => {
  const {
    navSnapshot,
    products,
    sales,
    orders,
    expenses,
    customers,
    workspaceId,
    activeBusiness,
    businessProfile,
    user,
    isOwner,
    permissions,
    syncHealth,
    saveProduct,
    saveSale,
    saveOrder,
    saveDelivery,
    convertOrderToSale,
    recordOrderPayment,
    recordSalePayment,
    cancelOrder,
  } = useApp();

  const canUsePos = isOwner || permissions.canUsePos;
  const canManageInventory = isOwner || permissions.canManageInventory || permissions.canManageProducts;
  const canManageExpenses = isOwner || permissions.canManageExpenses;
  const canImportCsv = isOwner || permissions.canImportCsv;
  const canViewFinancialReports = isOwner || permissions.canViewFinancialReports;

  type SalesSubTab = 'orders' | 'sales' | 'products' | 'inventory' | 'expenses' | 'reports';
  const salesStack = navSnapshot.sectionStacks.sales;
  const posOpen = salesStack[salesStack.length - 1]?.routeId === 'sales:pos';
  const subTab: SalesSubTab = (() => {
    for (let i = salesStack.length - 1; i >= 0; i--) {
      const rid = salesStack[i].routeId;
      if (rid === 'sales:products') return 'products';
      if (rid === 'sales:sales') return 'sales';
      if (rid === 'sales:inventory') return 'inventory';
      if (rid === 'sales:expenses') return 'expenses';
      if (rid === 'sales:reports') return 'reports';
      if (rid === 'sales:orders') return 'orders';
    }
    return 'orders';
  })();
  const setSubTab = (next: SalesSubTab) => {
    if (next === 'orders') {
      const current = appNavigationManager.getSectionStack('sales');
      if (current.length > 1 || current[0]?.routeId !== 'sales:root') {
        appNavigationManager.pushRoute('sales:orders');
      }
      return;
    }
    appNavigationManager.pushRoute(`sales:${next}` as RouteId);
  };
  const setPosOpen = (open: boolean) => {
    if (open) {
      appNavigationManager.pushRoute('sales:pos');
    } else {
      const current = appNavigationManager.getSectionStack('sales');
      const withoutPos = current.filter((entry) => entry.routeId !== 'sales:pos');
      appNavigationManager.setSectionStack('sales', withoutPos, 'replace');
    }
  };
  const handleRegisterPosBackHandler = React.useCallback((fn: (() => boolean) | null) => {
    appNavigationManager.setNestedBackHandler('sales', fn);
  }, []);
  const [csvModalOpen, setCsvModalOpen] = useState(false);
  const [receiptSale, setReceiptSale] = useState<Sale | null>(null);
  const [pendingKeys, setPendingKeys] = useState<Set<string>>(() => new Set());
  const [searchQuery, setSearchQuery] = useState('');

  const [productModalOpen, setProductModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [saleModalOpen, setSaleModalOpen] = useState(false);
  const [orderModalOpen, setOrderModalOpen] = useState(Boolean(initialCustomerForOrder));
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);
  const [repeatSourceOrder, setRepeatSourceOrder] = useState<Order | null>(null);
  const [paymentTarget, setPaymentTarget] = useState<
    | { kind: 'order'; record: Order; mode?: 'payment' | 'refund' }
    | { kind: 'sale'; record: Sale; mode?: 'payment' | 'refund' }
    | null
  >(null);
  const [actionMessage, setActionMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [convertingOrderId, setConvertingOrderId] = useState<string | null>(null);

  // Track exact per-sale local sync state honestly
  useEffect(() => {
    let active = true;
    localDb
      .getPendingEntityKeys(workspaceId)
      .then((keys) => {
        if (active) setPendingKeys(keys);
      })
      .catch(() => {
        // Ignore read error
      });
    return () => {
      active = false;
    };
  }, [workspaceId, sales.length, syncHealth.pendingCount]);

  const getSaleSyncBadge = (saleId: string): LocalSyncBadge => {
    if (workspaceId === 'local') return 'saved_locally';
    if (pendingKeys.has(`sales:${saleId}`)) {
      return syncHealth.unresolvedError ? 'sync_failed' : 'pending_sync';
    }
    return 'synced';
  };

  // Open Create Order modal whenever invoked from Customer Details (even if already mounted)
  useEffect(() => {
    if (initialCustomerForOrder) {
      setEditingOrder(null);
      setRepeatSourceOrder(null);
      setSubTab('orders');
      setOrderModalOpen(true);
    }
  }, [initialCustomerForOrder]);

  // Strictly separate completed Sales Revenue from unconverted Order Pipeline & Advances
  const kpis = useMemo(() => {
    const report = computeFinancialReport({
      sales,
      expenses,
      products,
      orders,
      range: { fromMs: null, toMs: null },
    });
    return {
      totalSalesMinor: report.netSalesMinor,
      collectedMinor: report.cashCollectedTotalMinor,
      mpesaMinor: report.collectedMpesaMinor,
      cashMinor: report.collectedCashMinor,
      balanceMinor: report.receivablesMinor,
      orderPipelineMinor: report.unconvertedOrderValueMinor,
      orderAdvancesMinor: report.orderAdvancesCollectedMinor,
      unconvertedOrderCount: report.unconvertedOrderCount,
    };
  }, [sales, orders, expenses, products]);

  // Context-aware offline search over already-loaded local data (no extra DB queries)
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredProducts = useMemo(() => {
    if (!normalizedQuery) return products;
    return products.filter((p) => {
      const hay = [p.name, p.sku, p.barcode, p.category].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [products, normalizedQuery]);

  const filteredOrders = useMemo(() => {
    if (!normalizedQuery) return orders;
    return orders.filter((o) => {
      const itemNames = o.items.map((i) => i.name).join(' ');
      const hay = [o.orderNumber, o.customerName, o.notes, itemNames].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [orders, normalizedQuery]);

  const filteredSales = useMemo(() => {
    if (!normalizedQuery) return sales;
    return sales.filter((s) => {
      const itemNames = s.items.map((i) => i.name).join(' ');
      const hay = [s.saleNumber, s.receiptNumber, s.customerName, s.mpesaReference, s.notes, itemNames]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [sales, normalizedQuery]);

  const searchPlaceholder =
    subTab === 'products'
      ? 'Search products by name, SKU, or barcode…'
      : subTab === 'orders'
        ? 'Search orders by customer, number, or item…'
        : subTab === 'sales'
          ? 'Search sales by customer, receipt, or M-Pesa ref…'
          : 'Search products, orders, or sales…';

  const handleOpenNewOrder = () => {
    setEditingOrder(null);
    setRepeatSourceOrder(null);
    setOrderModalOpen(true);
  };

  const handleEditOrder = (order: Order) => {
    setRepeatSourceOrder(null);
    setEditingOrder(order);
    setOrderModalOpen(true);
  };

  const handleRepeatOrder = (order: Order) => {
    setEditingOrder(null);
    setRepeatSourceOrder(order);
    setOrderModalOpen(true);
  };

  const handleFulfillAndConvert = async (order: Order) => {
    if (convertingOrderId) return;
    setActionMessage(null);
    setConvertingOrderId(order.id);
    try {
      const res = await convertOrderToSale(order.id, { markFulfilledNow: true, deductInventory: false });
      setActionMessage({
        kind: 'ok',
        text: res.alreadyConverted
          ? `${order.orderNumber} is already linked to Sale ${res.sale.saleNumber}.`
          : `${order.orderNumber} fulfilled and converted to Sale ${res.sale.saleNumber}.`,
      });
    } catch (err) {
      setActionMessage({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Unable to convert order to sale.',
      });
    } finally {
      setConvertingOrderId(null);
    }
  };

  const handleCancelOrder = async (order: Order) => {
    setActionMessage(null);
    try {
      await cancelOrder(order.id, 'Cancelled from Sales & Orders');
      setActionMessage({
        kind: 'ok',
        text: `${order.orderNumber} cancelled. Unpaid customer balance reversed.`,
      });
    } catch (err) {
      setActionMessage({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Unable to cancel order.',
      });
    }
  };

  const handleRecordPayment = async (payment: PaymentRecord) => {
    if (!paymentTarget) return;
    setActionMessage(null);

    if (paymentTarget.kind === 'order') {
      const order = paymentTarget.record;
      if (order.status === 'cancelled') {
        throw new Error('Cannot record a payment on a cancelled order.');
      }
      if (order.saleId) {
        throw new Error(`Order already converted to Sale ${order.saleNumber || order.saleId}. Record payment on the Sale.`);
      }
      await recordOrderPayment(order.id, payment);
      setActionMessage({
        kind: 'ok',
        text: `${payment.type === 'refund' ? 'Refund' : 'Payment'} of ${formatMoney(payment.amountMinor)} saved on ${order.orderNumber}.`,
      });
    } else {
      const sale = paymentTarget.record;
      await recordSalePayment(sale.id, payment);
      setActionMessage({
        kind: 'ok',
        text: `${payment.type === 'refund' ? 'Refund' : 'Payment'} of ${formatMoney(payment.amountMinor)} saved on ${sale.saleNumber}.`,
      });
    }

    setPaymentTarget(null);
  };

  return (
    <>
      <PageLayoutShell
        title="Sales & Orders"
        subtitle="Orders, products & payments"
        actions={
          <>
            {permissions.canManageProducts && (
              <button
                type="button"
                onClick={() => {
                  setEditingProduct(null);
                  setProductModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full dp-glass-control text-[#0A1C3F] text-xs font-semibold"
              >
                <Plus className="w-3.5 h-3.5" />
                Product
              </button>
            )}
            {permissions.canManageSales && subTab === 'sales' && (
              <button
                type="button"
                onClick={() => setSaleModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full dp-glass-orange-cta text-xs font-bold"
              >
                <Plus className="w-3.5 h-3.5" />
                Record Sale
              </button>
            )}
            {permissions.canManageOrders && subTab !== 'sales' && (
              <button
                type="button"
                onClick={handleOpenNewOrder}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full dp-glass-orange-cta text-xs font-bold"
              >
                <Plus className="w-3.5 h-3.5" />
                New Order
              </button>
            )}
          </>
        }
        subHeader={
          <div className="space-y-2.5 w-full">
            {(subTab === 'orders' || subTab === 'products' || subTab === 'sales') && (
              <div className="relative w-full">
                <Search className="w-4 h-4 text-slate-500 dark:text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder}
                  className="w-full min-h-[40px] pl-10 pr-10 rounded-full dp-glass-input text-xs sm:text-sm"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full dp-glass-control flex items-center justify-center"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}

            <div className="flex items-center justify-between gap-2 w-full">
              <div className="flex items-center gap-1.5 p-1 dp-glass-regular rounded-full max-w-full overflow-x-auto dp-no-scrollbar">
                {(
                  [
                    { id: 'orders', label: `Orders (${orders.length})`, show: true },
                    { id: 'products', label: `Products (${products.length})`, show: true },
                    { id: 'sales', label: `Sales (${sales.length})`, show: true },
                    { id: 'inventory', label: 'Inventory', show: canManageInventory },
                    { id: 'expenses', label: `Expenses (${expenses.length})`, show: canManageExpenses },
                    { id: 'reports', label: 'Reports', show: canViewFinancialReports },
                  ] as const
                )
                  .filter((t) => t.show)
                  .map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      aria-pressed={subTab === tab.id}
                      onClick={() => setSubTab(tab.id)}
                      className={`px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors tabular-nums ${
                        subTab === tab.id ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {canImportCsv && (
                  <button
                    type="button"
                    onClick={() => setCsvModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F]"
                    title="Import / Export CSV"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">CSV</span>
                  </button>
                )}
                {canUsePos && (
                  <button
                    type="button"
                    onClick={() => setPosOpen(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full dp-glass-navy-cta text-xs font-bold shadow-sm"
                  >
                    <Store className="w-3.5 h-3.5" />
                    POS
                  </button>
                )}
              </div>
            </div>
          </div>
        }
      >
        <div className="space-y-4">
        {/* 4-card KPI grid strictly showing completed Sales Revenue (Order Pipeline shown separately) */}
        {actionMessage && (
          <div
            className={`px-4 py-2.5 rounded-[20px] text-xs font-medium flex items-center justify-between gap-2 ${
              actionMessage.kind === 'ok' ? 'dp-glass-verified text-[#0F766E]' : 'bg-red-50 border border-red-200 text-red-700'
            }`}
          >
            <span>{actionMessage.text}</span>
            <button type="button" onClick={() => setActionMessage(null)} className="font-semibold underline shrink-0">
              Dismiss
            </button>
          </div>
        )}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-[22px] dp-glass-prominent p-3.5">
            <p className="text-[0.6875rem] font-medium text-slate-600">Sales revenue</p>
            <p className="text-sm sm:text-base font-bold text-[#0A1C3F] tabular-nums mt-0.5 truncate">
              {formatMoney(kpis.totalSalesMinor)}
            </p>
            {kpis.unconvertedOrderCount > 0 && (
              <p className="text-[0.625rem] text-slate-500 tabular-nums mt-0.5 truncate">
                Pipeline: {formatMoney(kpis.orderPipelineMinor)} ({kpis.unconvertedOrderCount})
              </p>
            )}
          </div>
          <div className="rounded-[22px] dp-glass-prominent p-3.5">
            <p className="text-[0.6875rem] font-medium text-slate-600">Collected (sales)</p>
            <p className="text-sm sm:text-base font-bold text-[#0D9488] tabular-nums mt-0.5 truncate">
              {formatMoney(kpis.collectedMinor)}
            </p>
            {kpis.balanceMinor > 0 ? (
              <p className="text-[0.625rem] text-amber-700 font-semibold tabular-nums mt-0.5 truncate">
                Bal: {formatMoney(kpis.balanceMinor)}
              </p>
            ) : kpis.orderAdvancesMinor > 0 ? (
              <p className="text-[0.625rem] text-slate-500 tabular-nums mt-0.5 truncate">
                Advances: {formatMoney(kpis.orderAdvancesMinor)}
              </p>
            ) : null}
          </div>
          <div className="rounded-[22px] dp-glass-prominent p-3.5">
            <p className="text-[0.6875rem] font-medium text-slate-600">M-Pesa (sales)</p>
            <p className="text-sm sm:text-base font-bold text-[#0A1C3F] tabular-nums mt-0.5 truncate">
              {formatMoney(kpis.mpesaMinor)}
            </p>
          </div>
          <div className="rounded-[22px] dp-glass-prominent p-3.5">
            <p className="text-[0.6875rem] font-medium text-slate-600">Cash (sales)</p>
            <p className="text-sm sm:text-base font-bold text-[#0A1C3F] tabular-nums mt-0.5 truncate">
              {formatMoney(kpis.cashMinor)}
            </p>
          </div>
        </div>

        <div>
        {subTab === 'orders' && (
          orders.length === 0 ? (
            <div className="rounded-[26px] dp-glass-prominent p-10 text-center space-y-2.5">
              <div className="w-12 h-12 rounded-full bg-white/75 border border-white/90 mx-auto flex items-center justify-center shadow-sm">
                <Truck className="w-6 h-6 text-[#0A1C3F]/70" />
              </div>
              <p className="text-sm font-bold text-[#0A1C3F]">No orders created yet</p>
              <p className="text-xs text-slate-600">
                Create customer orders with multiple items, record partial or full payments, and schedule deliveries.
              </p>
              {permissions.canManageOrders && (
                <button
                  type="button"
                  onClick={handleOpenNewOrder}
                  className="mt-2 inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full dp-glass-orange-cta text-xs font-bold"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Create Order
                </button>
              )}
            </div>
          ) : filteredOrders.length === 0 ? (
            <div className="rounded-[26px] dp-glass-prominent p-8 text-center space-y-2">
              <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">No matching orders found</p>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Try searching a different customer name, order number, or item.
              </p>
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="mt-1 inline-flex items-center gap-1.5 px-4 py-2 rounded-full dp-glass-control text-xs font-semibold"
              >
                Clear search
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredOrders.map((o) => {
                const paidMinor = getOrderAmountPaidMinor(o);
                const balanceMinor = Math.max(0, o.totalMinor - paidMinor);
                const payStatus = getOrderPaymentStatus(o);
                const itemCount = o.items.reduce((sum, i) => sum + i.quantity, 0);

                return (
                  <div key={o.id} className="rounded-[24px] dp-glass-prominent p-4 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-bold text-[#0A1C3F] truncate">{o.customerName}</p>
                          <span className="font-mono text-[0.6875rem] text-slate-500">{o.orderNumber}</span>
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[0.625rem] font-bold uppercase tracking-wide ${
                              payStatus === 'paid'
                                ? 'dp-badge-success'
                                : payStatus === 'partial'
                                  ? 'dp-badge-warning'
                                  : 'dp-badge-neutral'
                            }`}
                          >
                            {payStatus}
                          </span>
                          {o.saleId && (
                            <span className="px-2 py-0.5 rounded-full text-[0.625rem] font-mono font-semibold bg-teal-50 text-[#0F766E] border border-teal-200">
                              Sale: {o.saleNumber || o.saleId.slice(-6)}
                            </span>
                          )}
                          {o.status === 'cancelled' && (
                            <span className="px-2 py-0.5 rounded-full text-[0.625rem] font-bold bg-red-50 text-red-700 border border-red-200">
                              Cancelled
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-600 mt-0.5">
                          {itemCount} qty · {o.items.length} line(s) ·{' '}
                          <span className="capitalize">{o.status.replace('_', ' ')}</span>
                          {o.deliveryRequired ? ' · Delivery linked' : ' · Pickup'} ·{' '}
                          {new Date(o.createdAt).toLocaleDateString()}
                        </p>
                        {o.items.length > 0 && (
                          <p className="text-[0.6875rem] text-slate-600 mt-1 truncate">
                            {o.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}
                          </p>
                        )}
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-sm font-bold text-[#0A1C3F] tabular-nums">{formatMoney(o.totalMinor)}</p>
                        {paidMinor > 0 && (
                          <p className="text-[0.6875rem] text-[#0D9488] font-medium tabular-nums">
                            Paid: {formatMoney(paidMinor)}
                          </p>
                        )}
                        {balanceMinor > 0 && o.status !== 'cancelled' && (
                          <p className="text-[0.6875rem] text-amber-700 font-semibold tabular-nums">
                            Bal: {formatMoney(balanceMinor)}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200/60">
                      {!o.saleId && o.status !== 'cancelled' && balanceMinor > 0 && permissions.canManageOrders && (
                        <button
                          type="button"
                          onClick={() => setPaymentTarget({ kind: 'order', record: o, mode: 'payment' })}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-gradient-to-b from-[#14B8A6] to-[#0D9488] text-white text-xs font-bold shadow-sm border border-white/25"
                        >
                          <Banknote className="w-3.5 h-3.5" />
                          Record Payment
                        </button>
                      )}
                      {!o.saleId && o.status !== 'cancelled' && permissions.canManageOrders && permissions.canManageSales && (
                        <button
                          type="button"
                          disabled={convertingOrderId === o.id}
                          onClick={() => void handleFulfillAndConvert(o)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full dp-glass-orange-cta text-xs font-bold disabled:opacity-50"
                        >
                          <ShoppingBag className="w-3.5 h-3.5" />
                          {convertingOrderId === o.id ? 'Converting...' : 'Fulfill & Convert'}
                        </button>
                      )}
                      {!o.saleId && o.status !== 'cancelled' && permissions.canManageOrders && (
                        <button
                          type="button"
                          onClick={() => handleEditOrder(o)}
                          className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F]"
                        >
                          <Edit3 className="w-3 h-3" />
                          Edit
                        </button>
                      )}
                      {o.saleId && (
                        <button
                          type="button"
                          onClick={() => {
                            setSubTab('sales');
                            setSearchQuery(o.saleNumber || o.orderNumber);
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full dp-glass-control text-xs font-semibold text-[#0F766E]"
                        >
                          <Receipt className="w-3 h-3" />
                          View/Pay Sale
                        </button>
                      )}
                      {permissions.canManageOrders && (
                        <button
                          type="button"
                          onClick={() => handleRepeatOrder(o)}
                          className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F]"
                        >
                          <Copy className="w-3 h-3" />
                          Repeat
                        </button>
                      )}
                      {!o.saleId && o.status !== 'cancelled' && permissions.canManageOrders && (
                        <button
                          type="button"
                          onClick={() => void handleCancelOrder(o)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full border border-red-200/80 bg-red-50/75 text-red-700 text-xs font-semibold hover:bg-red-100/80"
                        >
                          <Trash2 className="w-3 h-3" />
                          Cancel
                        </button>
                      )}
                      {o.deliveryRequired && onNavigateToDeliveries && (
                        <button
                          type="button"
                          onClick={onNavigateToDeliveries}
                          className="ml-auto text-xs font-semibold text-[#FF6B00] hover:underline"
                        >
                          View delivery
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )
        )}

        {subTab === 'sales' && (
          sales.length === 0 ? (
            <div className="rounded-[26px] dp-glass-prominent p-10 text-center space-y-2.5">
              <div className="w-12 h-12 rounded-full bg-white/75 border border-white/90 mx-auto flex items-center justify-center shadow-sm">
                <ShoppingBag className="w-6 h-6 text-[#0A1C3F]/70" />
              </div>
              <p className="text-sm font-bold text-[#0A1C3F]">No sales recorded yet</p>
              <p className="text-xs text-slate-600">
                Record cash, M-Pesa, bank transfer, or credit sales with exact KES math.
              </p>
              {permissions.canManageSales && (
                <button
                  type="button"
                  onClick={() => setSaleModalOpen(true)}
                  className="mt-2 inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full dp-glass-orange-cta text-xs font-bold"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Record Sale
                </button>
              )}
            </div>
          ) : filteredSales.length === 0 ? (
            <div className="rounded-[26px] dp-glass-prominent p-8 text-center space-y-2">
              <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">No matching sales found</p>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Try searching a different customer name, sale number, or M-Pesa reference.
              </p>
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="mt-1 inline-flex items-center gap-1.5 px-4 py-2 rounded-full dp-glass-control text-xs font-semibold"
              >
                Clear search
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredSales.map((s) => {
                const balanceMinor = Math.max(0, s.totalMinor - s.amountPaidMinor);
                return (
                  <div key={s.id} className="rounded-[24px] dp-glass-prominent p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-bold text-[#0A1C3F] truncate">
                            {s.customerName || 'Walk-in customer'}
                          </p>
                          <span className="font-mono text-[0.6875rem] text-slate-500">{s.saleNumber}</span>
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[0.625rem] font-bold uppercase tracking-wide ${
                              s.paymentStatus === 'paid'
                                ? 'dp-badge-success'
                                : s.paymentStatus === 'partial'
                                  ? 'dp-badge-warning'
                                  : 'dp-badge-neutral'
                            }`}
                          >
                            {s.paymentStatus}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 mt-0.5">
                          {s.items.length} item(s) · {PAYMENT_METHOD_LABEL[s.paymentMethod]} ·{' '}
                          {new Date(s.createdAt).toLocaleDateString()}
                          {s.mpesaReference ? ` · Ref: ${s.mpesaReference}` : ''}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-sm font-bold text-[#0A1C3F] tabular-nums">{formatMoney(s.totalMinor)}</p>
                        {s.discountMinor > 0 && (
                          <p className="text-[0.6875rem] text-slate-500 tabular-nums">Disc: {formatMoney(s.discountMinor)}</p>
                        )}
                        {balanceMinor > 0 && (
                          <p className="text-[0.6875rem] text-amber-700 font-semibold tabular-nums">
                            Bal: {formatMoney(balanceMinor)}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="pt-2 border-t border-slate-200/60 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {(() => {
                          const syncMeta = getSyncBadgeLabel(getSaleSyncBadge(s.id));
                          return (
                            <span className={`px-2 py-0.5 rounded-full text-[0.625rem] font-semibold ${syncMeta.className}`}>
                              {syncMeta.label}
                            </span>
                          );
                        })()}
                        {(s.source === 'order_conversion' || s.orderId) && (
                          <span className="px-2 py-0.5 rounded-full text-[0.625rem] font-mono font-semibold bg-teal-50 text-[#0F766E] border border-teal-200">
                            {s.orderNumber || 'From Order'}
                          </span>
                        )}
                        {s.source === 'pos' && (
                          <span className="px-2 py-0.5 rounded-full text-[0.625rem] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                            POS
                          </span>
                        )}
                        {s.source === 'csv_import' && (
                          <span className="px-2 py-0.5 rounded-full text-[0.625rem] font-semibold bg-sky-50 text-sky-800 border border-sky-200">
                            CSV Import
                          </span>
                        )}
                        {s.missingCostFlag && (
                          <span className="px-2 py-0.5 rounded-full text-[0.625rem] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                            Missing cost
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setReceiptSale(s)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F]"
                        >
                          <Receipt className="w-3.5 h-3.5" />
                          Receipt
                        </button>
                        {s.amountPaidMinor > 0 && permissions.canManageSales && (
                          <button
                            type="button"
                            onClick={() => setPaymentTarget({ kind: 'sale', record: s, mode: 'refund' })}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full border border-red-200/80 bg-red-50/75 text-red-700 text-xs font-semibold"
                          >
                            Refund
                          </button>
                        )}
                        {balanceMinor > 0 && permissions.canManageSales && (
                          <button
                            type="button"
                            onClick={() => setPaymentTarget({ kind: 'sale', record: s, mode: 'payment' })}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-gradient-to-b from-[#14B8A6] to-[#0D9488] text-white text-xs font-bold shadow-sm border border-white/25"
                          >
                            <Banknote className="w-3.5 h-3.5" />
                            Record Payment
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        )}

        {subTab === 'products' && (
          products.length === 0 ? (
            <div className="rounded-[26px] dp-glass-prominent p-10 text-center space-y-2.5">
              <div className="w-12 h-12 rounded-full bg-white/75 border border-white/90 mx-auto flex items-center justify-center shadow-sm">
                <Package className="w-6 h-6 text-[#0A1C3F]/70" />
              </div>
              <p className="text-sm font-bold text-[#0A1C3F]">No products added yet</p>
              <p className="text-xs text-slate-600">
                Add your catalog items with selling prices and units. Inventory tracking is optional.
              </p>
              {permissions.canManageProducts && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingProduct(null);
                    setProductModalOpen(true);
                  }}
                  className="mt-2 inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full dp-glass-orange-cta text-xs font-bold"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Product
                </button>
              )}
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className="rounded-[26px] dp-glass-prominent p-8 text-center space-y-2">
              <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">No matching products found</p>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Try searching by product name, SKU, barcode, or category.
              </p>
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="mt-1 inline-flex items-center gap-1.5 px-4 py-2 rounded-full dp-glass-control text-xs font-semibold"
              >
                Clear search
              </button>
            </div>
          ) : (
            <div className="rounded-[26px] dp-glass-accordion divide-y divide-slate-200/50 overflow-hidden">
              {filteredProducts.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    if (!permissions.canManageProducts) return;
                    setEditingProduct(p);
                    setProductModalOpen(true);
                  }}
                  className="w-full px-4 py-3.5 flex items-center justify-between gap-4 text-left hover:bg-white/40 transition-colors"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[#0A1C3F] truncate">{p.name}</p>
                    <p className="text-xs text-slate-600 mt-0.5">
                      {[
                        p.sku,
                        p.category,
                        p.trackInventory && p.stockQuantity !== null
                          ? `Stock: ${p.stockQuantity} ${p.unit}`
                          : p.unit,
                        !p.active ? 'Inactive' : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-sm font-bold text-[#0A1C3F] tabular-nums">
                      {formatMoney(p.sellingPriceMinor)}
                    </p>
                    <p className="text-[0.6875rem] text-slate-500">per {p.unit}</p>
                  </div>
                </button>
              ))}
            </div>
          )
        )}
        {subTab === 'inventory' && <InventoryLedgerPanel />}
        {subTab === 'expenses' && <ExpensesView />}
        {subTab === 'reports' && <FinancialReportsView />}
        </div>
        </div>
      </PageLayoutShell>

      {/* Product Modal */}
      <ProductModal
        open={productModalOpen}
        product={editingProduct}
        onClose={() => setProductModalOpen(false)}
        onSave={async (prod) => {
          await saveProduct({ ...prod, businessId: workspaceId });
          setProductModalOpen(false);
        }}
      />

      {/* Sale Modal */}
      <RecordSaleModal
        open={saleModalOpen}
        customers={customers}
        products={products}
        onClose={() => setSaleModalOpen(false)}
        onSave={async (sale, deltaMinor) => {
          await saveSale({ ...sale, businessId: workspaceId, createdBy: user?.uid || 'local' }, deltaMinor);
          setSaleModalOpen(false);
        }}
      />

      {/* Create / Edit / Repeat Order Modal */}
      <CreateOrderModal
        open={orderModalOpen}
        customers={customers}
        products={products}
        defaultCustomer={initialCustomerForOrder || null}
        editingOrder={editingOrder}
        repeatFromOrder={repeatSourceOrder}
        onClose={() => {
          setOrderModalOpen(false);
          setEditingOrder(null);
          setRepeatSourceOrder(null);
          onClearInitialCustomer?.();
        }}
        onSave={async (order, balanceDeltaMinor, delivery) => {
          await saveOrder(
            { ...order, businessId: workspaceId, createdBy: user?.uid || 'local' },
            balanceDeltaMinor
          );
          if (delivery) {
            await saveDelivery({ ...delivery, businessId: workspaceId, createdBy: user?.uid || 'local' });
          }
          setOrderModalOpen(false);
          setEditingOrder(null);
          setRepeatSourceOrder(null);
          onClearInitialCustomer?.();
          setSubTab('orders');
        }}
      />

      {/* Manual Payment / Refund Recording Modal */}
      {paymentTarget && (
        <RecordPaymentModal
          open={Boolean(paymentTarget)}
          mode={paymentTarget.mode || 'payment'}
          title={
            paymentTarget.mode === 'refund'
              ? `Record Refund · ${paymentTarget.kind === 'order' ? paymentTarget.record.orderNumber : paymentTarget.record.saleNumber}`
              : paymentTarget.kind === 'order'
                ? `Record Payment · ${paymentTarget.record.orderNumber}`
                : `Record Payment · ${paymentTarget.record.saleNumber}`
          }
          customerName={paymentTarget.record.customerName || 'Walk-in customer'}
          totalMinor={paymentTarget.record.totalMinor}
          alreadyPaidMinor={
            paymentTarget.kind === 'order'
              ? getOrderAmountPaidMinor(paymentTarget.record)
              : paymentTarget.record.amountPaidMinor
          }
          history={paymentTarget.record.paymentHistory || []}
          recordedBy={user?.uid || 'local'}
          onClose={() => setPaymentTarget(null)}
          onSubmit={handleRecordPayment}
        />
      )}

      {/* CSV Import / Export Modal */}
      <CsvImportExportModal
        open={csvModalOpen}
        onClose={() => setCsvModalOpen(false)}
        defaultEntity={subTab === 'sales' ? 'historical_sales' : 'products'}
      />

      {/* Receipt Preview Modal for Sales rows */}
      <ReceiptModal
        open={Boolean(receiptSale)}
        sale={receiptSale}
        businessName={businessProfile?.businessName || activeBusiness?.name || 'DeliverPin Business'}
        businessPhone={businessProfile?.primaryPhone}
        businessAddress={businessProfile?.physicalAddress || activeBusiness?.physicalAddress}
        cashierName={user?.displayName || undefined}
        syncBadge={receiptSale ? getSaleSyncBadge(receiptSale.id) : 'saved_locally'}
        onClose={() => setReceiptSale(null)}
      />

      {/* Full-Screen POS Mode */}
      {posOpen && (
        <PosView
          onExit={() => setPosOpen(false)}
          onRegisterBackHandler={handleRegisterPosBackHandler}
        />
      )}
    </>
  );
};

// --- Product Editor with Unit Selector ---
const ProductModal: React.FC<{
  open: boolean;
  product: Product | null;
  onClose: () => void;
  onSave: (p: Product) => Promise<void>;
}> = ({ open, product, onClose, onSave }) => {
  const [name, setName] = useState(product?.name || '');
  const [sku, setSku] = useState(product?.sku || '');
  const [barcode, setBarcode] = useState(product?.barcode || '');
  const [supplier, setSupplier] = useState(product?.supplier || '');
  const [category, setCategory] = useState(product?.category || '');
  const [sellingPrice, setSellingPrice] = useState(product ? String(product.sellingPriceMinor / 100) : '');
  const [costPrice, setCostPrice] = useState(product?.costPriceMinor ? String(product.costPriceMinor / 100) : '');
  const [unit, setUnit] = useState(product?.unit || 'Piece');
  const [customUnit, setCustomUnit] = useState('');
  const [trackInventory, setTrackInventory] = useState(product?.trackInventory || false);
  const [stockQuantity, setStockQuantity] = useState(
    product?.stockQuantity !== null && product?.stockQuantity !== undefined ? String(product.stockQuantity) : ''
  );
  const [reorderThreshold, setReorderThreshold] = useState(
    product?.reorderThreshold !== null && product?.reorderThreshold !== undefined ? String(product.reorderThreshold) : ''
  );
  const [isFavorite, setIsFavorite] = useState(Boolean(product?.isFavorite));
  const [active, setActive] = useState(product ? product.active : true);
  const [description, setDescription] = useState(product?.description || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(product?.name || '');
    setSku(product?.sku || '');
    setBarcode(product?.barcode || '');
    setSupplier(product?.supplier || '');
    setCategory(product?.category || '');
    setSellingPrice(product ? String(product.sellingPriceMinor / 100) : '');
    setCostPrice(product?.costPriceMinor ? String(product.costPriceMinor / 100) : '');
    const existingUnit = product?.unit || 'Piece';
    if ((PRODUCT_UNITS as readonly string[]).includes(existingUnit)) {
      setUnit(existingUnit);
      setCustomUnit('');
    } else {
      setUnit('Other');
      setCustomUnit(existingUnit);
    }
    setTrackInventory(product?.trackInventory || false);
    setStockQuantity(
      product?.stockQuantity !== null && product?.stockQuantity !== undefined ? String(product.stockQuantity) : ''
    );
    setReorderThreshold(
      product?.reorderThreshold !== null && product?.reorderThreshold !== undefined ? String(product.reorderThreshold) : ''
    );
    setIsFavorite(Boolean(product?.isFavorite));
    setActive(product ? product.active : true);
    setDescription(product?.description || '');
    setSaving(false);
    setError(null);
  }, [open, product]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    if (!name.trim()) {
      setError('Product name is required.');
      return;
    }
    const rawPrice = Number(sellingPrice);
    if (!sellingPrice.trim() || !Number.isFinite(rawPrice) || rawPrice < 0) {
      setError('Enter a valid non-negative selling price.');
      return;
    }
    if (costPrice.trim()) {
      const rawCost = Number(costPrice);
      if (!Number.isFinite(rawCost) || rawCost < 0) {
        setError('Cost price cannot be negative.');
        return;
      }
    }
    if (trackInventory && stockQuantity.trim()) {
      const rawStock = Number(stockQuantity);
      if (!Number.isFinite(rawStock) || rawStock < 0) {
        setError('Stock quantity cannot be negative.');
        return;
      }
    }
    if (trackInventory && reorderThreshold.trim()) {
      const rawThresh = Number(reorderThreshold);
      if (!Number.isFinite(rawThresh) || rawThresh < 0) {
        setError('Reorder threshold cannot be negative.');
        return;
      }
    }
    const finalUnit = unit === 'Other' ? clampString(customUnit, LIMITS.UNIT_MAX) || 'Piece' : unit;
    const now = Date.now();
    setSaving(true);
    try {
      await onSave({
        id: product?.id || generateId('prd'),
        businessId: product?.businessId || 'local',
        name: clampString(name, LIMITS.NAME_MAX),
        sku: clampString(sku, LIMITS.SKU_MAX),
        barcode: clampString(barcode, 64) || undefined,
        supplier: clampString(supplier, LIMITS.NAME_MAX) || undefined,
        category: clampString(category, LIMITS.NAME_MAX),
        description: clampString(description, LIMITS.DESCRIPTION_MAX),
        sellingPriceMinor: toMinorUnits(sellingPrice),
        costPriceMinor: costPrice.trim() ? toMinorUnits(costPrice) : null,
        unit: finalUnit,
        trackInventory,
        stockQuantity: trackInventory ? Number(stockQuantity || 0) : null,
        reorderThreshold: trackInventory && reorderThreshold.trim() ? Number(reorderThreshold) : null,
        isFavorite,
        active,
        createdAt: product?.createdAt || now,
        updatedAt: now,
        version: product?.version || 0,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save product.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={product ? 'Edit Product' : 'Add Product'}
      footer={
        <button
          type="submit"
          form="product-form"
          disabled={saving}
          className="w-full min-h-[46px] rounded-full dp-glass-orange-cta text-sm font-bold disabled:opacity-50"
        >
          {saving ? 'Saving...' : 'Save Product'}
        </button>
      }
    >
      <form id="product-form" onSubmit={submit} className="space-y-3.5">
        {error && (
          <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
            {error}
          </div>
        )}
        <div>
          <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Product name *</label>
          <input type="text" required value={name} onChange={(e) => setName(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Selling price (KES) *</label>
            <input type="number" step="0.01" min="0" required value={sellingPrice} onChange={(e) => setSellingPrice(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm font-mono tabular-nums" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Cost price (KES)</label>
            <input type="number" step="0.01" min="0" value={costPrice} onChange={(e) => setCostPrice(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm font-mono tabular-nums" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Unit</label>
            <GlassSelect
              size="sm"
              value={unit}
              onChange={setUnit}
              ariaLabel="Product unit"
              options={[
                ...PRODUCT_UNITS.map((u) => ({ value: u, label: u })),
                { value: 'Other', label: 'Custom unit...' },
              ]}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">SKU / code</label>
            <input type="text" value={sku} onChange={(e) => setSku(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
        </div>
        {unit === 'Other' && (
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Custom unit name</label>
            <input type="text" value={customUnit} onChange={(e) => setCustomUnit(e.target.value)} placeholder="e.g. Crate, Tray, Bundle" className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Barcode</label>
            <input type="text" value={barcode} onChange={(e) => setBarcode(e.target.value)} placeholder="EAN / UPC" className="w-full h-10 px-4 rounded-full dp-glass-input text-sm font-mono" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Supplier</label>
            <input type="text" value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="Optional" className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
          </div>
        </div>
        <div>
          <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Category</label>
          <input type="text" value={category} onChange={(e) => setCategory(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
        </div>
        <label className="flex items-center gap-2 text-xs font-medium text-[#0A1C3F]">
          <input type="checkbox" checked={trackInventory} onChange={(e) => setTrackInventory(e.target.checked)} className="rounded" />
          Track stock quantity (optional)
        </label>
        {trackInventory && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Stock quantity</label>
              <input type="number" min="0" value={stockQuantity} onChange={(e) => setStockQuantity(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm font-mono tabular-nums" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Reorder threshold</label>
              <input type="number" min="0" value={reorderThreshold} onChange={(e) => setReorderThreshold(e.target.value)} placeholder="Alert level" className="w-full h-10 px-4 rounded-full dp-glass-input text-sm font-mono tabular-nums" />
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 text-xs font-medium text-[#0A1C3F]">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} className="rounded" />
            Active in catalog
          </label>
          <label className="flex items-center gap-2 text-xs font-medium text-[#0A1C3F]">
            <input type="checkbox" checked={isFavorite} onChange={(e) => setIsFavorite(e.target.checked)} className="rounded" />
            POS favorite
          </label>
        </div>
        <div>
          <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Description</label>
          <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} className="w-full p-3.5 rounded-2xl dp-glass-input text-sm" />
        </div>
      </form>
    </ModalSheet>
  );
};

// --- Line Item Builder supporting existing products (editable price) + custom items ---
const LineItemsEditor: React.FC<{
  products: Product[];
  items: SaleLineItem[];
  onChange: (items: SaleLineItem[]) => void;
}> = ({ products, items, onChange }) => {
  const [selectedProdId, setSelectedProdId] = useState('');
  const [customName, setCustomName] = useState('');
  const [unitPriceInput, setUnitPriceInput] = useState('');
  const [customUnit, setCustomUnit] = useState('Piece');
  const [qty, setQty] = useState('1');
  const [lineError, setLineError] = useState<string | null>(null);

  const handleSelectProduct = (prodId: string) => {
    setSelectedProdId(prodId);
    setLineError(null);
    const prod = products.find((p) => p.id === prodId);
    if (prod) {
      setUnitPriceInput(String(prod.sellingPriceMinor / 100));
    } else {
      setUnitPriceInput('');
    }
  };

  const addItem = () => {
    setLineError(null);
    const q = Number(qty);
    if (!qty.trim() || !Number.isFinite(q) || q <= 0) {
      setLineError('Quantity must be greater than 0.');
      return;
    }
    const rawPrice = Number(unitPriceInput);
    if (!unitPriceInput.trim() || !Number.isFinite(rawPrice) || rawPrice < 0) {
      setLineError('Enter a valid non-negative unit price.');
      return;
    }
    const unitMinor = toMinorUnits(unitPriceInput);

    if (selectedProdId) {
      const prod = products.find((p) => p.id === selectedProdId);
      if (!prod) return;
      const line: SaleLineItem = {
        id: generateId('li'),
        productId: prod.id,
        sku: prod.sku || undefined,
        name: prod.name,
        unit: prod.unit,
        quantity: q,
        unitPriceMinor: unitMinor,
        unitCostMinorSnapshot:
          typeof prod.costPriceMinor === 'number' && Number.isFinite(prod.costPriceMinor)
            ? prod.costPriceMinor
            : null,
        lineTotalMinor: multiplyMinor(unitMinor, q),
      };
      onChange([...items, line]);
      setSelectedProdId('');
      setUnitPriceInput('');
      setQty('1');
    } else if (customName.trim()) {
      const line: SaleLineItem = {
        id: generateId('li'),
        productId: null,
        name: clampString(customName, LIMITS.NAME_MAX),
        unit: clampString(customUnit, LIMITS.UNIT_MAX) || 'Piece',
        quantity: q,
        unitPriceMinor: unitMinor,
        lineTotalMinor: multiplyMinor(unitMinor, q),
      };
      onChange([...items, line]);
      setCustomName('');
      setUnitPriceInput('');
      setCustomUnit('Piece');
      setQty('1');
    } else {
      setLineError('Select a product or enter a custom item name.');
    }
  };

  const updateItemQty = (id: string, nextQtyStr: string) => {
    const q = Number(nextQtyStr);
    if (!Number.isFinite(q) || q <= 0) return;
    onChange(
      items.map((item) =>
        item.id === id ? { ...item, quantity: q, lineTotalMinor: multiplyMinor(item.unitPriceMinor, q) } : item
      )
    );
  };

  const totalQty = items.reduce((s, i) => s + i.quantity, 0);
  const subtotalMinor = items.reduce((s, i) => s + i.lineTotalMinor, 0);

  return (
    <div className="space-y-3 border border-slate-200 rounded-xl p-3 bg-slate-50">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-[#0A1C3F]">Order Items</span>
        {items.length > 0 && (
          <span className="text-[0.6875rem] font-semibold text-slate-600 tabular-nums">
            {totalQty} total qty · {formatMoney(subtotalMinor)}
          </span>
        )}
      </div>

      {lineError && (
        <div className="p-2 rounded-lg bg-red-50 border border-red-200 text-[0.6875rem] text-red-700 font-medium">
          {lineError}
        </div>
      )}

      {products.filter((p) => p.active).length > 0 && (
        <GlassSelect
          size="sm"
          value={selectedProdId}
          onChange={handleSelectProduct}
          placeholder="Select catalog product (or add custom item below)"
          ariaLabel="Catalog product"
          options={[
            { value: '', label: 'Select catalog product (or add custom item below)' },
            ...products
              .filter((p) => p.active)
              .map((p) => ({
                value: p.id,
                label: p.name,
                sublabel: `${formatMoney(p.sellingPriceMinor)}/${p.unit}`,
              })),
          ]}
        />
      )}

      {!selectedProdId && (
        <div className="grid grid-cols-3 gap-2">
          <input
            type="text"
            value={customName}
            onChange={(e) => setCustomName(e.target.value)}
            placeholder="Custom item name"
            className="col-span-2 h-10 px-4 rounded-full dp-glass-input text-xs"
          />
          <GlassSelect
            size="sm"
            value={customUnit}
            onChange={setCustomUnit}
            ariaLabel="Custom item unit"
            options={PRODUCT_UNITS.map((u) => ({ value: u, label: u }))}
          />
        </div>
      )}

      <div className="grid grid-cols-3 gap-2">
        <input
          type="number"
          min="0"
          step="0.01"
          value={unitPriceInput}
          onChange={(e) => setUnitPriceInput(e.target.value)}
          placeholder="Unit price (KES)"
          aria-label="Unit price (KES)"
          className="h-10 px-4 rounded-full dp-glass-input text-xs font-mono tabular-nums"
        />
        <input
          type="number"
          min="0.01"
          step="any"
          value={qty}
          onChange={(e) => setQty(e.target.value)}
          placeholder="Qty"
          aria-label="Quantity"
          className="h-10 px-4 rounded-full dp-glass-input text-xs font-mono tabular-nums"
        />
        <button
          type="button"
          onClick={addItem}
          className="h-10 rounded-full dp-glass-navy-cta text-xs font-semibold"
        >
          Add Item
        </button>
      </div>

      {items.length > 0 && (
        <div className="divide-y divide-slate-200 bg-white rounded-lg border border-slate-200">
          {items.map((item) => (
            <div key={item.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-[#0A1C3F] truncate">{item.name}</p>
                <p className="text-[0.6875rem] text-slate-500 tabular-nums">
                  {formatMoney(item.unitPriceMinor)} / {item.unit}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <input
                  type="number"
                  min="0.01"
                  step="any"
                  value={item.quantity}
                  onChange={(e) => updateItemQty(item.id, e.target.value)}
                  className="w-16 h-8 px-2 rounded border border-slate-300 text-xs font-mono tabular-nums text-center"
                  aria-label={`Quantity for ${item.name}`}
                />
                <span className="font-bold text-[#0A1C3F] tabular-nums min-w-[74px] text-right">
                  {formatMoney(item.lineTotalMinor)}
                </span>
                <button
                  type="button"
                  onClick={() => onChange(items.filter((i) => i.id !== item.id))}
                  className="text-slate-400 hover:text-red-600 p-1"
                  aria-label="Remove item"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

// --- Record Sale Modal ---
const RecordSaleModal: React.FC<{
  open: boolean;
  customers: Customer[];
  products: Product[];
  onClose: () => void;
  onSave: (sale: Sale, customerBalanceDeltaMinor: number) => Promise<void>;
}> = ({ open, customers, products, onClose, onSave }) => {
  const [customerId, setCustomerId] = useState('');
  const [items, setItems] = useState<SaleLineItem[]>([]);
  const [discountInput, setDiscountInput] = useState('0');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('mpesa');
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus>('paid');
  const [amountPaidInput, setAmountPaidInput] = useState('');
  const [mpesaRef, setMpesaRef] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const subtotalMinor = useMemo(() => items.reduce((sum, i) => sum + i.lineTotalMinor, 0), [items]);
  const rawDiscountNum = discountInput.trim() ? Number(discountInput) : 0;
  const discountInvalid =
    !Number.isFinite(rawDiscountNum) || rawDiscountNum < 0 || toMinorUnits(discountInput || '0') > subtotalMinor;
  const discountMinor = discountInvalid ? 0 : toMinorUnits(discountInput || '0');
  const totalMinor = Math.max(0, subtotalMinor - discountMinor);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    if (items.length === 0) {
      setError('Add at least one item before saving the sale.');
      return;
    }
    if (!Number.isFinite(rawDiscountNum) || rawDiscountNum < 0) {
      setError('Discount cannot be negative.');
      return;
    }
    if (toMinorUnits(discountInput || '0') > subtotalMinor) {
      setError('Discount cannot exceed the subtotal.');
      return;
    }
    let amountPaidMinor = totalMinor;
    if (paymentStatus === 'unpaid') {
      amountPaidMinor = 0;
    } else if (paymentStatus === 'partial') {
      const rawPaid = Number(amountPaidInput);
      if (!amountPaidInput.trim() || !Number.isFinite(rawPaid) || rawPaid < 0) {
        setError('Enter a valid non-negative amount paid.');
        return;
      }
      const parsedPaid = toMinorUnits(amountPaidInput);
      if (parsedPaid > totalMinor) {
        setError('Amount paid cannot exceed the total due.');
        return;
      }
      amountPaidMinor = parsedPaid;
    }

    const customer = customers.find((c) => c.id === customerId);
    const deltaMinor = Math.max(0, totalMinor - amountPaidMinor);
    const now = Date.now();
    const initialHistory: PaymentRecord[] =
      amountPaidMinor > 0
        ? [
            {
              id: generateId('pay'),
              method: paymentMethod,
              amountMinor: amountPaidMinor,
              reference: clampString(mpesaRef, 40) || undefined,
              notes: 'Initial payment recorded with sale',
              recordedBy: 'local',
              recordedAt: now,
              verificationType: 'manual',
            },
          ]
        : [];

    setSaving(true);
    try {
      await onSave(
        {
          id: generateId('sal'),
          businessId: 'local',
          saleNumber: generateSequenceNumber('SAL'),
          customerId: customer?.id || null,
          customerName: customer?.name || 'Walk-in customer',
          items,
          subtotalMinor,
          discountMinor,
          totalMinor,
          amountPaidMinor,
          paymentStatus,
          paymentMethod,
          mpesaReference: clampString(mpesaRef, 40) || undefined,
          paymentHistory: initialHistory,
          source: 'standard',
          missingCostFlag: items.some(
            (i) => i.unitCostMinorSnapshot === null || i.unitCostMinorSnapshot === undefined
          ),
          notes: clampString(notes, LIMITS.NOTES_MAX),
          createdBy: 'local',
          createdAt: now,
          updatedAt: now,
          version: 0,
        },
        deltaMinor
      );
      setItems([]);
      setDiscountInput('0');
      setAmountPaidInput('');
      setMpesaRef('');
      setNotes('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save sale.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Record Sale"
      subtitle="Exact integer KES minor-unit totals"
      size="lg"
      footer={
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[0.6875rem] text-slate-500">Total due</p>
            <p className="text-base font-bold text-[#0A1C3F] tabular-nums">{formatMoney(totalMinor)}</p>
          </div>
          <button
            type="submit"
            form="sale-form"
            disabled={saving || items.length === 0}
            className="min-h-[46px] px-6 rounded-full dp-glass-orange-cta text-sm font-bold disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Sale'}
          </button>
        </div>
      }
    >
      <form id="sale-form" onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
            {error}
          </div>
        )}
        <div>
          <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Customer</label>
          <GlassSelect
            size="sm"
            value={customerId}
            onChange={setCustomerId}
            ariaLabel="Customer"
            options={[
              { value: '', label: 'Walk-in customer' },
              ...customers.map((c) => ({ value: c.id, label: c.name })),
            ]}
          />
        </div>

        <LineItemsEditor products={products} items={items} onChange={setItems} />

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Discount (KES)</label>
            <input type="number" min="0" step="0.01" value={discountInput} onChange={(e) => setDiscountInput(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm font-mono tabular-nums" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Payment method</label>
            <GlassSelect
              size="sm"
              value={paymentMethod}
              onChange={(val) => setPaymentMethod(val as PaymentMethod)}
              ariaLabel="Payment method"
              options={[
                { value: 'mpesa', label: 'M-Pesa' },
                { value: 'cash', label: 'Cash' },
                { value: 'bank_transfer', label: 'Bank transfer' },
                { value: 'credit', label: 'Credit note' },
                { value: 'other', label: 'Other' },
              ]}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Payment status</label>
            <GlassSelect
              size="sm"
              value={paymentStatus}
              onChange={(val) => setPaymentStatus(val as PaymentStatus)}
              ariaLabel="Payment status"
              options={[
                { value: 'paid', label: 'Paid' },
                { value: 'partial', label: 'Partial' },
                { value: 'unpaid', label: 'Unpaid / Credit' },
              ]}
            />
          </div>
        </div>

        {paymentStatus === 'partial' && (
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Amount paid now (KES)</label>
            <input type="number" min="0" step="0.01" value={amountPaidInput} onChange={(e) => setAmountPaidInput(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm font-mono tabular-nums" />
          </div>
        )}
        {paymentMethod === 'mpesa' && (
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">M-Pesa reference (optional)</label>
            <input type="text" value={mpesaRef} onChange={(e) => setMpesaRef(e.target.value)} placeholder="e.g. SLK4..." className="w-full h-10 px-4 rounded-full dp-glass-input text-sm font-mono uppercase" />
          </div>
        )}
        <div>
          <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Notes (optional)</label>
          <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full h-10 px-4 rounded-full dp-glass-input text-sm" />
        </div>
        <p className="text-[0.6875rem] text-slate-600 bg-sky-50 border border-sky-200 rounded-lg p-2.5">
          Standard sales do not automatically adjust product stock. Use POS for automatic stock deduction.
        </p>
      </form>
    </ModalSheet>
  );
};

// --- Create / Edit / Repeat Order Modal (+ Optional Linked Delivery with Locked GPS Snapshot) ---
const CreateOrderModal: React.FC<{
  open: boolean;
  customers: Customer[];
  products: Product[];
  defaultCustomer: Customer | null;
  editingOrder: Order | null;
  repeatFromOrder: Order | null;
  onClose: () => void;
  onSave: (order: Order, customerBalanceDeltaMinor: number, delivery: Delivery | null) => Promise<void>;
}> = ({ open, customers, products, defaultCustomer, editingOrder, repeatFromOrder, onClose, onSave }) => {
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

  useEffect(() => {
    if (!open) return;
    setError(null);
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
      setError('Select a customer for this order.');
      return;
    }
    if (items.length === 0) {
      setError('Add at least one item before saving the order.');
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
          setError('Initial payment cannot exceed total order amount.');
          return;
        }
        amountPaidMinor = parsed;
      }
      if (amountPaidMinor > 0) {
        paymentHistory = [
          {
            id: generateId('pay'),
            method: initialMethod,
            amountMinor: amountPaidMinor,
            reference: clampString(initialRef, 40) || undefined,
            notes: 'Initial payment recorded with order',
            recordedBy: 'local',
            recordedAt: now,
            verificationType: 'manual',
          },
        ];
      }
    }

    const nextPaymentStatus: PaymentStatus =
      totalMinor > 0 && amountPaidMinor >= totalMinor
        ? 'paid'
        : amountPaidMinor > 0
          ? 'partial'
          : 'unpaid';

    const orderId = editingOrder?.id || generateId('ord');
    const createDelivery = deliveryRequired && (!editingOrder || !editingOrder.deliveryId);
    const deliveryId = editingOrder?.deliveryId || (createDelivery ? generateId('del') : null);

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
      setError(err instanceof Error ? err.message : 'Unable to save order.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={editingOrder ? `Edit ${editingOrder.orderNumber}` : repeatFromOrder ? 'Repeat Order' : 'Create Order'}
      subtitle={
        editingOrder
          ? 'Updates order totals and customer balance in place'
          : 'Locks the delivery destination snapshot when scheduled'
      }
      size="lg"
      footer={
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-[0.6875rem] text-slate-500">Order total</p>
            <p className="text-base font-bold text-[#0A1C3F] tabular-nums">{formatMoney(totalMinor)}</p>
          </div>
          <button
            type="submit"
            form="order-form"
            disabled={saving || !customerId || items.length === 0}
            className="min-h-[46px] px-6 rounded-full dp-glass-orange-cta text-sm font-bold disabled:opacity-50"
          >
            {saving ? 'Saving...' : editingOrder ? 'Save Changes' : 'Create Order'}
          </button>
        </div>
      }
    >
      <form id="order-form" onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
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
            ariaLabel="Order customer"
            options={customers.map((c) => ({
              value: c.id,
              label: `${c.name} ${c.hasPin ? '(Pinned)' : '(No GPS pin)'}`,
            }))}
          />
        </div>

        <LineItemsEditor products={products} items={items} onChange={setItems} />

        {/* Live Review Summary */}
        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5 text-xs">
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
              className="w-28 h-8 px-2 rounded border border-slate-300 bg-white text-xs font-mono tabular-nums text-right"
            />
          </div>
          <div className="flex items-center justify-between text-[#0A1C3F] font-bold pt-1 border-t border-slate-200">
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
            className="rounded"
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
          <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Order notes</label>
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

// --- Manual Payment / Refund Recording Modal ---
const RecordPaymentModal: React.FC<{
  open: boolean;
  mode?: 'payment' | 'refund';
  title: string;
  customerName: string;
  totalMinor: number;
  alreadyPaidMinor: number;
  history: PaymentRecord[];
  recordedBy: string;
  onClose: () => void;
  onSubmit: (payment: PaymentRecord) => Promise<void>;
}> = ({ open, mode = 'payment', title, customerName, totalMinor, alreadyPaidMinor, history, recordedBy, onClose, onSubmit }) => {
  const isRefund = mode === 'refund';
  const remainingMinor = Math.max(0, totalMinor - alreadyPaidMinor);
  const maxAllowedMinor = isRefund ? Math.max(0, alreadyPaidMinor) : remainingMinor;
  const [method, setMethod] = useState<PaymentMethod>('mpesa');
  const [amountInput, setAmountInput] = useState(maxAllowedMinor > 0 ? String(maxAllowedMinor / 100) : '');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paymentId] = useState(() => generateId(isRefund ? 'ref' : 'pay'));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    const rawAmount = Number(amountInput);
    if (!amountInput.trim() || !Number.isFinite(rawAmount) || rawAmount <= 0) {
      setError(`Enter a ${isRefund ? 'refund' : 'payment'} amount greater than 0.`);
      return;
    }
    const amountMinor = toMinorUnits(amountInput);
    if (amountMinor > maxAllowedMinor) {
      setError(
        isRefund
          ? `Refund cannot exceed the amount already paid (${formatMoney(maxAllowedMinor)}).`
          : `Amount cannot exceed the remaining balance (${formatMoney(maxAllowedMinor)}).`
      );
      return;
    }

    setSaving(true);
    try {
      await onSubmit({
        id: paymentId,
        type: isRefund ? 'refund' : 'payment',
        method,
        amountMinor,
        reference: clampString(reference, 60) || undefined,
        notes: clampString(notes, LIMITS.NOTES_MAX) || undefined,
        recordedBy,
        recordedAt: Date.now(),
        verificationType: 'manual',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to record ${isRefund ? 'refund' : 'payment'}.`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={title}
      subtitle={`Customer: ${customerName}`}
      size="md"
      footer={
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] px-5 rounded-full dp-glass-control text-xs font-semibold text-slate-700"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="record-payment-form"
            disabled={saving || maxAllowedMinor <= 0}
            className={`min-h-[42px] px-5 rounded-full text-white text-xs font-bold shadow-sm border border-white/25 disabled:opacity-50 ${
              isRefund
                ? 'bg-gradient-to-b from-red-500 to-red-600'
                : 'bg-gradient-to-b from-[#14B8A6] to-[#0D9488]'
            }`}
          >
            {saving ? 'Saving...' : isRefund ? 'Save Refund Record' : 'Save Payment Record'}
          </button>
        </div>
      }
    >
      <form id="record-payment-form" onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-3 gap-2 p-3 rounded-xl bg-slate-50 border border-slate-200 text-center">
          <div>
            <p className="text-[0.625rem] text-slate-500">Total</p>
            <p className="text-xs font-bold text-[#0A1C3F] tabular-nums">{formatMoney(totalMinor)}</p>
          </div>
          <div>
            <p className="text-[0.625rem] text-slate-500">Paid</p>
            <p className="text-xs font-bold text-[#0D9488] tabular-nums">{formatMoney(alreadyPaidMinor)}</p>
          </div>
          <div>
            <p className="text-[0.625rem] text-slate-500">{isRefund ? 'Refundable' : 'Balance'}</p>
            <p className="text-xs font-bold text-amber-700 tabular-nums">{formatMoney(maxAllowedMinor)}</p>
          </div>
        </div>

        {error && (
          <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
            {error}
          </div>
        )}

        <div>
          <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">
            {isRefund ? 'Refund method' : 'Payment method'}
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {(['mpesa', 'cash', 'bank_transfer', 'other'] as PaymentMethod[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMethod(m)}
                className={`py-2 px-3 rounded-full text-xs font-semibold transition-all ${
                  method === m ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
                }`}
              >
                {PAYMENT_METHOD_LABEL[m]}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-xs font-semibold text-[#0A1C3F]">Amount (KES) *</label>
            {maxAllowedMinor > 0 && (
              <button
                type="button"
                onClick={() => setAmountInput(String(maxAllowedMinor / 100))}
                className="text-[0.6875rem] font-semibold text-[#FF6B00] hover:underline"
              >
                {isRefund ? 'Full refund' : 'Full balance'}
              </button>
            )}
          </div>
          <input
            type="number"
            min="0.01"
            step="0.01"
            required
            value={amountInput}
            onChange={(e) => setAmountInput(e.target.value)}
            className="w-full h-11 px-4 rounded-full dp-glass-input text-sm font-mono tabular-nums"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">
            {method === 'mpesa' ? 'M-Pesa confirmation code' : 'Reference / Receipt #'} (optional)
          </label>
          <input
            type="text"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder={method === 'mpesa' ? 'e.g. SLK4...' : 'Receipt or transfer ref'}
            className="w-full h-10 px-4 rounded-full dp-glass-input text-sm font-mono uppercase"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">
            {isRefund ? 'Refund reason / notes' : 'Notes (optional)'}
          </label>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={isRefund ? 'Why this amount was refunded' : 'Who paid or additional details'}
            className="w-full h-10 px-4 rounded-full dp-glass-input text-sm"
          />
        </div>

        <p className="text-[0.6875rem] text-slate-600 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
          Manual record only — does not verify an external M-Pesa or bank payment.
        </p>

        {history.length > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-slate-100">
            <p className="text-xs font-bold text-[#0A1C3F]">Payment History ({history.length})</p>
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
              {history.map((p) => (
                <div key={p.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs bg-white">
                  <div className="min-w-0">
                    <p className="font-semibold text-[#0A1C3F]">
                      {p.type === 'refund' ? 'Refund · ' : ''}
                      {PAYMENT_METHOD_LABEL[p.method]}
                      {p.reference ? ` · ${p.reference}` : ''}
                    </p>
                    <p className="text-[0.6875rem] text-slate-500">
                      {new Date(p.recordedAt).toLocaleString()} · Manual record
                    </p>
                  </div>
                  <span
                    className={`font-bold tabular-nums shrink-0 ${
                      p.type === 'refund' ? 'text-red-700' : 'text-[#0D9488]'
                    }`}
                  >
                    {p.type === 'refund' ? `−${formatMoney(p.amountMinor)}` : formatMoney(p.amountMinor)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </form>
    </ModalSheet>
  );
};
