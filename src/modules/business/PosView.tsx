import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  Cloud,
  CloudOff,
  Copy,
  Lock,
  Minus,
  Plus,
  Printer,
  Receipt,
  Search,
  Share2,
  ShoppingCart,
  Star,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { ConnectionStatusBadge } from '../../components/ConnectionStatusBadge';
import { GlassSelect } from '../../components/GlassSelect';
import { ModalSheet } from '../../components/ModalSheet';
import { PosLockScreen } from '../../components/PosLockScreen';
import { useApp } from '../../core/AppContext';
import {
  getPosSecurityStatus,
  markPosSessionLocked,
  shouldAutoLockAfterElapsed,
  type PosSecurityStatus,
} from '../../core/posSecurity/posAccessService';
import { buildInventoryMovement } from '../../core/inventory';
import { formatMoney, multiplyMinor, parseMoneyToMinor, toMinorUnits } from '../../core/money';
import type {
  Customer,
  InventoryMovement,
  LocalSyncBadge,
  PaymentMethod,
  PaymentRecord,
  PaymentStatus,
  Product,
  Sale,
  SaleLineItem,
} from '../../core/types';
import { clampString, generateId, generateSequenceNumber, LIMITS } from '../../core/validation';

const PAYMENT_LABEL: Record<PaymentMethod, string> = {
  cash: 'Cash',
  mpesa: 'M-Pesa',
  bank_transfer: 'Bank transfer',
  credit: 'Credit (Pay later)',
  other: 'Other',
};

export function getSyncBadgeLabel(badge: LocalSyncBadge): { label: string; className: string } {
  switch (badge) {
    case 'synced':
      return {
        label: 'Uploaded',
        className: 'dp-badge-success',
      };
    case 'pending_sync':
      return {
        label: 'Waiting to upload',
        className: 'dp-badge-warning',
      };
    case 'sync_failed':
      return {
        label: 'Upload failed',
        className: 'dp-badge-error',
      };
    case 'saved_locally':
    default:
      return {
        label: 'Saved on this device',
        className: 'dp-badge-neutral',
      };
  }
}

export interface ReceiptModalProps {
  open: boolean;
  sale: Sale | null;
  businessName: string;
  businessPhone?: string;
  businessAddress?: string;
  cashierName?: string;
  syncBadge: LocalSyncBadge;
  onClose: () => void;
  onNewSale?: () => void;
}

export const ReceiptModal: React.FC<ReceiptModalProps> = ({
  open,
  sale,
  businessName,
  businessPhone,
  businessAddress,
  cashierName,
  syncBadge,
  onClose,
  onNewSale,
}) => {
  const [copied, setCopied] = useState(false);
  if (!open || !sale) return null;

  const balanceMinor = Math.max(0, sale.totalMinor - sale.amountPaidMinor);
  const badge = getSyncBadgeLabel(syncBadge);
  const paymentLines =
    sale.splitPayments && sale.splitPayments.length > 0
      ? sale.splitPayments
      : sale.paymentHistory && sale.paymentHistory.length > 0
        ? sale.paymentHistory
        : [];

  const buildPlainReceipt = () => {
    const lines: string[] = [
      businessName,
      businessAddress || '',
      businessPhone ? `Tel: ${businessPhone}` : '',
      '--------------------------------',
      `Receipt: ${sale.receiptNumber || sale.saleNumber}`,
      `Sale: ${sale.saleNumber}`,
      `Date: ${new Date(sale.createdAt).toLocaleString()}`,
      `Customer: ${sale.customerName || 'Walk-in customer'}`,
      cashierName ? `Cashier: ${cashierName}` : '',
      '--------------------------------',
      ...sale.items.map(
        (it) =>
          `${it.quantity} ${it.unit} x ${it.name} @ ${formatMoney(it.unitPriceMinor)} = ${formatMoney(it.lineTotalMinor)}${
            it.discountMinor && it.discountMinor > 0 ? ` (disc -${formatMoney(it.discountMinor)})` : ''
          }`
      ),
      '--------------------------------',
      `Subtotal: ${formatMoney(sale.subtotalMinor)}`,
      sale.discountMinor > 0 ? `Discount: -${formatMoney(sale.discountMinor)}` : '',
      `TOTAL: ${formatMoney(sale.totalMinor)}`,
      `Paid: ${formatMoney(sale.amountPaidMinor)} (${sale.paymentStatus.toUpperCase()})`,
      sale.amountReceivedMinor && sale.amountReceivedMinor > sale.amountPaidMinor
        ? `Received: ${formatMoney(sale.amountReceivedMinor)}`
        : '',
      sale.changeDueMinor && sale.changeDueMinor > 0
        ? `Change due: ${formatMoney(sale.changeDueMinor)}`
        : '',
      balanceMinor > 0 ? `BALANCE DUE: ${formatMoney(balanceMinor)}` : '',
      ...paymentLines.map(
        (p) => `  - ${PAYMENT_LABEL[p.method]}: ${formatMoney(p.amountMinor)}${p.reference ? ` (${p.reference})` : ''}`
      ),
      '--------------------------------',
      'Manual payment record — not external bank/M-Pesa verification.',
    ];
    return lines.filter(Boolean).join('\n');
  };

  const handleCopyOrShare = async () => {
    const text = buildPlainReceipt();
    try {
      if (typeof navigator !== 'undefined' && navigator.share) {
        await navigator.share({ title: `Receipt ${sale.receiptNumber || sale.saleNumber}`, text });
        return;
      }
    } catch {
      // User cancelled share or unsupported — fall back to clipboard
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={`Receipt ${sale.receiptNumber || sale.saleNumber}`}
      subtitle={`Sale ${sale.saleNumber} · ${new Date(sale.createdAt).toLocaleString()}`}
      size="md"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F]"
            >
              <Printer className="w-3.5 h-3.5" />
              Print
            </button>
            <button
              type="button"
              onClick={handleCopyOrShare}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F]"
            >
              {copied ? <CheckCircle2 className="w-3.5 h-3.5 text-[#0D9488]" /> : <Share2 className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Share'}
            </button>
          </div>
          {onNewSale ? (
            <button
              type="button"
              onClick={onNewSale}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full dp-glass-orange-cta text-xs font-bold"
            >
              <Plus className="w-3.5 h-3.5" />
              New Sale
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full dp-glass-navy-cta text-xs font-bold"
            >
              Done
            </button>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[0.6875rem] font-bold ${badge.className}`}>
            {syncBadge === 'synced' ? <Cloud className="w-3 h-3" /> : <CloudOff className="w-3 h-3" />}
            {badge.label}
          </span>
          <span
            className={`px-3 py-1 rounded-full text-[0.6875rem] font-bold uppercase tracking-wide ${
              sale.paymentStatus === 'paid'
                ? 'bg-teal-50/90 text-[#0F766E] border border-teal-200/80'
                : sale.paymentStatus === 'partial'
                  ? 'bg-amber-50/90 text-amber-800 border border-amber-200/80'
                  : 'bg-red-50/90 text-red-700 border border-red-200/80'
            }`}
          >
            {sale.paymentStatus === 'unpaid' ? 'Unpaid / Credit' : sale.paymentStatus}
          </span>
        </div>

        <div className="rounded-2xl bg-white border border-slate-200 p-4 space-y-3 text-xs text-slate-700 font-mono">
          <div className="text-center border-b border-dashed border-slate-300 pb-2.5 space-y-0.5">
            <p className="text-sm font-bold text-[#0A1C3F] font-sans">{businessName}</p>
            {businessAddress && <p className="text-[0.6875rem] text-slate-500">{businessAddress}</p>}
            {businessPhone && <p className="text-[0.6875rem] text-slate-500">Tel: {businessPhone}</p>}
          </div>

          <div className="grid grid-cols-2 gap-1 text-[0.6875rem]">
            <span>Customer:</span>
            <span className="text-right font-semibold text-[#0A1C3F]">{sale.customerName || 'Walk-in customer'}</span>
            <span>Receipt #:</span>
            <span className="text-right">{sale.receiptNumber || sale.saleNumber}</span>
            {cashierName && (
              <>
                <span>Cashier:</span>
                <span className="text-right">{cashierName}</span>
              </>
            )}
          </div>

          <div className="border-t border-b border-dashed border-slate-300 py-2.5 space-y-1.5">
            {sale.items.map((item) => (
              <div key={item.id} className="space-y-0.5">
                <div className="flex items-start justify-between gap-2">
                  <span className="font-sans font-semibold text-[#0A1C3F]">
                    {item.quantity}× {item.name}
                  </span>
                  <span className="tabular-nums font-bold text-[#0A1C3F] shrink-0">
                    {formatMoney(item.lineTotalMinor)}
                  </span>
                </div>
                <p className="text-[0.625rem] text-slate-500">
                  {formatMoney(item.unitPriceMinor)} / {item.unit}
                  {item.discountMinor && item.discountMinor > 0 ? ` · Disc -${formatMoney(item.discountMinor)}` : ''}
                </p>
              </div>
            ))}
          </div>

          <div className="space-y-1">
            <div className="flex justify-between">
              <span>Subtotal</span>
              <span className="tabular-nums">{formatMoney(sale.subtotalMinor)}</span>
            </div>
            {sale.discountMinor > 0 && (
              <div className="flex justify-between text-slate-600">
                <span>Discount</span>
                <span className="tabular-nums">-{formatMoney(sale.discountMinor)}</span>
              </div>
            )}
            <div className="flex justify-between text-sm font-bold text-[#0A1C3F] pt-1 border-t border-slate-200">
              <span>Total</span>
              <span className="tabular-nums">{formatMoney(sale.totalMinor)}</span>
            </div>
            <div className="flex justify-between text-[#0D9488] font-semibold">
              <span>Paid</span>
              <span className="tabular-nums">{formatMoney(sale.amountPaidMinor)}</span>
            </div>
            {sale.amountReceivedMinor !== undefined && sale.amountReceivedMinor > sale.amountPaidMinor && (
              <div className="flex justify-between">
                <span>Amount received</span>
                <span className="tabular-nums">{formatMoney(sale.amountReceivedMinor)}</span>
              </div>
            )}
            {sale.changeDueMinor !== undefined && sale.changeDueMinor > 0 && (
              <div className="flex justify-between font-bold text-[#0A1C3F]">
                <span>Change due</span>
                <span className="tabular-nums">{formatMoney(sale.changeDueMinor)}</span>
              </div>
            )}
            {balanceMinor > 0 && (
              <div className="flex justify-between font-bold text-amber-700 pt-1">
                <span>Balance due</span>
                <span className="tabular-nums">{formatMoney(balanceMinor)}</span>
              </div>
            )}
          </div>

          {paymentLines.length > 0 && (
            <div className="border-t border-dashed border-slate-300 pt-2 space-y-1 text-[0.6875rem]">
              <p className="font-sans font-semibold text-slate-600">Payment breakdown (manual)</p>
              {paymentLines.map((p) => (
                <div key={p.id} className="flex justify-between">
                  <span>
                    {PAYMENT_LABEL[p.method]}
                    {p.reference ? ` · ${p.reference}` : ''}
                  </span>
                  <span className="tabular-nums">{formatMoney(p.amountMinor)}</span>
                </div>
              ))}
            </div>
          )}

          {balanceMinor > 0 && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-2 font-sans text-[0.6875rem] text-amber-800 flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>Outstanding balance of {formatMoney(balanceMinor)} remains unpaid.</span>
            </div>
          )}
        </div>
      </div>
    </ModalSheet>
  );
};

interface CartLine {
  productId: string | null;
  sku?: string;
  name: string;
  unit: string;
  quantity: number;
  unitPriceMinor: number;
  unitCostMinorSnapshot: number | null;
  discountInput: string;
  trackInventory: boolean;
  availableStock: number | null;
}

interface SplitPaymentDraft {
  id: string;
  method: PaymentMethod;
  amountInput: string;
  reference: string;
}

interface PosViewProps {
  onExit: () => void;
  onRegisterBackHandler?: (handler: (() => boolean) | null) => void;
}

export const PosView: React.FC<PosViewProps> = ({ onExit, onRegisterBackHandler }) => {
  const {
    workspaceId,
    activeBusiness,
    businessProfile,
    user,
    isOnline,
    isOwner,
    permissions,
    products,
    customers,
    inventoryMovements,
    settings,
    saveCustomer,
    recordPosSale,
    setPosLockActive,
    hasLinkedGoogleAccount,
    triggerPosSecurityEscalation,
    posReverifyRequiredBusinessId,
    clearPosReverifyRequired,
  } = useApp();

  const canUsePos = isOwner || permissions.canUsePos;
  const posPrefs = settings?.posPreferencesByBusiness?.[workspaceId || activeBusiness?.id || 'local'];
  const quickCashAmounts =
    posPrefs?.quickCashAmounts && posPrefs.quickCashAmounts.length > 0
      ? posPrefs.quickCashAmounts
      : [500, 1000, 2000, 5000];

  const [mobilePane, setMobilePane] = useState<'catalog' | 'cart'>(posPrefs?.defaultMobilePane || 'catalog');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerMessage, setScannerMessage] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Cart & Customer
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customerSearch, setCustomerSearch] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickCustName, setQuickCustName] = useState('');
  const [quickCustPhone, setQuickCustPhone] = useState('');
  const [quickCustError, setQuickCustError] = useState<string | null>(null);

  // Checkout / Payment
  const [cartDiscountInput, setCartDiscountInput] = useState('0');
  const [splitMode, setSplitMode] = useState(Boolean(posPrefs?.defaultSplitMode));
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(posPrefs?.defaultPaymentMethod || 'cash');
  const [amountReceivedInput, setAmountReceivedInput] = useState('');
  const [paymentRef, setPaymentRef] = useState('');
  const [notes, setNotes] = useState(posPrefs?.defaultReceiptNote || '');
  const [allowNegativeOverride, setAllowNegativeOverride] = useState(Boolean(posPrefs?.defaultAllowNegativeStock));
  const [splitLines, setSplitLines] = useState<SplitPaymentDraft[]>([
    { id: generateId('sp'), method: 'cash', amountInput: '', reference: '' },
    { id: generateId('sp'), method: 'mpesa', amountInput: '', reference: '' },
  ]);

  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [lastReceipt, setLastReceipt] = useState<{ sale: Sale; syncBadge: LocalSyncBadge } | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [exitCartConfirmOpen, setExitCartConfirmOpen] = useState(false);

  const posBizKey = workspaceId || activeBusiness?.id || 'local';
  const [securityStatus, setSecurityStatus] = useState<PosSecurityStatus>(() =>
    getPosSecurityStatus(posBizKey)
  );
  const [lockPurpose, setLockPurpose] = useState<'enter' | 'exit' | 'locked' | null>(() => {
    const initial = getPosSecurityStatus(posBizKey);
    if (
      (posReverifyRequiredBusinessId === posBizKey && initial.configured) ||
      initial.state === 'RECOVERY_REQUIRED' ||
      initial.state === 'TEMPORARILY_LOCKED' ||
      (initial.configured && initial.policy.requireOnEnter && initial.state === 'LOCKED')
    ) {
      return 'enter';
    }
    return null;
  });
  const backgroundedAtRef = useRef<number | null>(null);

  // Sync global lock flag so WorkspaceSwitcher and Android Back cannot bypass the lock screen
  useEffect(() => {
    setPosLockActive(lockPurpose !== null);
    return () => setPosLockActive(false);
  }, [lockPurpose, setPosLockActive]);

  // Re-evaluate security status when switching business workspace or after Google recovery
  useEffect(() => {
    const next = getPosSecurityStatus(posBizKey);
    setSecurityStatus(next);
    if (
      (posReverifyRequiredBusinessId === posBizKey && next.configured) ||
      next.state === 'RECOVERY_REQUIRED' ||
      next.state === 'TEMPORARILY_LOCKED' ||
      (next.configured && next.policy.requireOnEnter && next.state === 'LOCKED')
    ) {
      setLockPurpose('enter');
    } else {
      setLockPurpose(null);
    }
  }, [posBizKey, posReverifyRequiredBusinessId]);

  // Auto-lock across backgrounding, screen lock, and Android pause/resume lifecycle
  useEffect(() => {
    const handleBackgroundStart = (ts: number) => {
      if (backgroundedAtRef.current === null) {
        backgroundedAtRef.current = ts;
      }
      const latest = getPosSecurityStatus(posBizKey);
      if (latest.configured && latest.policy.lockOnBackground && latest.policy.autoLockSeconds === 0) {
        markPosSessionLocked(posBizKey);
        setSecurityStatus(getPosSecurityStatus(posBizKey));
        setLockPurpose('locked');
      }
    };

    const handleBackgroundEnd = (ts: number) => {
      const started = backgroundedAtRef.current;
      backgroundedAtRef.current = null;
      const latest = getPosSecurityStatus(posBizKey);
      setSecurityStatus(latest);
      if (!latest.configured) return;
      if (latest.state === 'RECOVERY_REQUIRED' || latest.state === 'TEMPORARILY_LOCKED') {
        setLockPurpose('locked');
        return;
      }
      if (started !== null && shouldAutoLockAfterElapsed(latest.policy, Math.max(0, ts - started))) {
        markPosSessionLocked(posBizKey);
        setSecurityStatus(getPosSecurityStatus(posBizKey));
        setLockPurpose('locked');
      }
    };

    const onVisibility = () => {
      if (document.hidden) handleBackgroundStart(Date.now());
      else handleBackgroundEnd(Date.now());
    };
    const onLifecycle = (e: Event) => {
      const detail = (e as CustomEvent<{ state?: string; ts?: number }>).detail;
      const ts = typeof detail?.ts === 'number' ? detail.ts : Date.now();
      if (detail?.state === 'pause') handleBackgroundStart(ts);
      if (detail?.state === 'resume') handleBackgroundEnd(ts);
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('deliverpin:lifecycle', onLifecycle);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('deliverpin:lifecycle', onLifecycle);
    };
  }, [posBizKey]);

  const requestExitPos = () => {
    const latest = getPosSecurityStatus(posBizKey);
    setSecurityStatus(latest);
    if (
      latest.configured &&
      (latest.policy.requireOnExit ||
        latest.state === 'RECOVERY_REQUIRED' ||
        latest.state === 'TEMPORARILY_LOCKED')
    ) {
      setLockPurpose('exit');
      return;
    }
    if (cart.length > 0) {
      setExitCartConfirmOpen(true);
      return;
    }
    onExit();
  };

  // Register Android Back button handler once (reads latest POS state via ref to avoid render churn)
  const backHandlerImplRef = useRef<() => boolean>(() => true);
  backHandlerImplRef.current = () => {
    if (lockPurpose !== null) {
      if (lockPurpose === 'exit') {
        setLockPurpose(null);
        return true;
      }
      if (lockPurpose === 'enter') {
        onExit();
        return true;
      }
      return true; // locked: block Back from popping past lock screen
    }
    if (exitCartConfirmOpen) {
      setExitCartConfirmOpen(false);
      return true;
    }
    if (receiptOpen) {
      setReceiptOpen(false);
      return true;
    }
    if (scannerOpen) {
      setScannerOpen(false);
      return true;
    }
    if (quickAddOpen) {
      setQuickAddOpen(false);
      return true;
    }
    if (customerPickerOpen) {
      setCustomerPickerOpen(false);
      return true;
    }
    requestExitPos();
    return true;
  };

  useEffect(() => {
    if (!onRegisterBackHandler) return;
    const stableHandler = () => backHandlerImplRef.current();
    onRegisterBackHandler(stableHandler);
    return () => onRegisterBackHandler(null);
  }, [onRegisterBackHandler]);

  const activeProducts = useMemo(() => products.filter((p) => p.active && !p.deletedAt), [products]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const p of activeProducts) {
      if (p.category?.trim()) set.add(p.category.trim());
    }
    return ['all', ...[...set].sort()];
  }, [activeProducts]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return activeProducts.filter((p) => {
      if (favoritesOnly && !p.isFavorite) return false;
      if (categoryFilter !== 'all' && p.category?.trim() !== categoryFilter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.sku?.toLowerCase().includes(q) ||
        p.barcode?.toLowerCase().includes(q) ||
        p.category?.toLowerCase().includes(q)
      );
    });
  }, [activeProducts, search, categoryFilter, favoritesOnly]);

  const matchingCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    const list = customers.filter((c) => !c.deletedAt);
    if (!q) return list.slice(0, 8);
    return list
      .filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.phone.toLowerCase().includes(q) ||
          c.businessName.toLowerCase().includes(q)
      )
      .slice(0, 10);
  }, [customers, customerSearch]);

  const addProductToCart = (prod: Product) => {
    setCheckoutError(null);
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.productId === prod.id);
      if (idx >= 0) {
        const updated = [...prev];
        updated[idx] = { ...updated[idx], quantity: Math.round((updated[idx].quantity + 1) * 1000) / 1000 };
        return updated;
      }
      return [
        ...prev,
        {
          productId: prod.id,
          sku: prod.sku,
          name: prod.name,
          unit: prod.unit,
          quantity: 1,
          unitPriceMinor: prod.sellingPriceMinor,
          unitCostMinorSnapshot:
            typeof prod.costPriceMinor === 'number' && Number.isFinite(prod.costPriceMinor)
              ? prod.costPriceMinor
              : null,
          discountInput: '0',
          trackInventory: prod.trackInventory,
          availableStock: prod.stockQuantity,
        },
      ];
    });
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    const code = search.trim().toLowerCase();
    if (!code) return;
    const exactMatch = activeProducts.find(
      (p) => (p.barcode && p.barcode.toLowerCase() === code) || (p.sku && p.sku.toLowerCase() === code)
    );
    if (exactMatch) {
      e.preventDefault();
      addProductToCart(exactMatch);
      setSearch('');
    }
  };

  const stopCamera = () => {
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks()) t.stop();
      streamRef.current = null;
    }
  };

  useEffect(() => {
    if (!scannerOpen) {
      stopCamera();
      return;
    }
    let cancelled = false;
    let rafId = 0;

    const startScan = async () => {
      setScannerMessage(null);
      const hasDetector = typeof window !== 'undefined' && 'BarcodeDetector' in window;
      if (!navigator.mediaDevices?.getUserMedia || !hasDetector) {
        setScannerMessage(
          'Live camera barcode scanning is not supported by this browser. Type or scan with a USB/Bluetooth barcode reader into the search box and press Enter.'
        );
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        const BarcodeDetectorCtor = (window as unknown as {
          BarcodeDetector: new () => { detect: (el: HTMLVideoElement) => Promise<{ rawValue?: string }[]> };
        }).BarcodeDetector;
        const detector = new BarcodeDetectorCtor();

        const loop = async () => {
          if (cancelled) return;
          try {
            if (videoRef.current && videoRef.current.readyState >= 2) {
              const found = await detector.detect(videoRef.current);
              const val = found[0]?.rawValue?.trim();
              if (val) {
                const match = activeProducts.find(
                  (p) =>
                    p.barcode?.toLowerCase() === val.toLowerCase() ||
                    p.sku?.toLowerCase() === val.toLowerCase()
                );
                if (match) {
                  addProductToCart(match);
                  setScannerOpen(false);
                  return;
                } else {
                  setScannerMessage(`Scanned "${val}", no matching product barcode or SKU found.`);
                }
              }
            }
          } catch {
            // Keep scanning quietly
          }
          rafId = window.requestAnimationFrame(loop);
        };
        rafId = window.requestAnimationFrame(loop);
      } catch {
        setScannerMessage('Camera access denied or unavailable. Enter the barcode manually in the search field.');
      }
    };

    void startScan();
    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      stopCamera();
    };
  }, [scannerOpen, activeProducts]);

  const totals = useMemo(() => {
    let rawGrossMinor = 0;
    let lineDiscountMinor = 0;
    const computedLines: SaleLineItem[] = cart.map((line) => {
      const gross = multiplyMinor(line.unitPriceMinor, line.quantity);
      const parsedDisc = line.discountInput.trim() ? parseMoneyToMinor(line.discountInput) : 0;
      const clampedDisc = parsedDisc !== null && parsedDisc > 0 ? Math.min(gross, parsedDisc) : 0;
      rawGrossMinor += gross;
      lineDiscountMinor += clampedDisc;
      return {
        id: generateId('li'),
        productId: line.productId,
        sku: line.sku || undefined,
        name: line.name,
        unit: line.unit,
        quantity: line.quantity,
        unitPriceMinor: line.unitPriceMinor,
        unitCostMinorSnapshot: line.unitCostMinorSnapshot,
        discountMinor: clampedDisc,
        lineTotalMinor: Math.max(0, gross - clampedDisc),
      };
    });

    const afterLineMinor = Math.max(0, rawGrossMinor - lineDiscountMinor);
    const parsedCartDisc = cartDiscountInput.trim() ? parseMoneyToMinor(cartDiscountInput) : 0;
    const cartDiscountMinor =
      parsedCartDisc !== null && parsedCartDisc > 0 ? Math.min(afterLineMinor, parsedCartDisc) : 0;
    const totalMinor = Math.max(0, afterLineMinor - cartDiscountMinor);

    return {
      computedLines,
      subtotalMinor: afterLineMinor,
      rawGrossMinor,
      lineDiscountMinor,
      cartDiscountMinor,
      totalMinor,
      itemCount: cart.reduce((s, c) => s + c.quantity, 0),
    };
  }, [cart, cartDiscountInput]);

  const splitSummary = useMemo(() => {
    let paidMinor = 0;
    let hasInvalid = false;
    for (const s of splitLines) {
      if (!s.amountInput.trim()) continue;
      const minor = parseMoneyToMinor(s.amountInput);
      if (minor === null || minor < 0) {
        hasInvalid = true;
        continue;
      }
      if (s.method !== 'credit') paidMinor += minor;
    }
    return {
      paidMinor,
      hasInvalid,
      remainingMinor: Math.max(0, totals.totalMinor - paidMinor),
      overpaidMinor: Math.max(0, paidMinor - totals.totalMinor),
    };
  }, [splitLines, totals.totalMinor]);

  const cashCalc = useMemo(() => {
    if (splitMode || paymentMethod !== 'cash') return { receivedMinor: totals.totalMinor, changeDueMinor: 0 };
    const parsed = amountReceivedInput.trim() ? parseMoneyToMinor(amountReceivedInput) : null;
    if (parsed === null) return { receivedMinor: totals.totalMinor, changeDueMinor: 0 };
    return {
      receivedMinor: parsed,
      changeDueMinor: Math.max(0, parsed - totals.totalMinor),
    };
  }, [splitMode, paymentMethod, amountReceivedInput, totals.totalMinor]);

  const handleQuickCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setQuickCustError(null);
    if (!quickCustName.trim()) {
      setQuickCustError('Customer name is required.');
      return;
    }
    const now = Date.now();
    const newCust: Customer = {
      id: generateId('cust'),
      businessId: workspaceId,
      name: clampString(quickCustName, LIMITS.NAME_MAX),
      businessName: '',
      phone: clampString(quickCustPhone, LIMITS.PHONE_MAX),
      alternativePhone: '',
      email: '',
      category: 'Regular Customer',
      notes: '',
      tags: [],
      hasPin: false,
      latitude: null,
      longitude: null,
      accuracyMeters: null,
      locationSource: null,
      pinLabel: 'Shop',
      physicalAddress: '',
      neighbourhood: '',
      landmark: '',
      locationDescription: '',
      outstandingBalanceMinor: 0,
      createdAt: now,
      updatedAt: now,
      createdBy: user?.uid || 'local',
      updatedBy: user?.uid || 'local',
      version: 0,
    };
    await saveCustomer(newCust);
    setSelectedCustomer(newCust);
    setQuickCustName('');
    setQuickCustPhone('');
    setQuickAddOpen(false);
    setCustomerPickerOpen(false);
  };

  const resetCart = () => {
    setCart([]);
    setSelectedCustomer(null);
    setCartDiscountInput('0');
    setSplitMode(false);
    setPaymentMethod('cash');
    setAmountReceivedInput('');
    setPaymentRef('');
    setNotes('');
    setAllowNegativeOverride(false);
    setSplitLines([
      { id: generateId('sp'), method: 'cash', amountInput: '', reference: '' },
      { id: generateId('sp'), method: 'mpesa', amountInput: '', reference: '' },
    ]);
    setCheckoutError(null);
    setMobilePane('catalog');
  };

  const handleCompleteSale = async () => {
    if (submitting) return;
    setCheckoutError(null);
    if (!canUsePos) {
      setCheckoutError('You do not have POS permission in this workspace.');
      return;
    }
    if (cart.length === 0) {
      setCheckoutError('Add at least one item to the cart.');
      return;
    }

    const now = Date.now();
    const actorUid = user?.uid || 'local';
    const actorName = user?.displayName || 'Cashier';
    const saleId = generateId('sal');
    const receiptNumber = generateSequenceNumber('RCP');
    const saleNumber = generateSequenceNumber('SAL');

    // Build inventory movements atomically for tracked catalog products
    const movements: InventoryMovement[] = [];
    const updatedProducts: Product[] = [];
    for (const line of cart) {
      if (!line.productId || !line.trackInventory) continue;
      const prod = products.find((p) => p.id === line.productId);
      if (!prod) continue;
      const mvRes = buildInventoryMovement({
        businessId: workspaceId,
        product: prod,
        type: 'sale',
        quantity: line.quantity,
        unitCostMinor: line.unitCostMinorSnapshot,
        reason: `POS sale ${receiptNumber}`,
        referenceType: 'sale',
        referenceId: saleId,
        actorUid,
        actorName,
        allowNegativeStock: allowNegativeOverride,
        existingMovements: [...inventoryMovements, ...movements],
        timestamp: now,
      });
      if (!mvRes.ok || !mvRes.movement || !mvRes.updatedProduct) {
        setCheckoutError(mvRes.error || `Stock validation failed for ${prod.name}.`);
        return;
      }
      movements.push(mvRes.movement);
      updatedProducts.push(mvRes.updatedProduct);
    }

    let amountPaidMinor = 0;
    let amountReceivedMinor: number | undefined;
    let changeDueMinor: number | undefined;
    let paymentHistory: PaymentRecord[] = [];
    let splitPayments: PaymentRecord[] | undefined;
    let primaryMethod: PaymentMethod = paymentMethod;

    if (splitMode) {
      if (splitSummary.hasInvalid) {
        setCheckoutError('Enter valid amounts for each split payment line.');
        return;
      }
      if (splitSummary.overpaidMinor > 0) {
        setCheckoutError(
          `Split payments exceed the total by ${formatMoney(splitSummary.overpaidMinor)}. Adjust the split amounts.`
        );
        return;
      }
      const records: PaymentRecord[] = [];
      for (const draft of splitLines) {
        if (!draft.amountInput.trim()) continue;
        const minor = parseMoneyToMinor(draft.amountInput);
        if (minor === null || minor <= 0) continue;
        if (draft.method === 'credit') continue;
        records.push({
          id: generateId('pay'),
          method: draft.method,
          amountMinor: minor,
          reference: clampString(draft.reference, 50) || undefined,
          notes: `POS split payment (${receiptNumber})`,
          recordedBy: actorUid,
          recordedAt: now,
          verificationType: 'manual',
        });
      }
      if (records.length === 0 && totals.totalMinor > 0) {
        primaryMethod = 'credit';
      } else {
        primaryMethod = records[0]?.method || 'cash';
        amountPaidMinor = records.reduce((s, r) => s + r.amountMinor, 0);
        paymentHistory = records;
        splitPayments = records;
      }
    } else if (paymentMethod === 'credit') {
      amountPaidMinor = 0;
      paymentHistory = [];
    } else if (paymentMethod === 'cash') {
      const received = amountReceivedInput.trim() ? toMinorUnits(amountReceivedInput) : totals.totalMinor;
      if (received < 0) {
        setCheckoutError('Amount received cannot be negative.');
        return;
      }
      amountReceivedMinor = received;
      amountPaidMinor = Math.min(totals.totalMinor, received);
      changeDueMinor = Math.max(0, received - totals.totalMinor);
      if (amountPaidMinor > 0) {
        paymentHistory = [
          {
            id: generateId('pay'),
            method: 'cash',
            amountMinor: amountPaidMinor,
            notes: `POS cash checkout (${receiptNumber})`,
            recordedBy: actorUid,
            recordedAt: now,
            verificationType: 'manual',
          },
        ];
      }
    } else {
      amountPaidMinor = totals.totalMinor;
      if (amountPaidMinor > 0) {
        paymentHistory = [
          {
            id: generateId('pay'),
            method: paymentMethod,
            amountMinor: amountPaidMinor,
            reference: clampString(paymentRef, 50) || undefined,
            notes: `POS checkout (${receiptNumber})`,
            recordedBy: actorUid,
            recordedAt: now,
            verificationType: 'manual',
          },
        ];
      }
    }

    const paymentStatus: PaymentStatus =
      totals.totalMinor > 0 && amountPaidMinor >= totals.totalMinor
        ? 'paid'
        : amountPaidMinor > 0
          ? 'partial'
          : 'unpaid';

    const balanceDeltaMinor = Math.max(0, totals.totalMinor - amountPaidMinor);
    const missingCostFlag = totals.computedLines.some(
      (i) => i.unitCostMinorSnapshot === null || i.unitCostMinorSnapshot === undefined
    );

    const sale: Sale = {
      id: saleId,
      businessId: workspaceId,
      saleNumber,
      receiptNumber,
      customerId: selectedCustomer?.id || null,
      customerName: selectedCustomer?.name || 'Walk-in customer',
      items: totals.computedLines,
      subtotalMinor: totals.subtotalMinor,
      discountMinor: totals.cartDiscountMinor,
      totalMinor: totals.totalMinor,
      amountPaidMinor,
      amountReceivedMinor,
      changeDueMinor,
      paymentStatus,
      paymentMethod: primaryMethod,
      mpesaReference: paymentMethod === 'mpesa' ? clampString(paymentRef, 50) || undefined : undefined,
      paymentHistory,
      splitPayments,
      source: 'pos',
      missingCostFlag,
      notes: clampString(notes, LIMITS.NOTES_MAX),
      createdBy: actorUid,
      createdAt: now,
      updatedAt: now,
      version: 0,
    };

    setSubmitting(true);
    try {
      await recordPosSale(sale, balanceDeltaMinor, movements, updatedProducts);
      const badge: LocalSyncBadge = workspaceId === 'local' ? 'saved_locally' : 'pending_sync';
      setLastReceipt({ sale, syncBadge: badge });
      setReceiptOpen(true);
      resetCart();
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : 'Unable to save POS sale locally.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!canUsePos) {
    return (
      <div className="h-full flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-[28px] dp-glass-prominent p-6 text-center space-y-3">
          <AlertTriangle className="w-8 h-8 text-amber-600 mx-auto" />
          <h2 className="text-base font-bold text-[#0A1C3F]">POS access required</h2>
          <p className="text-xs text-slate-600">
            Ask your business owner to enable &ldquo;Use Point of Sale (POS)&rdquo; on your staff permissions.
          </p>
          <button
            type="button"
            onClick={onExit}
            className="px-5 py-2.5 rounded-full dp-glass-navy-cta text-xs font-bold"
          >
            Back to Sales &amp; Orders
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col dp-atmosphere text-[#0A1C3F] overflow-hidden">
      {/* POS Top Bar */}
      <header className="shrink-0 dp-glass-navigation border-b border-white/60 px-3 sm:px-5 py-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={requestExitPos}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F] shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Exit POS
          </button>
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-bold text-[#0A1C3F] truncate leading-tight">
              Point of Sale
            </h1>
            <p className="text-[0.6875rem] text-slate-600 truncate">
              {activeBusiness?.name || 'Local Workspace'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {securityStatus.configured && (
            <button
              type="button"
              onClick={() => {
                markPosSessionLocked(posBizKey);
                setSecurityStatus(getPosSecurityStatus(posBizKey));
                setLockPurpose('locked');
              }}
              aria-label="Lock POS"
              title="Lock POS"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F]"
            >
              <Lock className="w-3.5 h-3.5 text-[#FF6B00]" />
              <span className="hidden sm:inline">Lock</span>
            </button>
          )}
          <ConnectionStatusBadge />
          {lastReceipt && (
            <button
              type="button"
              onClick={() => setReceiptOpen(true)}
              className="hidden sm:inline-flex items-center gap-1 px-3 py-1.5 rounded-full dp-glass-control text-xs font-semibold"
              title="Last receipt"
            >
              <Receipt className="w-3.5 h-3.5" />
              Last
            </button>
          )}
        </div>
      </header>

      {lockPurpose !== null && (
        <PosLockScreen
          businessId={posBizKey}
          businessName={activeBusiness?.name || 'Local Workspace'}
          purpose={lockPurpose}
          isOwner={isOwner}
          isStandaloneLocalWorkspace={!user && !activeBusiness}
          hasLinkedGoogleAccount={hasLinkedGoogleAccount}
          status={securityStatus}
          onStatusChange={setSecurityStatus}
          onEscalate={({ failedAttempts, reason }) => {
            void triggerPosSecurityEscalation({
              businessId: posBizKey,
              failedAttempts,
              reason,
            }).then((escalated) => {
              if (escalated) {
                setLockPurpose(null);
                onExit();
              }
            });
          }}
          onUnlocked={() => {
            const donePurpose = lockPurpose;
            clearPosReverifyRequired(posBizKey);
            setLockPurpose(null);
            if (donePurpose === 'exit') {
              if (cart.length > 0) setExitCartConfirmOpen(true);
              else onExit();
            }
          }}
          onCancel={
            lockPurpose === 'enter'
              ? onExit
              : lockPurpose === 'exit'
                ? () => setLockPurpose(null)
                : undefined
          }
        />
      )}

      <ModalSheet
        open={exitCartConfirmOpen}
        onClose={() => setExitCartConfirmOpen(false)}
        title="Leave POS with items in cart?"
        subtitle={`${totals.itemCount} item(s) totaling ${formatMoney(totals.totalMinor)} have not been checked out.`}
        size="sm"
      >
        <div className="flex items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => setExitCartConfirmOpen(false)}
            className="flex-1 min-h-[44px] rounded-full dp-glass-control text-xs font-semibold"
          >
            Stay in POS
          </button>
          <button
            type="button"
            onClick={() => {
              setExitCartConfirmOpen(false);
              onExit();
            }}
            className="flex-1 min-h-[44px] rounded-full dp-glass-orange-cta text-xs font-bold"
          >
            Leave POS
          </button>
        </div>
      </ModalSheet>

      {/* Mobile Pane Toggle */}
      <div className="lg:hidden shrink-0 px-3 pt-2 pb-1">
        <div className="grid grid-cols-2 gap-1.5 p-1 dp-glass-regular rounded-full">
          <button
            type="button"
            aria-pressed={mobilePane === 'catalog'}
            onClick={() => setMobilePane('catalog')}
            className={`py-2 rounded-full text-xs font-bold transition-colors ${
              mobilePane === 'catalog' ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
            }`}
          >
            Products ({filteredProducts.length})
          </button>
          <button
            type="button"
            aria-pressed={mobilePane === 'cart'}
            onClick={() => setMobilePane('cart')}
            className={`py-2 rounded-full text-xs font-bold transition-colors inline-flex items-center justify-center gap-1.5 tabular-nums ${
              mobilePane === 'cart' ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
            }`}
          >
            <ShoppingCart className="w-3.5 h-3.5" />
            Cart ({totals.itemCount}) · {formatMoney(totals.totalMinor)}
          </button>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-3 p-3 sm:p-4 overflow-hidden">
        {/* Catalog Pane */}
        <section
          className={`lg:col-span-7 flex flex-col min-h-0 gap-3 ${
            mobilePane === 'cart' ? 'hidden lg:flex' : 'flex'
          }`}
        >
          <div className="shrink-0 flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder="Search name, SKU, or scan barcode + Enter"
                className="w-full h-11 pl-10 pr-4 rounded-full dp-glass-input text-sm"
              />
            </div>
            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              className="h-11 px-4 rounded-full dp-glass-control inline-flex items-center gap-1.5 text-xs font-semibold text-[#0A1C3F] shrink-0"
              aria-label="Scan barcode"
            >
              <Camera className="w-4 h-4" />
              <span className="hidden sm:inline">Scan</span>
            </button>
          </div>

          <div className="shrink-0 flex items-center gap-1.5 overflow-x-auto dp-no-scrollbar pb-0.5">
            <button
              type="button"
              aria-pressed={favoritesOnly}
              onClick={() => setFavoritesOnly((v) => !v)}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap transition-colors ${
                favoritesOnly ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
              }`}
            >
              <Star className="w-3 h-3" />
              Favorites
            </button>
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                aria-pressed={categoryFilter === cat}
                onClick={() => setCategoryFilter(cat)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors ${
                  categoryFilter === cat ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
                }`}
              >
                {cat === 'all' ? 'All items' : cat}
              </button>
            ))}
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain pr-0.5">
            {filteredProducts.length === 0 ? (
              <div className="rounded-[24px] dp-glass-prominent p-8 text-center text-xs text-slate-600">
                No active products match your search or category filter.
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pb-4">
                {filteredProducts.map((p) => {
                  const inCart = cart.find((c) => c.productId === p.id);
                  const low =
                    p.trackInventory &&
                    p.stockQuantity !== null &&
                    p.reorderThreshold != null &&
                    p.stockQuantity <= p.reorderThreshold;
                  const out = p.trackInventory && (p.stockQuantity ?? 0) <= 0;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => addProductToCart(p)}
                      className="text-left rounded-[22px] dp-glass-prominent p-3.5 hover:bg-white/80 active:scale-[0.98] transition-all flex flex-col justify-between gap-2 relative"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-1">
                          <p className="text-xs sm:text-sm font-bold text-[#0A1C3F] leading-snug line-clamp-2">
                            {p.name}
                          </p>
                          {inCart && (
                            <span className="shrink-0 px-2 py-0.5 rounded-full bg-[#FF6B00] text-white text-[0.625rem] font-bold tabular-nums">
                              {inCart.quantity}
                            </span>
                          )}
                        </div>
                        {(p.sku || p.barcode) && (
                          <p className="text-[0.625rem] font-mono text-slate-500 mt-0.5 truncate">
                            {p.sku || p.barcode}
                          </p>
                        )}
                      </div>
                      <div className="flex items-end justify-between gap-1 pt-1">
                        <div>
                          <p className="text-xs sm:text-sm font-bold text-[#0A1C3F] tabular-nums">
                            {formatMoney(p.sellingPriceMinor)}
                          </p>
                          <p className="text-[0.625rem] text-slate-500">per {p.unit}</p>
                        </div>
                        {p.trackInventory && (
                          <span
                            className={`text-[0.625rem] font-bold px-2 py-0.5 rounded-full tabular-nums ${
                              out
                                ? 'bg-red-50 text-red-700 border border-red-200'
                                : low
                                  ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                  : 'bg-teal-50 text-[#0F766E] border border-teal-200'
                            }`}
                          >
                            {out ? 'Out' : `${p.stockQuantity ?? 0}`}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Cart & Checkout Pane */}
        <section
          className={`lg:col-span-5 flex flex-col min-h-0 rounded-[26px] dp-glass-prominent overflow-hidden ${
            mobilePane === 'catalog' ? 'hidden lg:flex' : 'flex'
          }`}
        >
          {/* Customer Header */}
          <div className="shrink-0 p-3.5 border-b border-slate-200/60 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setCustomerPickerOpen(true)}
              className="flex-1 min-w-0 text-left px-3 py-2 rounded-2xl dp-surface-row transition-colors"
            >
              <p className="text-[0.625rem] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide">Customer</p>
              <p className="text-xs sm:text-sm font-bold text-[#0A1C3F] dark:text-slate-100 truncate">
                {selectedCustomer ? selectedCustomer.name : 'Walk-in customer'}
                {selectedCustomer?.phone ? ` · ${selectedCustomer.phone}` : ''}
              </p>
            </button>
            {selectedCustomer && (
              <button
                type="button"
                onClick={() => setSelectedCustomer(null)}
                className="p-2 rounded-full dp-glass-control text-slate-600"
                aria-label="Clear customer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setQuickAddOpen(true)}
              className="p-2.5 rounded-full dp-glass-control text-[#0A1C3F]"
              aria-label="Quick add customer"
              title="Quick add customer"
            >
              <UserPlus className="w-4 h-4" />
            </button>
          </div>

          {/* Scrollable Cart + Payment Body */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3.5 space-y-3">
            {checkoutError && (
              <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-medium flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{checkoutError}</span>
              </div>
            )}

            {cart.length === 0 ? (
              <div className="py-10 text-center space-y-1.5 text-slate-500">
                <ShoppingCart className="w-8 h-8 mx-auto opacity-50" />
                <p className="text-xs font-semibold">Cart is empty</p>
                <p className="text-[0.6875rem]">Tap products to add them quickly, or scan a barcode.</p>
              </div>
            ) : (
              <div className="space-y-2">
                {cart.map((line, idx) => {
                  const gross = multiplyMinor(line.unitPriceMinor, line.quantity);
                  const lineDisc = Math.min(gross, Math.max(0, parseMoneyToMinor(line.discountInput) || 0));
                  const lineTotal = Math.max(0, gross - lineDisc);
                  return (
                    <div
                      key={`${line.productId || 'custom'}_${idx}`}
                      className="rounded-2xl dp-surface-row p-2.5 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-[#0A1C3F] dark:text-slate-100 break-words leading-snug">{line.name}</p>
                          <p className="text-[0.625rem] text-slate-500 dark:text-slate-300 tabular-nums">
                            {formatMoney(line.unitPriceMinor)} / {line.unit}
                            {line.trackInventory && line.availableStock !== null
                              ? ` · Stock: ${line.availableStock}`
                              : ''}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setCart((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-slate-500 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-300 p-1 shrink-0"
                          aria-label={`Remove ${line.name}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              setCart((prev) =>
                                prev.map((c, i) =>
                                  i === idx ? { ...c, quantity: Math.max(0.1, Math.round((c.quantity - 1) * 1000) / 1000) } : c
                                )
                              )
                            }
                            className="w-7 h-7 rounded-full dp-glass-control flex items-center justify-center"
                            aria-label="Decrease quantity"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <input
                            type="number"
                            min="0.01"
                            step="any"
                            value={line.quantity}
                            onChange={(e) => {
                              const n = Number(e.target.value);
                              if (!Number.isFinite(n) || n <= 0) return;
                              setCart((prev) => prev.map((c, i) => (i === idx ? { ...c, quantity: n } : c)));
                            }}
                            className="w-12 h-7 text-center text-xs font-mono font-bold rounded-lg dp-glass-input tabular-nums"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setCart((prev) =>
                                prev.map((c, i) =>
                                  i === idx ? { ...c, quantity: Math.round((c.quantity + 1) * 1000) / 1000 } : c
                                )
                              )
                            }
                            className="w-7 h-7 rounded-full dp-glass-control flex items-center justify-center"
                            aria-label="Increase quantity"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={line.discountInput}
                            onChange={(e) =>
                              setCart((prev) =>
                                prev.map((c, i) => (i === idx ? { ...c, discountInput: e.target.value } : c))
                              )
                            }
                            placeholder="Disc"
                            aria-label={`Discount for ${line.name}`}
                            className="w-16 h-7 px-2 text-right text-[0.6875rem] font-mono rounded-lg dp-glass-input tabular-nums"
                          />
                          <span className="text-xs font-bold text-[#0A1C3F] dark:text-slate-100 tabular-nums min-w-[70px] text-right">
                            {formatMoney(lineTotal)}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Totals & Payment */}
            {cart.length > 0 && (
              <div className="space-y-3 pt-2 border-t border-slate-200/70">
                <div className="space-y-1 text-xs">
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal</span>
                    <span className="tabular-nums">{formatMoney(totals.subtotalMinor)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-600">Cart discount (KES)</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={cartDiscountInput}
                      onChange={(e) => setCartDiscountInput(e.target.value)}
                      className="w-24 h-8 px-2.5 text-right rounded-full dp-glass-input text-xs font-mono tabular-nums"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#0A1C3F] dark:text-slate-100">Payment</span>
                  <button
                    type="button"
                    aria-pressed={splitMode}
                    onClick={() => setSplitMode((v) => !v)}
                    className={`px-3 py-1 rounded-full text-[0.6875rem] font-semibold transition-colors ${
                      splitMode ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
                    }`}
                  >
                    {splitMode ? 'Split payment ON' : 'Split payment'}
                  </button>
                </div>

                {!splitMode ? (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-3 gap-1.5">
                      {(['cash', 'mpesa', 'bank_transfer', 'credit', 'other'] as PaymentMethod[]).map((m) => (
                        <button
                          key={m}
                          type="button"
                          aria-pressed={paymentMethod === m}
                          onClick={() => setPaymentMethod(m)}
                          className={`py-2 px-2 rounded-full text-[0.6875rem] font-semibold truncate transition-colors ${
                            paymentMethod === m ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
                          }`}
                        >
                          {m === 'bank_transfer' ? 'Bank' : m === 'credit' ? 'Credit' : PAYMENT_LABEL[m]}
                        </button>
                      ))}
                    </div>

                    {paymentMethod === 'cash' && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <label className="text-xs font-semibold text-[#0A1C3F]">Received (KES)</label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={amountReceivedInput}
                            onChange={(e) => setAmountReceivedInput(e.target.value)}
                            placeholder={String(totals.totalMinor / 100)}
                            className="w-32 h-9 px-3 rounded-full dp-glass-input text-xs font-mono tabular-nums text-right"
                          />
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => setAmountReceivedInput(String(totals.totalMinor / 100))}
                            className="px-2.5 py-1 rounded-full dp-glass-pill-idle text-[0.625rem] font-bold"
                          >
                            Exact
                          </button>
                          {quickCashAmounts.map((val) => (
                            <button
                              key={val}
                              type="button"
                              onClick={() => setAmountReceivedInput(String(val))}
                              className="px-2.5 py-1 rounded-full dp-glass-pill-idle text-[0.625rem] font-bold tabular-nums"
                            >
                              {val}
                            </button>
                          ))}
                        </div>
                        {cashCalc.changeDueMinor > 0 && (
                          <div className="flex justify-between text-xs font-bold text-[#0D9488] bg-teal-50/80 border border-teal-200 rounded-xl px-3 py-1.5">
                            <span>Change due</span>
                            <span className="tabular-nums">{formatMoney(cashCalc.changeDueMinor)}</span>
                          </div>
                        )}
                      </div>
                    )}

                    {(paymentMethod === 'mpesa' || paymentMethod === 'bank_transfer') && (
                      <input
                        type="text"
                        value={paymentRef}
                        onChange={(e) => setPaymentRef(e.target.value)}
                        placeholder={paymentMethod === 'mpesa' ? 'M-Pesa code (optional)' : 'Bank ref (optional)'}
                        className="w-full h-9 px-3.5 rounded-full dp-glass-input text-xs font-mono uppercase"
                      />
                    )}

                    {paymentMethod === 'credit' && (
                      <p className="text-[0.6875rem] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-2">
                        Recorded as unpaid credit. Balance will be added to the selected customer account.
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {splitLines.map((line, i) => (
                      <div key={line.id} className="grid grid-cols-12 gap-1.5 items-center">
                        <div className="col-span-5">
                          <GlassSelect
                            size="sm"
                            value={line.method}
                            onChange={(val) =>
                              setSplitLines((prev) =>
                                prev.map((s, idx) => (idx === i ? { ...s, method: val as PaymentMethod } : s))
                              )
                            }
                            ariaLabel="Split payment method"
                            options={[
                              { value: 'cash', label: 'Cash' },
                              { value: 'mpesa', label: 'M-Pesa' },
                              { value: 'bank_transfer', label: 'Bank' },
                              { value: 'other', label: 'Other' },
                            ]}
                          />
                        </div>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={line.amountInput}
                          onChange={(e) =>
                            setSplitLines((prev) =>
                              prev.map((s, idx) => (idx === i ? { ...s, amountInput: e.target.value } : s))
                            )
                          }
                          placeholder="KES"
                          className="col-span-4 h-9 px-2.5 rounded-full dp-glass-input text-xs font-mono tabular-nums"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setSplitLines((prev) => (prev.length > 1 ? prev.filter((_, idx) => idx !== i) : prev))
                          }
                          className="col-span-3 h-9 rounded-full dp-glass-control text-[0.6875rem] font-semibold text-slate-600"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                    <div className="flex items-center justify-between text-[0.6875rem]">
                      <button
                        type="button"
                        onClick={() =>
                          setSplitLines((prev) => [
                            ...prev,
                            { id: generateId('sp'), method: 'bank_transfer', amountInput: '', reference: '' },
                          ])
                        }
                        className="text-[#FF6B00] font-semibold hover:underline"
                      >
                        + Add method
                      </button>
                      <span className="tabular-nums text-slate-600">
                        Paid: <strong>{formatMoney(splitSummary.paidMinor)}</strong> · Rem:{' '}
                        <strong className={splitSummary.remainingMinor > 0 ? 'text-amber-700' : 'text-[#0D9488]'}>
                          {formatMoney(splitSummary.remainingMinor)}
                        </strong>
                      </span>
                    </div>
                  </div>
                )}

                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Receipt note (optional)"
                  className="w-full h-9 px-3.5 rounded-full dp-glass-input text-xs"
                />

                <label className="flex items-center gap-2 text-[0.6875rem] text-slate-600">
                  <input
                    type="checkbox"
                    checked={allowNegativeOverride}
                    onChange={(e) => setAllowNegativeOverride(e.target.checked)}
                    className="rounded"
                  />
                  Allow checkout even if tracked stock drops below zero
                </label>
              </div>
            )}
          </div>

          {/* Checkout Footer */}
          <div className="shrink-0 p-3.5 dp-glass-modal-footer flex items-center justify-between gap-3">
            <div>
              <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300">Total due</p>
              <p className="text-lg font-bold text-[#0A1C3F] dark:text-slate-100 tabular-nums leading-tight">
                {formatMoney(totals.totalMinor)}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={resetCart}
                  className="px-3.5 min-h-[46px] rounded-full dp-glass-control text-xs font-semibold text-slate-700"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                disabled={submitting || cart.length === 0}
                onClick={handleCompleteSale}
                className="min-h-[46px] px-6 rounded-full dp-glass-orange-cta text-sm font-bold disabled:opacity-50"
              >
                {submitting ? 'Saving...' : 'Complete Sale'}
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* Customer Picker Modal */}
      <ModalSheet
        open={customerPickerOpen}
        onClose={() => setCustomerPickerOpen(false)}
        title="Select Customer"
        subtitle="Walk-in is selected by default"
        size="sm"
      >
        <div className="space-y-3">
          <input
            type="text"
            value={customerSearch}
            onChange={(e) => setCustomerSearch(e.target.value)}
            placeholder="Search name or phone..."
            className="w-full h-10 px-4 rounded-full dp-glass-input text-sm"
          />
          <button
            type="button"
            onClick={() => {
              setSelectedCustomer(null);
              setCustomerPickerOpen(false);
            }}
            className="w-full text-left px-3.5 py-2.5 rounded-2xl dp-glass-control text-xs font-bold text-[#0A1C3F]"
          >
            Walk-in customer (no account)
          </button>
          <div className="divide-y divide-slate-200/70 rounded-2xl bg-white/80 border border-slate-200/70 overflow-hidden max-h-64 overflow-y-auto">
            {matchingCustomers.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  setSelectedCustomer(c);
                  setCustomerPickerOpen(false);
                }}
                className="w-full text-left px-3.5 py-2.5 hover:bg-slate-50 transition-colors"
              >
                <p className="text-xs font-bold text-[#0A1C3F]">{c.name}</p>
                <p className="text-[0.6875rem] text-slate-500">
                  {[c.phone, c.neighbourhood].filter(Boolean).join(' · ') || 'No phone recorded'}
                </p>
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setQuickAddOpen(true)}
            className="w-full py-2.5 rounded-full dp-glass-orange-cta text-xs font-bold inline-flex items-center justify-center gap-1.5"
          >
            <UserPlus className="w-3.5 h-3.5" />
            Quick Create Customer
          </button>
        </div>
      </ModalSheet>

      {/* Quick Create Customer Modal */}
      <ModalSheet
        open={quickAddOpen}
        onClose={() => setQuickAddOpen(false)}
        title="Quick Add Customer"
        subtitle="Saves locally and works offline"
        size="sm"
        footer={
          <button
            type="submit"
            form="pos-quick-customer-form"
            className="w-full min-h-[44px] rounded-full dp-glass-orange-cta text-xs font-bold"
          >
            Save &amp; Select Customer
          </button>
        }
      >
        <form id="pos-quick-customer-form" onSubmit={handleQuickCreateCustomer} className="space-y-3">
          {quickCustError && (
            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
              {quickCustError}
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Customer name *</label>
            <input
              type="text"
              required
              value={quickCustName}
              onChange={(e) => setQuickCustName(e.target.value)}
              className="w-full h-10 px-4 rounded-full dp-glass-input text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Phone number</label>
            <input
              type="tel"
              value={quickCustPhone}
              onChange={(e) => setQuickCustPhone(e.target.value)}
              placeholder="07XX XXX XXX"
              className="w-full h-10 px-4 rounded-full dp-glass-input text-sm"
            />
          </div>
        </form>
      </ModalSheet>

      {/* Barcode Scanner Modal */}
      <ModalSheet
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        title="Barcode Scanner"
        subtitle="Point camera at a product barcode"
        size="sm"
      >
        <div className="space-y-3">
          <div className="rounded-2xl overflow-hidden bg-slate-900 aspect-video flex items-center justify-center">
            <video ref={videoRef} playsInline muted className="w-full h-full object-cover" />
          </div>
          {scannerMessage && (
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-2.5">
              {scannerMessage}
            </p>
          )}
          <p className="text-[0.6875rem] text-slate-500">
            USB/Bluetooth barcode readers also work directly in the search box without opening the camera.
          </p>
        </div>
      </ModalSheet>

      {/* Receipt Preview Modal */}
      <ReceiptModal
        open={receiptOpen && Boolean(lastReceipt)}
        sale={lastReceipt?.sale || null}
        businessName={businessProfile?.businessName || activeBusiness?.name || 'DeliverPin Business'}
        businessPhone={businessProfile?.primaryPhone}
        businessAddress={businessProfile?.physicalAddress || activeBusiness?.physicalAddress}
        cashierName={user?.displayName || undefined}
        syncBadge={lastReceipt?.syncBadge || 'saved_locally'}
        onClose={() => setReceiptOpen(false)}
        onNewSale={() => {
          setReceiptOpen(false);
          resetCart();
        }}
      />
    </div>
  );
};
