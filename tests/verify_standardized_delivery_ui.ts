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

// 1. Both Customer Details (via App.tsx) and Deliveries reuse the EXACT same NewDeliveryModal & WhosDeliveringModal
assert.match(app, /import\s+\{\s*NewDeliveryModal\s*\}\s+from\s+'\.\/modules\/deliveries\/NewDeliveryModal'/);
assert.match(app, /import\s+\{\s*WhosDeliveringModal\s*\}\s+from\s+'\.\/modules\/deliveries\/WhosDeliveringModal'/);
assert.match(app, /onCreateOrderForCustomer=\{\(c\)\s*=>\s*\{\s*setNewDeliveryCustomer\(c\);/);
assert.match(app, /<NewDeliveryModal[\s\S]*?defaultCustomer=\{newDeliveryCustomer\}/);
assert.match(app, /setAssignAfterNewDelivery\(\{\s*order:\s*orderPayload,\s*delivery:\s*persistedDelivery\s*\}\)/);

assert.match(deliveries, /import\s+\{\s*NewDeliveryModal\s*\}\s+from\s+'\.\.\/deliveries\/NewDeliveryModal'/);
assert.match(deliveries, /<NewDeliveryModal[\s\S]*?open=\{createOpen\}/);
assert.match(deliveries, /<GuidedOrderDeliveryWizard[\s\S]*?open=\{wizardConfig\.open\}/);
assert.doesNotMatch(deliveries, /open=\{createOpen\s*\|\|\s*wizardConfig\.open\}/);

// 2. SalesOrdersView reuses NewDeliveryModal & LineItemsEditor with no duplicate CreateOrderModal
assert.match(sales, /import\s+\{\s*NewDeliveryModal\s*\}\s+from\s+'\.\.\/deliveries\/NewDeliveryModal'/);
assert.match(sales, /export\s+\{\s*LineItemsEditor\s*\}/);
assert.doesNotMatch(sales, /const CreateOrderModal/);
assert.match(newModal, /<LineItemsEditor/);
assert.match(lineItems, /export const LineItemsEditor/);

// 3. Exact renames & removals
assert.match(deliveries, /title=\{subTab === 'route' \? 'My Route' : 'Deliveries'\}/);
assert.doesNotMatch(deliveries, /title="Deliveries & Route"/);
assert.match(deliveries, />\s*New Delivery\s*</);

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

// 4. More clearly defined box outlines (light & dark modes)
assert.match(css, /--dp-border:\s*rgba\(16,\s*40,\s*82,\s*0\.22\)/);
assert.match(css, /--dp-border-input:\s*rgba\(16,\s*40,\s*82,\s*0\.28\)/);
assert.match(css, /--dp-border:\s*rgba\(186,\s*214,\s*255,\s*0\.28\)/);
assert.match(css, /--dp-border-input:\s*rgba\(186,\s*214,\s*255,\s*0\.34\)/);
assert.match(css, /\.dp-glass-prominent\s*\{[\s\S]*?border:\s*1px solid rgba\(16,\s*40,\s*82,\s*0\.22\)/);
assert.match(css, /\.dp-glass-modal\s*\{[\s\S]*?border:\s*1px solid rgba\(16,\s*40,\s*82,\s*0\.24\)/);
assert.match(css, /\.dp-glass-input\s*\{[\s\S]*?border:\s*1px solid rgba\(16,\s*40,\s*82,\s*0\.28\)/);

console.log('✓ All standardised delivery creation & UI assertions passed.');
