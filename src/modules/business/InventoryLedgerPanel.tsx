import React, { useMemo, useState } from 'react';
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Boxes, Plus } from 'lucide-react';
import { GlassSelect } from '../../components/GlassSelect';
import { ModalSheet } from '../../components/ModalSheet';
import { useApp } from '../../core/AppContext';
import {
  buildInventoryMovement,
  computeWeightedAverageCostMinor,
  MOVEMENT_TYPE_LABELS,
  reconcileProductLedger,
} from '../../core/inventory';
import { formatMoney, parseMoneyToMinor } from '../../core/money';
import type { InventoryMovementType, Product } from '../../core/types';

export const InventoryLedgerPanel: React.FC = () => {
  const {
    workspaceId,
    user,
    products,
    inventoryMovements,
    permissions,
    isOwner,
    recordInventoryMovement,
  } = useApp();

  const canEdit = isOwner || permissions.canManageInventory;
  const [filterProductId, setFilterProductId] = useState('all');
  const [modalOpen, setModalOpen] = useState(false);

  const [selectedProductId, setSelectedProductId] = useState('');
  const [movementType, setMovementType] = useState<InventoryMovementType>('purchase');
  const [quantity, setQuantity] = useState('');
  const [unitCostKes, setUnitCostKes] = useState('');
  const [updateAvgCost, setUpdateAvgCost] = useState(false);
  const [supplier, setSupplier] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const trackedProducts = useMemo(
    () => products.filter((p) => p.active && p.trackInventory),
    [products]
  );

  const filteredMovements = useMemo(() => {
    if (filterProductId === 'all') return inventoryMovements;
    return inventoryMovements.filter((m) => m.productId === filterProductId);
  }, [inventoryMovements, filterProductId]);

  const lowStockProducts = useMemo(
    () =>
      trackedProducts.filter(
        (p) => p.reorderThreshold != null && (p.stockQuantity ?? 0) <= p.reorderThreshold
      ),
    [trackedProducts]
  );

  const selectedProduct: Product | undefined = useMemo(
    () => trackedProducts.find((p) => p.id === selectedProductId),
    [trackedProducts, selectedProductId]
  );

  const ledgerSummary = useMemo(() => {
    if (filterProductId === 'all') return null;
    return reconcileProductLedger(filterProductId, inventoryMovements);
  }, [filterProductId, inventoryMovements]);

  const handleOpenModal = () => {
    setError(null);
    setSelectedProductId(trackedProducts[0]?.id || '');
    setMovementType('purchase');
    setQuantity('');
    setUnitCostKes('');
    setUpdateAvgCost(false);
    setSupplier('');
    setReason('');
    setModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProduct) {
      setError('Select a tracked product.');
      return;
    }
    const qtyNum = Number(quantity);
    if (!Number.isFinite(qtyNum) || qtyNum === 0) {
      setError('Enter a valid non-zero quantity.');
      return;
    }
    const costMinor = unitCostKes.trim() ? parseMoneyToMinor(unitCostKes) : selectedProduct.costPriceMinor;
    if (unitCostKes.trim() && (costMinor === null || costMinor < 0)) {
      setError('Enter a valid purchase unit cost or leave blank.');
      return;
    }

    const res = buildInventoryMovement({
      businessId: workspaceId,
      product: selectedProduct,
      type: movementType,
      quantity: qtyNum,
      unitCostMinor: costMinor ?? null,
      reason: reason.trim() || MOVEMENT_TYPE_LABELS[movementType],
      supplier: supplier.trim(),
      referenceType: movementType === 'purchase' ? 'purchase' : 'manual',
      actorUid: user?.uid || 'local',
      actorName: user?.displayName || user?.email || 'Local User',
      existingMovements: inventoryMovements,
      allowNegativeStock: false,
    });

    if (!res.ok || !res.movement || !res.updatedProduct) {
      setError(res.error || 'Could not record stock movement.');
      return;
    }

    let nextProduct = res.updatedProduct;
    if (
      updateAvgCost &&
      (movementType === 'purchase' || movementType === 'opening_stock') &&
      costMinor !== null &&
      qtyNum > 0
    ) {
      nextProduct = {
        ...nextProduct,
        costPriceMinor: computeWeightedAverageCostMinor(
          selectedProduct.stockQuantity ?? 0,
          selectedProduct.costPriceMinor,
          qtyNum,
          costMinor
        ),
      };
    }

    setSaving(true);
    try {
      await recordInventoryMovement(res.movement, nextProduct);
      setModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save movement.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 max-w-xs">
          <GlassSelect
            value={filterProductId}
            onChange={setFilterProductId}
            options={[
              { value: 'all', label: `All tracked products (${trackedProducts.length})` },
              ...trackedProducts.map((p) => ({
                value: p.id,
                label: `${p.name} · Stock: ${p.stockQuantity ?? 0} ${p.unit}`,
              })),
            ]}
            ariaLabel="Filter stock movements by product"
          />
        </div>
        {canEdit && (
          <button
            type="button"
            disabled={trackedProducts.length === 0}
            onClick={handleOpenModal}
            className="min-h-[40px] px-4 rounded-full dp-glass-orange-cta text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            Record Stock Movement
          </button>
        )}
      </div>

      {lowStockProducts.length > 0 && (
        <div className="rounded-2xl dp-glass-amber px-4 py-3 text-xs flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold text-amber-900">Low stock alert ({lowStockProducts.length})</p>
            <p className="text-amber-800 mt-0.5">
              {lowStockProducts
                .slice(0, 5)
                .map((p) => `${p.name} (${p.stockQuantity ?? 0} ${p.unit})`)
                .join(' · ')}
            </p>
          </div>
        </div>
      )}

      {ledgerSummary && (
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-xs">
          {[
            { label: 'Opening', value: ledgerSummary.openingQty },
            { label: 'Purchases', value: `+${ledgerSummary.purchasesQty}` },
            { label: 'Sales', value: `-${ledgerSummary.salesQty}` },
            { label: 'Returns', value: `+${ledgerSummary.returnsQty}` },
            { label: 'Damaged', value: `-${ledgerSummary.damagedQty}` },
            { label: 'Closing', value: ledgerSummary.closingQty },
          ].map((stat) => (
            <div key={stat.label} className="rounded-2xl dp-glass-regular p-2.5 text-center">
              <p className="text-[0.625rem] text-slate-500 font-medium">{stat.label}</p>
              <p className="text-sm font-bold text-[#0A1C3F] tabular-nums mt-0.5">{stat.value}</p>
            </div>
          ))}
        </div>
      )}

      {filteredMovements.length === 0 ? (
        <div className="rounded-[24px] dp-glass-regular py-10 px-4 text-center space-y-2">
          <Boxes className="w-7 h-7 mx-auto text-slate-400" />
          <p className="text-sm font-bold text-[#0A1C3F]">No stock movements recorded yet</p>
          <p className="text-xs text-slate-500 max-w-sm mx-auto">
            Track opening stock, supplier purchases, sales deductions, customer returns, damaged goods, and manual adjustments without overwriting history.
          </p>
        </div>
      ) : (
        <div className="rounded-[24px] dp-glass-regular divide-y divide-slate-100 overflow-hidden">
          {filteredMovements.map((m) => {
            const isIn = m.quantityDelta > 0;
            return (
              <div key={m.id} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                <div className="flex items-start gap-2.5 min-w-0">
                  <div
                    className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
                      isIn ? 'bg-teal-50 text-[#0F766E]' : 'bg-orange-50 text-[#FF6B00]'
                    }`}
                  >
                    {isIn ? <ArrowUpRight className="w-4 h-4" /> : <ArrowDownRight className="w-4 h-4" />}
                  </div>
                  <div className="min-w-0">
                    <p className="font-bold text-[#0A1C3F] truncate">
                      {m.productName} · {MOVEMENT_TYPE_LABELS[m.type]}
                    </p>
                    <p className="text-slate-500 mt-0.5">
                      {m.reason}
                      {m.supplier ? ` · ${m.supplier}` : ''} · {m.actorName}
                    </p>
                    <p className="text-[0.6875rem] text-slate-400 mt-0.5">
                      {new Date(m.timestamp).toLocaleString('en-KE', {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })}
                      {m.unitCostMinorSnapshot !== null
                        ? ` · Cost snapshot: ${formatMoney(m.unitCostMinorSnapshot)}`
                        : ' · No cost snapshot'}
                    </p>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <p className={`text-sm font-bold tabular-nums ${isIn ? 'text-[#0F766E]' : 'text-[#FF6B00]'}`}>
                    {isIn ? '+' : ''}
                    {m.quantityDelta}
                  </p>
                  <p className="text-[0.6875rem] text-slate-500 tabular-nums">
                    {m.previousStock ?? 0} → {m.newStock ?? 0}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ModalSheet
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="Record Stock Movement"
        subtitle="Immutable inventory ledger entry with cost snapshot"
        size="md"
      >
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Product</label>
            <GlassSelect
              value={selectedProductId}
              onChange={setSelectedProductId}
              options={trackedProducts.map((p) => ({
                value: p.id,
                label: `${p.name} (Available: ${p.stockQuantity ?? 0} ${p.unit})`,
              }))}
              ariaLabel="Select product"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Movement Type</label>
              <GlassSelect
                value={movementType}
                onChange={(v) => setMovementType(v as InventoryMovementType)}
                options={[
                  { value: 'opening_stock', label: 'Opening stock (+)' },
                  { value: 'purchase', label: 'Purchase / Restock (+)' },
                  { value: 'customer_return', label: 'Customer return (+)' },
                  { value: 'damaged', label: 'Damaged / Loss (-)' },
                  { value: 'adjustment', label: 'Adjustment (+/-)' },
                ]}
                ariaLabel="Select movement type"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">
                Quantity {movementType === 'adjustment' ? '(use - to reduce)' : ''}
              </label>
              <input
                type="number"
                step="any"
                required
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                placeholder={movementType === 'adjustment' ? 'e.g. -2 or 5' : 'e.g. 20'}
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Unit Cost (KES, optional)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={unitCostKes}
                onChange={(e) => setUnitCostKes(e.target.value)}
                placeholder={
                  selectedProduct?.costPriceMinor != null
                    ? (selectedProduct.costPriceMinor / 100).toFixed(2)
                    : 'Leave blank if unknown'
                }
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Supplier (optional)</label>
              <input
                type="text"
                value={supplier}
                onChange={(e) => setSupplier(e.target.value)}
                placeholder="Supplier name"
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>
          </div>
          {(movementType === 'purchase' || movementType === 'opening_stock') && unitCostKes.trim() && (
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={updateAvgCost}
                onChange={(e) => setUpdateAvgCost(e.target.checked)}
                className="rounded"
              />
              Update product’s current unit cost using weighted average (past sales stay unchanged)
            </label>
          )}
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Reason / Notes</label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Supplier invoice #1042"
              className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
            />
          </div>
          {error && (
            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-2xl px-3.5 py-2">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-1">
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
              {saving ? 'Saving…' : 'Save Movement'}
            </button>
          </div>
        </form>
      </ModalSheet>
    </div>
  );
};
