/**
 * Verification Suite: Standardised Delivery Creation & Application UI
 * Ensures Customer Details and Deliveries share the exact NewDeliveryModal + WhosDeliveringModal,
 * exact renames are enforced, New Order is removed from Sales, and defined outlines are configured.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (rel: string) => fs.readFileSync(path.resolve(rel), 'utf8');

const app = read('src/App.tsx');
const customers = read('src/modules/business/CustomersView.tsx');
const deliveries = read('src/modules/business/DeliveriesAndRouteView.tsx');
const sales = read('src/modules/business/SalesOrdersView.tsx');
const newModal = read('src/modules/deliveries/NewDeliveryModal.tsx');
const lineItems = read('src/modules/deliveries/LineItemsEditor.tsx');
const orderDetails = read('src/modules/business/OrderDetailsModal.tsx');
const wizard = read('src/modules/business/GuidedOrderDeliveryWizard.tsx');
const notifs = read('src/core/notifications.ts');
const ctx = read('src/core/AppContext.tsx');
const css = read('src/index.css');

const modal = read('src/modules/deliveries/MandatoryDeliveryExecutionModal.tsx');
const riderView = read('src/modules/rider/RiderDeliveriesView.tsx');

// 1. Customer Details delegates to DeliveriesAndRouteView — SINGLE NewDeliveryModal & WhosDeliveringModal instance
assert.doesNotMatch(app, /import\s+\{\s*NewDeliveryModal\s*\}\s+from\s+'\.\/modules\/deliveries\/NewDeliveryModal'/);
assert.doesNotMatch(app, /import\s+\{\s*WhosDeliveringModal\s*\}\s+from\s+'\.\/modules\/deliveries\/WhosDeliveringModal'/);
assert.match(app, /onCreateOrderForCustomer=\{\(c\)\s*=>\s*\{\s*setInitialNewDeliveryCustomer\(c\);/);
assert.match(app, /initialNewDeliveryCustomer=\{initialNewDeliveryCustomer\}/);
assert.match(app, /setActiveTab\('deliveries'\)/);

assert.match(deliveries, /import\s+\{\s*NewDeliveryModal\s*\}\s+from\s+'\.\.\/deliveries\/NewDeliveryModal'/);
assert.match(deliveries, /<NewDeliveryModal[\s\S]*?open=\{createOpen\}/);
assert.match(deliveries, /defaultCustomer=\{createDefaultCustomer\}/);
assert.match(deliveries, /<GuidedOrderDeliveryWizard[\s\S]*?open=\{wizardConfig\.open\}/);
assert.doesNotMatch(deliveries, /open=\{createOpen\s*\|\|\s*wizardConfig\.open\}/);

// 2. SalesOrdersView reuses NewDeliveryModal & LineItemsEditor with no duplicate CreateOrderModal
assert.match(sales, /import\s+\{\s*NewDeliveryModal\s*\}\s+from\s+'\.\.\/deliveries\/NewDeliveryModal'/);
assert.match(sales, /export\s+\{\s*LineItemsEditor\s*\}/);
assert.doesNotMatch(sales, /const CreateOrderModal/);
assert.match(newModal, /<LineItemsEditor/);
assert.match(newModal, /onCreateCatalogProduct/);
assert.match(lineItems, /export const LineItemsEditor/);

// 3. Exact New Delivery form labels, glow, non-orange summary, and catalog persistence
assert.match(lineItems, /label:\s*'Select Item'/);
assert.match(lineItems, /placeholder="Not on the list\? Add Item"/);
assert.match(lineItems, /placeholder="Price per Item"/);
assert.doesNotMatch(lineItems, /Select catalog product \(or add custom item below\)/);
assert.doesNotMatch(lineItems, /Custom item name/);
assert.doesNotMatch(lineItems, /Unit price \(KES\)/);
assert.match(lineItems, /dp-delivery-items-glow/);
assert.match(lineItems, /onCreateCatalogProduct/);
assert.match(lineItems, /toLowerCase\(\)\s*===\s*normalizedKey/);
assert.match(lineItems, /text-\[#0F766E\]/);
assert.doesNotMatch(newModal, /Locks the delivery destination snapshot when scheduled/);

// 4. Exact renames, removals, and clean customer-facing cards
assert.match(deliveries, /title=\{subTab === 'route' \? 'My Route' : 'Deliveries'\}/);
assert.doesNotMatch(deliveries, /title="Deliveries & Route"/);
assert.match(deliveries, />\s*New Delivery\s*</);
assert.match(deliveries, /:\s*'Progress'/);
assert.doesNotMatch(deliveries, /:\s*'Workflow'/);
assert.doesNotMatch(deliveries, /manualArrivalDelivery/);
assert.doesNotMatch(riderView, /manualArrivalDelivery/);

assert.match(modal, /Confirm Delivery/);
assert.match(modal, /Successful Delivery/);
assert.match(modal, /Delivery Total/);
assert.match(modal, /dp-glass-modal/);
assert.match(modal, /dp-glass-modal-header/);
assert.doesNotMatch(modal, /Confirm Handover/);
assert.doesNotMatch(modal, /Successfully handed over/);
assert.doesNotMatch(modal, /Order Total/);
assert.doesNotMatch(modal, /GPS never marks a delivery completed automatically/);

assert.match(sales, /title="Sales"/);
assert.doesNotMatch(sales, /title="Sales & Orders"/);
assert.doesNotMatch(sales, /New Order/);
assert.doesNotMatch(sales, /Create Order/);
assert.match(sales, /label:\s*'Deliveries'/);
assert.match(sales, /No deliveries created yet/);
assert.match(sales, /No matching deliveries found/);

assert.match(customers, />\s*New Delivery\s*</);
assert.doesNotMatch(customers, />\s*Create Order\s*</);
assert.match(customers, /aria-label="New delivery for customer"/);

assert.match(orderDetails, /title=\{`Delivery \$\{order\.orderNumber\}`\}/);
assert.match(orderDetails, /Delivery total/);
assert.match(orderDetails, /Delivery cancelled/);
assert.match(wizard, /2:\s*\{\s*title:\s*'New Delivery'/);
assert.match(notifs, /channelName:\s*'New Deliveries'/);
assert.match(ctx, /title:\s*`New Delivery \$\{orderRecord\.orderNumber\}`/);
assert.match(ctx, /title:\s*`New Delivery \$\{record\.orderNumber\}`/);

// 5. More clearly defined box outlines & Delivery Items brand-orange glow (light & dark modes)
assert.match(css, /--dp-border:\s*rgba\(16,\s*40,\s*82,\s*0\.22\)/);
assert.match(css, /--dp-border-input:\s*rgba\(16,\s*40,\s*82,\s*0\.28\)/);
assert.match(css, /--dp-border:\s*rgba\(186,\s*214,\s*255,\s*0\.28\)/);
assert.match(css, /--dp-border-input:\s*rgba\(186,\s*214,\s*255,\s*0\.34\)/);
assert.match(css, /\.dp-glass-prominent\s*\{[\s\S]*?border:\s*1px solid rgba\(16,\s*40,\s*82,\s*0\.22\)/);
assert.match(css, /\.dp-glass-modal\s*\{[\s\S]*?border:\s*1px solid rgba\(16,\s*40,\s*82,\s*0\.24\)/);
assert.match(css, /\.dp-glass-input\s*\{[\s\S]*?border:\s*1px solid rgba\(16,\s*40,\s*82,\s*0\.28\)/);
assert.match(css, /\.dp-delivery-items-glow\s*\{/);
assert.match(css, /\.dark\s+\.dp-delivery-items-glow\s*\{/);

console.log('✓ All standardised delivery creation & UI assertions passed.');
