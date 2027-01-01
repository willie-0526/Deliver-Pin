import React, { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { GlassSelect } from '../../components/GlassSelect';
import { formatMoney, multiplyMinor, toMinorUnits } from '../../core/money';
import type { Product, SaleLineItem } from '../../core/types';
import { clampString, generateId, LIMITS } from '../../core/validation';

const PRODUCT_UNITS = ['Piece', 'Kilogram', 'Litre', 'Box', 'Carton', 'Bottle'] as const;

// --- Shared Line Item Builder supporting existing products (editable price) + custom items saved to catalog ---
export const LineItemsEditor: React.FC<{
  products: Product[];
  items: SaleLineItem[];
  onChange: (items: SaleLineItem[]) => void;
  heading?: string;
  onCreateCatalogProduct?: (product: Product) => Promise<Product | void>;
}> = ({ products, items, onChange, heading = 'Delivery Items', onCreateCatalogProduct }) => {
  const [selectedProdId, setSelectedProdId] = useState('');
  const [customName, setCustomName] = useState('');
  const [unitPriceInput, setUnitPriceInput] = useState('');
  const [customUnit, setCustomUnit] = useState('Piece');
  const [qty, setQty] = useState('1');
  const [adding, setAdding] = useState(false);
  const [lineError, setLineError] = useState<string | null>(null);
  const [catalogNotice, setCatalogNotice] = useState<string | null>(null);

  const handleSelectProduct = (prodId: string) => {
    setSelectedProdId(prodId);
    setLineError(null);
    setCatalogNotice(null);
    const prod = products.find((p) => p.id === prodId);
    if (prod) {
      setUnitPriceInput(String(prod.sellingPriceMinor / 100));
    } else {
      setUnitPriceInput('');
    }
  };

  const addItem = async () => {
    if (adding) return;
    setLineError(null);
    setCatalogNotice(null);
    const q = Number(qty);
    if (!qty.trim() || !Number.isFinite(q) || q <= 0) {
      setLineError('Quantity must be greater than 0.');
      return;
    }
    const rawPrice = Number(unitPriceInput);
    if (!unitPriceInput.trim() || !Number.isFinite(rawPrice) || rawPrice < 0) {
      setLineError('Enter a valid non-negative price per item.');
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
      const cleanName = clampString(customName, LIMITS.NAME_MAX);
      const cleanUnit = clampString(customUnit, LIMITS.UNIT_MAX) || 'Piece';
      const normalizedKey = cleanName.trim().toLowerCase();
      const normalizedUnit = cleanUnit.trim().toLowerCase();

      // Prevent duplicate products by checking existing catalog (case-insensitive trimmed name + unit)
      const existingMatch = products.find(
        (p) =>
          p.name.trim().toLowerCase() === normalizedKey &&
          p.unit.trim().toLowerCase() === normalizedUnit &&
          !p.deletedAt
      );

      let linkedProductId: string | null = existingMatch?.id ?? null;
      let linkedSku: string | undefined = existingMatch?.sku || undefined;
      let linkedCostSnapshot: number | null =
        existingMatch && typeof existingMatch.costPriceMinor === 'number' && Number.isFinite(existingMatch.costPriceMinor)
          ? existingMatch.costPriceMinor
          : null;

      if (existingMatch) {
        setCatalogNotice(`Matched existing product: ${existingMatch.name}`);
      } else if (onCreateCatalogProduct) {
        const now = Date.now();
        const newProduct: Product = {
          id: generateId('prod'),
          businessId: 'local',
          name: cleanName,
          description: '',
          sku: '',
          category: 'General',
          sellingPriceMinor: unitMinor,
          costPriceMinor: null,
          trackInventory: false,
          stockQuantity: null,
          unit: cleanUnit,
          active: true,
          createdAt: now,
          updatedAt: now,
          version: 0,
        };
        setAdding(true);
        try {
          const saved = (await onCreateCatalogProduct(newProduct)) || newProduct;
          linkedProductId = saved.id;
          linkedSku = saved.sku || undefined;
          setCatalogNotice(`Saved "${saved.name}" to product list`);
        } catch {
          setLineError('Unable to save item to the product list. Added to this delivery only.');
        } finally {
          setAdding(false);
        }
      }

      const line: SaleLineItem = {
        id: generateId('li'),
        productId: linkedProductId,
        sku: linkedSku,
        name: cleanName,
        unit: cleanUnit,
        quantity: q,
        unitPriceMinor: unitMinor,
        unitCostMinorSnapshot: linkedCostSnapshot,
        lineTotalMinor: multiplyMinor(unitMinor, q),
      };
      onChange([...items, line]);
      setCustomName('');
      setUnitPriceInput('');
      setCustomUnit('Piece');
      setQty('1');
    } else {
      setLineError('Select an item or enter a new item name.');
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
    <div className="space-y-3 border border-slate-200 rounded-2xl p-3.5 dp-glass-regular">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold text-[#0A1C3F]">{heading}</span>
        {items.length > 0 && (
          <span className="text-[0.6875rem] font-semibold text-[#0F766E] dark:text-teal-300 bg-teal-50/85 dark:bg-teal-950/35 border border-teal-200/80 dark:border-teal-700/50 rounded-full px-2.5 py-0.5 tabular-nums">
            {totalQty} total qty · {formatMoney(subtotalMinor)}
          </span>
        )}
      </div>

      {lineError && (
        <div className="p-2 rounded-lg bg-red-50 border border-red-200 text-[0.6875rem] text-red-700 font-medium">
          {lineError}
        </div>
      )}

      {catalogNotice && !lineError && (
        <div className="px-2.5 py-1.5 rounded-lg bg-teal-50/80 dark:bg-teal-950/30 border border-teal-200/80 dark:border-teal-700/50 text-[0.6875rem] text-[#0F766E] dark:text-teal-300 font-medium">
          {catalogNotice}
        </div>
      )}

      {products.filter((p) => p.active).length > 0 && (
        <GlassSelect
          size="sm"
          value={selectedProdId}
          onChange={handleSelectProduct}
          placeholder="Select Item"
          ariaLabel="Select Item"
          options={[
            { value: '', label: 'Select Item' },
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
            placeholder="Not on the list? Add Item"
            aria-label="Not on the list? Add Item"
            className="col-span-2 h-10 px-3.5 rounded-full dp-glass-input text-xs"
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

      <div className="grid grid-cols-[1.25fr_0.7fr_auto] gap-2">
        <input
          type="number"
          min="0"
          step="0.01"
          value={unitPriceInput}
          onChange={(e) => setUnitPriceInput(e.target.value)}
          placeholder="Price per Item"
          aria-label="Price per Item"
          className="h-10 px-3 rounded-full dp-glass-input text-xs font-mono tabular-nums min-w-0"
        />
        <input
          type="number"
          min="0.01"
          step="any"
          value={qty}
          onChange={(e) => setQty(e.target.value)}
          placeholder="Qty"
          aria-label="Quantity"
          className="h-10 px-3 rounded-full dp-glass-input text-xs font-mono tabular-nums min-w-0"
        />
        <button
          type="button"
          onClick={() => void addItem()}
          disabled={adding}
          className="h-10 px-4 rounded-full dp-glass-navy-cta text-xs font-semibold whitespace-nowrap disabled:opacity-60"
        >
          {adding ? 'Saving...' : 'Add Item'}
        </button>
      </div>

      {items.length > 0 && (
        <div className="divide-y divide-slate-200 bg-white rounded-xl overflow-hidden dp-delivery-items-glow">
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
                  className="w-16 h-8 px-2 rounded-lg dp-glass-input text-xs font-mono tabular-nums text-center"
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
