import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  getRiderAvailabilityId,
  type AppSettings,
  type Business,
  type BusinessInvitation,
  type BusinessMembership,
  type BusinessProfile,
  type CachedSessionContext,
  type ConflictRecord,
  type CsvImportRecord,
  type Customer,
  type CustomerLocationHistory,
  type Delivery,
  type DeliveryAssignmentHistory,
  type DeliveryCollectionRecord,
  type DeliveryCommunicationLog,
  type DepotLocation,
  type Expense,
  type ExternalDeliveryOffer,
  type InventoryMovement,
  type OfflineDbEntityKey,
  type Order,
  type Product,
  type RiderAvailability,
  type Sale,
  type StoredLocationPhoto,
  type SupportReport,
  type SyncCheckpoint,
  type SyncQueueItem,
} from './types';

interface DeliverPinDB extends DBSchema {
  customers: {
    key: string;
    value: Customer;
    indexes: { 'by-business': string; 'by-updated': number };
  };
  locationPhotos: {
    key: string;
    value: StoredLocationPhoto;
    indexes: { 'by-business': string; 'by-customer': string };
  };
  locationHistory: {
    key: string;
    value: CustomerLocationHistory;
    indexes: { 'by-customer': string; 'by-business': string };
  };
  products: {
    key: string;
    value: Product;
    indexes: { 'by-business': string };
  };
  sales: {
    key: string;
    value: Sale;
    indexes: { 'by-business': string };
  };
  orders: {
    key: string;
    value: Order;
    indexes: { 'by-business': string };
  };
  deliveries: {
    key: string;
    value: Delivery;
    indexes: { 'by-business': string; 'by-customer': string };
  };
  businessProfiles: {
    key: string;
    value: BusinessProfile;
  };
  depotLocations: {
    key: string;
    value: DepotLocation;
  };
  syncQueue: {
    key: string;
    value: SyncQueueItem;
    indexes: { 'by-business': string; 'by-created': number };
  };
  meta: {
    key: string;
    value: AppSettings;
  };
  sessionContext: {
    key: string;
    value: CachedSessionContext;
  };
  cachedBusinesses: {
    key: string;
    value: Business;
  };
  cachedMemberships: {
    key: string;
    value: BusinessMembership;
    indexes: { 'by-uid': string; 'by-business': string };
  };
  teamMembers: {
    key: string;
    value: BusinessMembership;
    indexes: { 'by-business': string };
  };
  teamInvitations: {
    key: string;
    value: BusinessInvitation;
    indexes: { 'by-business': string };
  };
  riderAvailabilities: {
    key: string;
    value: RiderAvailability;
    indexes: { 'by-business': string; 'by-uid': string };
  };
  assignmentHistory: {
    key: string;
    value: DeliveryAssignmentHistory;
    indexes: { 'by-business': string; 'by-delivery': string };
  };
  communicationLogs: {
    key: string;
    value: DeliveryCommunicationLog;
    indexes: { 'by-business': string; 'by-delivery': string };
  };
  syncCheckpoints: {
    key: string;
    value: SyncCheckpoint;
    indexes: { 'by-business': string };
  };
  conflicts: {
    key: string;
    value: ConflictRecord;
    indexes: { 'by-business': string };
  };
  inventoryMovements: {
    key: string;
    value: InventoryMovement;
    indexes: { 'by-business': string; 'by-product': string };
  };
  expenses: {
    key: string;
    value: Expense;
    indexes: { 'by-business': string };
  };
  csvImports: {
    key: string;
    value: CsvImportRecord;
    indexes: { 'by-business': string };
  };
  supportReports: {
    key: string;
    value: SupportReport;
    indexes: { 'by-created': number };
  };
  deliveryCollections: {
    key: string;
    value: DeliveryCollectionRecord;
    indexes: { 'by-business': string; 'by-delivery': string; 'by-order': string };
  };
  externalOffers: {
    key: string;
    value: ExternalDeliveryOffer;
    indexes: { 'by-business': string; 'by-delivery': string; 'by-rider': string };
  };
}

const DB_NAME = 'deliverpin_local_v3';
const DB_VERSION = 6;

let dbPromise: Promise<IDBPDatabase<DeliverPinDB>> | null = null;

function getDb(): Promise<IDBPDatabase<DeliverPinDB>> {
  if (!dbPromise) {
    dbPromise = openDB<DeliverPinDB>(DB_NAME, DB_VERSION, {
      async upgrade(db, oldVersion, _newVersion, transaction) {
        if (!db.objectStoreNames.contains('customers')) {
          const store = db.createObjectStore('customers', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
          store.createIndex('by-updated', 'updatedAt');
        }
        if (!db.objectStoreNames.contains('locationHistory')) {
          const store = db.createObjectStore('locationHistory', { keyPath: 'id' });
          store.createIndex('by-customer', 'customerId');
          store.createIndex('by-business', 'businessId');
        }
        if (!db.objectStoreNames.contains('products')) {
          const store = db.createObjectStore('products', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
        }
        if (!db.objectStoreNames.contains('sales')) {
          const store = db.createObjectStore('sales', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
        }
        if (!db.objectStoreNames.contains('orders')) {
          const store = db.createObjectStore('orders', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
        }
        if (!db.objectStoreNames.contains('deliveries')) {
          const store = db.createObjectStore('deliveries', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
          store.createIndex('by-customer', 'customerId');
        }
        if (!db.objectStoreNames.contains('businessProfiles')) {
          db.createObjectStore('businessProfiles', { keyPath: 'businessId' });
        }
        if (!db.objectStoreNames.contains('depotLocations')) {
          db.createObjectStore('depotLocations', { keyPath: 'businessId' });
        }
        if (!db.objectStoreNames.contains('syncQueue')) {
          const store = db.createObjectStore('syncQueue', { keyPath: 'operationId' });
          store.createIndex('by-business', 'businessId');
          store.createIndex('by-created', 'createdAt');
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'id' });
        }
        // --- v2 Stores: Full Offline Business Workspace, Team, Checkpoints, Conflicts, Communications ---
        if (!db.objectStoreNames.contains('sessionContext')) {
          db.createObjectStore('sessionContext', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('cachedBusinesses')) {
          db.createObjectStore('cachedBusinesses', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('cachedMemberships')) {
          const store = db.createObjectStore('cachedMemberships', { keyPath: 'id' });
          store.createIndex('by-uid', 'uid');
          store.createIndex('by-business', 'businessId');
        }
        if (!db.objectStoreNames.contains('teamMembers')) {
          const store = db.createObjectStore('teamMembers', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
        }
        if (!db.objectStoreNames.contains('teamInvitations')) {
          const store = db.createObjectStore('teamInvitations', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
        }
        if (!db.objectStoreNames.contains('riderAvailabilities')) {
          const store = db.createObjectStore('riderAvailabilities', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
          store.createIndex('by-uid', 'uid');
        } else if (oldVersion < 4) {
          // v4 migration: migrate riderAvailabilities from keyPath='uid' to composite keyPath='id' (${businessId}_${uid})
          // without losing existing records or touching syncQueue / business records.
          const oldStore = transaction.objectStore('riderAvailabilities');
          if (oldStore.keyPath !== 'id') {
            const existingRows = await oldStore.getAll();
            db.deleteObjectStore('riderAvailabilities');
            const newStore = db.createObjectStore('riderAvailabilities', { keyPath: 'id' });
            newStore.createIndex('by-business', 'businessId');
            newStore.createIndex('by-uid', 'uid');
            for (const row of existingRows) {
              if (!row?.businessId || !row?.uid) continue;
              const compositeId = row.id || getRiderAvailabilityId(row.businessId, row.uid);
              await newStore.put({ ...row, id: compositeId });
            }
          } else if (!oldStore.indexNames.contains('by-uid')) {
            oldStore.createIndex('by-uid', 'uid');
          }
        }
        if (!db.objectStoreNames.contains('assignmentHistory')) {
          const store = db.createObjectStore('assignmentHistory', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
          store.createIndex('by-delivery', 'deliveryId');
        }
        if (!db.objectStoreNames.contains('communicationLogs')) {
          const store = db.createObjectStore('communicationLogs', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
          store.createIndex('by-delivery', 'deliveryId');
        }
        if (!db.objectStoreNames.contains('syncCheckpoints')) {
          const store = db.createObjectStore('syncCheckpoints', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
        }
        if (!db.objectStoreNames.contains('conflicts')) {
          const store = db.createObjectStore('conflicts', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
        }
        // --- v3 Store: Dedicated full-resolution location photos ---
        if (!db.objectStoreNames.contains('locationPhotos')) {
          const store = db.createObjectStore('locationPhotos', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
          store.createIndex('by-customer', 'customerId');
        }
        // --- v4 Stores: Inventory Movement Ledger, Expenses, CSV Import History, Support Reports ---
        if (!db.objectStoreNames.contains('inventoryMovements')) {
          const store = db.createObjectStore('inventoryMovements', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
          store.createIndex('by-product', 'productId');
        }
        if (!db.objectStoreNames.contains('expenses')) {
          const store = db.createObjectStore('expenses', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
        }
        if (!db.objectStoreNames.contains('csvImports')) {
          const store = db.createObjectStore('csvImports', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
        }
        if (!db.objectStoreNames.contains('supportReports')) {
          const store = db.createObjectStore('supportReports', { keyPath: 'id' });
          store.createIndex('by-created', 'createdAt');
        }
        // --- v5 Store: Append-only Delivery Collection Records ---
        if (!db.objectStoreNames.contains('deliveryCollections')) {
          const store = db.createObjectStore('deliveryCollections', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
          store.createIndex('by-delivery', 'deliveryId');
          store.createIndex('by-order', 'orderId');
        }
        // --- v6 Store: Privacy-safe External Rider Delivery Offers ---
        if (!db.objectStoreNames.contains('externalOffers')) {
          const store = db.createObjectStore('externalOffers', { keyPath: 'id' });
          store.createIndex('by-business', 'businessId');
          store.createIndex('by-delivery', 'deliveryId');
          store.createIndex('by-rider', 'externalRiderUid');
        }
      },
    });
  }
  return dbPromise;
}

export const DEFAULT_SETTINGS: AppSettings = {
  id: 'app_settings',
  hasSavedPinBefore: false,
  authInviteDismissedAt: null,
  authInviteShownCount: 0,
  wasOfflineBeforeOnline: false,
  lastActiveBusinessId: null,
  theme: 'light',
  textSize: 'default',
  distanceUnit: 'km',
  currency: 'KES',
  navigationApp: 'google_maps',
  preferredWhatsAppApp: 'ask',
  posPreferencesByBusiness: {},
  soundAlertsEnabled: true,
  localMigrationPromptedForBusinessIds: [],
};

export const localDb = {
  // --- Settings ---
  async getSettings(): Promise<AppSettings> {
    const db = await getDb();
    const found = await db.get('meta', 'app_settings');
    return found ? { ...DEFAULT_SETTINGS, ...found } : { ...DEFAULT_SETTINGS };
  },
  async saveSettings(partial: Partial<AppSettings>): Promise<AppSettings> {
    const db = await getDb();
    const current = await this.getSettings();
    const next: AppSettings = { ...current, ...partial, id: 'app_settings' };
    await db.put('meta', next);
    return next;
  },

  // --- Customers ---
  async listCustomers(businessId: string): Promise<Customer[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('customers', 'by-business', businessId);
    return rows.filter((r) => !r.deletedAt).sort((a, b) => b.updatedAt - a.updatedAt);
  },
  async getCustomer(id: string): Promise<Customer | undefined> {
    const db = await getDb();
    return db.get('customers', id);
  },
  async putCustomer(customer: Customer): Promise<void> {
    const db = await getDb();
    await db.put('customers', customer);
  },
  async deleteCustomerSoft(id: string, businessId: string): Promise<void> {
    const db = await getDb();
    const existing = await db.get('customers', id);
    if (!existing || existing.businessId !== businessId) return;
    await db.put('customers', {
      ...existing,
      deletedAt: Date.now(),
      updatedAt: Date.now(),
      version: (existing.version || 1) + 1,
    });
  },
  async countLocalUnassignedCustomers(): Promise<number> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('customers', 'by-business', 'local');
    return rows.filter((r) => !r.deletedAt).length;
  },
  async countCustomers(businessId: string): Promise<number> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('customers', 'by-business', businessId);
    return rows.filter((r) => !r.deletedAt).length;
  },

  // --- Location History ---
  async listLocationHistoryByCustomer(customerId: string): Promise<CustomerLocationHistory[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('locationHistory', 'by-customer', customerId);
    return rows.sort((a, b) => b.timestamp - a.timestamp);
  },
  async listLocationHistoryByBusiness(businessId: string): Promise<CustomerLocationHistory[]> {
    const db = await getDb();
    return db.getAllFromIndex('locationHistory', 'by-business', businessId);
  },
  async putLocationHistory(entry: CustomerLocationHistory): Promise<void> {
    const db = await getDb();
    await db.put('locationHistory', entry);
  },

  // --- Products ---
  async listProducts(businessId: string): Promise<Product[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('products', 'by-business', businessId);
    return rows.filter((r) => !r.deletedAt).sort((a, b) => a.name.localeCompare(b.name));
  },
  async putProduct(product: Product): Promise<void> {
    const db = await getDb();
    await db.put('products', product);
  },

  // --- Sales ---
  async listSales(businessId: string): Promise<Sale[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('sales', 'by-business', businessId);
    return rows.filter((r) => !r.deletedAt).sort((a, b) => b.createdAt - a.createdAt);
  },
  async getSale(id: string): Promise<Sale | undefined> {
    const db = await getDb();
    return db.get('sales', id);
  },
  async putSale(sale: Sale): Promise<void> {
    const db = await getDb();
    await db.put('sales', sale);
  },
  /**
   * Atomically persists a sale and updates the customer's outstanding balance in one IndexedDB transaction.
   * Prevents partial writes if the app terminates unexpectedly or storage fills up.
   */
  async putSaleWithBalanceAtomic(sale: Sale, customerBalanceDeltaMinor: number): Promise<Customer | undefined> {
    const db = await getDb();
    const tx = db.transaction(['sales', 'customers'], 'readwrite');
    await tx.objectStore('sales').put(sale);
    let updatedCustomer: Customer | undefined;
    if (sale.customerId && customerBalanceDeltaMinor !== 0) {
      const existing = await tx.objectStore('customers').get(sale.customerId);
      if (existing) {
        updatedCustomer = {
          ...existing,
          outstandingBalanceMinor: Math.max(0, existing.outstandingBalanceMinor + customerBalanceDeltaMinor),
          updatedAt: Date.now(),
          version: (existing.version || 1) + 1,
        };
        await tx.objectStore('customers').put(updatedCustomer);
      }
    }
    await tx.done;
    return updatedCustomer;
  },
  /**
   * Atomically persists a POS/standard sale, inventory movements, product stock updates,
   * and customer balance adjustment inside a single IndexedDB transaction.
   */
  async putPosSaleAtomic(
    sale: Sale,
    customerBalanceDeltaMinor: number,
    movements: InventoryMovement[],
    updatedProducts: Product[]
  ): Promise<Customer | undefined> {
    const db = await getDb();
    const tx = db.transaction(['sales', 'customers', 'inventoryMovements', 'products'], 'readwrite');
    await tx.objectStore('sales').put(sale);
    for (const mv of movements) {
      await tx.objectStore('inventoryMovements').put(mv);
    }
    for (const prod of updatedProducts) {
      await tx.objectStore('products').put(prod);
    }
    let updatedCustomer: Customer | undefined;
    if (sale.customerId && customerBalanceDeltaMinor !== 0) {
      const existing = await tx.objectStore('customers').get(sale.customerId);
      if (existing) {
        updatedCustomer = {
          ...existing,
          outstandingBalanceMinor: Math.max(0, existing.outstandingBalanceMinor + customerBalanceDeltaMinor),
          updatedAt: Date.now(),
          version: (existing.version || 1) + 1,
        };
        await tx.objectStore('customers').put(updatedCustomer);
      }
    }
    await tx.done;
    return updatedCustomer;
  },

  // --- Orders ---
  async listOrders(businessId: string): Promise<Order[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('orders', 'by-business', businessId);
    return rows.filter((r) => !r.deletedAt).sort((a, b) => b.createdAt - a.createdAt);
  },
  async getOrder(id: string): Promise<Order | undefined> {
    const db = await getDb();
    return db.get('orders', id);
  },
  async putOrder(order: Order): Promise<void> {
    const db = await getDb();
    await db.put('orders', order);
  },
  /**
   * Atomically persists an order, updates customer balance, and optionally saves its linked delivery snapshot.
   */
  async putOrderWithBalanceAtomic(
    order: Order,
    customerBalanceDeltaMinor: number,
    delivery?: Delivery | null
  ): Promise<Customer | undefined> {
    const db = await getDb();
    const stores = delivery
      ? (['orders', 'customers', 'deliveries'] as const)
      : (['orders', 'customers'] as const);
    const tx = db.transaction([...stores], 'readwrite');
    await tx.objectStore('orders').put(order);
    if (delivery) {
      await tx.objectStore('deliveries').put(delivery);
    }
    let updatedCustomer: Customer | undefined;
    if (order.customerId && customerBalanceDeltaMinor !== 0) {
      const existing = await tx.objectStore('customers').get(order.customerId);
      if (existing) {
        updatedCustomer = {
          ...existing,
          outstandingBalanceMinor: Math.max(0, existing.outstandingBalanceMinor + customerBalanceDeltaMinor),
          updatedAt: Date.now(),
          version: (existing.version || 1) + 1,
        };
        await tx.objectStore('customers').put(updatedCustomer);
      }
    }
    await tx.done;
    return updatedCustomer;
  },

  // --- Deliveries ---
  async listDeliveries(businessId: string): Promise<Delivery[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('deliveries', 'by-business', businessId);
    return rows.filter((r) => !r.deletedAt).sort((a, b) => b.createdAt - a.createdAt);
  },
  async listDeliveriesByCustomer(customerId: string): Promise<Delivery[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('deliveries', 'by-customer', customerId);
    return rows.filter((r) => !r.deletedAt).sort((a, b) => b.createdAt - a.createdAt);
  },
  async getDelivery(id: string): Promise<Delivery | undefined> {
    const db = await getDb();
    return db.get('deliveries', id);
  },
  async putDelivery(delivery: Delivery): Promise<void> {
    const db = await getDb();
    await db.put('deliveries', delivery);
  },

  // --- Business Profile & Depot ---
  async getBusinessProfile(businessId: string): Promise<BusinessProfile | undefined> {
    const db = await getDb();
    return db.get('businessProfiles', businessId);
  },
  async putBusinessProfile(profile: BusinessProfile): Promise<void> {
    const db = await getDb();
    await db.put('businessProfiles', profile);
  },
  async getDepotLocation(businessId: string): Promise<DepotLocation | undefined> {
    const db = await getDb();
    return db.get('depotLocations', businessId);
  },
  async putDepotLocation(depot: DepotLocation): Promise<void> {
    const db = await getDb();
    await db.put('depotLocations', depot);
  },

  // --- Sync Queue ---
  async enqueueSync(item: SyncQueueItem): Promise<void> {
    const db = await getDb();
    await db.put('syncQueue', item);
  },
  async listSyncQueue(businessId?: string): Promise<SyncQueueItem[]> {
    const db = await getDb();
    const rows = businessId
      ? await db.getAllFromIndex('syncQueue', 'by-business', businessId)
      : await db.getAll('syncQueue');
    return rows.sort((a, b) => a.createdAt - b.createdAt);
  },
  async removeSyncItem(operationId: string): Promise<void> {
    const db = await getDb();
    await db.delete('syncQueue', operationId);
  },
  async countSyncQueue(businessId?: string): Promise<number> {
    const rows = await this.listSyncQueue(businessId);
    return rows.length;
  },

  // --- Local Data Migration Summary ---
  async getLocalWorkspaceSummary(): Promise<{
    customers: Customer[];
    locationHistory: CustomerLocationHistory[];
    products: Product[];
    sales: Sale[];
    orders: Order[];
    deliveries: Delivery[];
  }> {
    const [customers, locationHistory, products, sales, orders, deliveries] = await Promise.all([
      this.listCustomers('local'),
      this.listLocationHistoryByBusiness('local'),
      this.listProducts('local'),
      this.listSales('local'),
      this.listOrders('local'),
      this.listDeliveries('local'),
    ]);
    return { customers, locationHistory, products, sales, orders, deliveries };
  },

  /**
   * Copies local records into a target businessId while preserving IDs and relationships.
   * Original local records are NOT deleted until confirmed migration succeeds.
   */
  async cloneLocalIntoBusiness(
    targetBusinessId: string,
    actorUid: string
  ): Promise<{
    customers: Customer[];
    locationHistory: CustomerLocationHistory[];
    products: Product[];
    sales: Sale[];
    orders: Order[];
    deliveries: Delivery[];
  }> {
    const summary = await this.getLocalWorkspaceSummary();
    const db = await getDb();

    const customers = summary.customers.map((c) => ({
      ...c,
      businessId: targetBusinessId,
      createdBy: c.createdBy === 'local' ? actorUid : c.createdBy,
      updatedBy: actorUid,
    }));
    const locationHistory = summary.locationHistory.map((h) => ({
      ...h,
      businessId: targetBusinessId,
      changedBy: h.changedBy === 'local' ? actorUid : h.changedBy,
    }));
    const products = summary.products.map((p) => ({ ...p, businessId: targetBusinessId }));
    const sales = summary.sales.map((s) => ({
      ...s,
      businessId: targetBusinessId,
      createdBy: s.createdBy === 'local' ? actorUid : s.createdBy,
    }));
    const orders = summary.orders.map((o) => ({
      ...o,
      businessId: targetBusinessId,
      createdBy: o.createdBy === 'local' ? actorUid : o.createdBy,
    }));
    const deliveries = summary.deliveries.map((d) => ({
      ...d,
      businessId: targetBusinessId,
      createdBy: d.createdBy === 'local' ? actorUid : d.createdBy,
    }));

    const tx = db.transaction(
      ['customers', 'locationHistory', 'products', 'sales', 'orders', 'deliveries'],
      'readwrite'
    );
    for (const c of customers) await tx.objectStore('customers').put(c);
    for (const h of locationHistory) await tx.objectStore('locationHistory').put(h);
    for (const p of products) await tx.objectStore('products').put(p);
    for (const s of sales) await tx.objectStore('sales').put(s);
    for (const o of orders) await tx.objectStore('orders').put(o);
    for (const d of deliveries) await tx.objectStore('deliveries').put(d);
    await tx.done;

    return { customers, locationHistory, products, sales, orders, deliveries };
  },

  async clearMigratedLocalRecords(): Promise<void> {
    const db = await getDb();
    const stores = ['customers', 'locationHistory', 'products', 'sales', 'orders', 'deliveries'] as const;
    for (const storeName of stores) {
      const localKeys = await db.getAllKeysFromIndex(storeName, 'by-business', 'local');
      const tx = db.transaction(storeName, 'readwrite');
      for (const k of localKeys) {
        await tx.objectStore(storeName).delete(k);
      }
      await tx.done;
    }
  },

  // --- Cached Auth/Business Session Context (for offline cold starts) ---
  async getSessionContext(): Promise<CachedSessionContext | undefined> {
    const db = await getDb();
    return db.get('sessionContext', 'active_session');
  },
  async saveSessionContext(ctx: CachedSessionContext): Promise<void> {
    const db = await getDb();
    await db.put('sessionContext', ctx);
  },
  async clearSessionContext(): Promise<void> {
    const db = await getDb();
    await db.delete('sessionContext', 'active_session');
  },

  async putCachedBusiness(business: Business): Promise<void> {
    const db = await getDb();
    await db.put('cachedBusinesses', business);
  },
  async getCachedBusiness(businessId: string): Promise<Business | undefined> {
    const db = await getDb();
    return db.get('cachedBusinesses', businessId);
  },
  async putCachedMembershipsBatch(memberships: BusinessMembership[]): Promise<void> {
    const db = await getDb();
    const tx = db.transaction('cachedMemberships', 'readwrite');
    for (const m of memberships) await tx.objectStore('cachedMemberships').put(m);
    await tx.done;
  },
  async listCachedMembershipsByUid(uid: string): Promise<BusinessMembership[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('cachedMemberships', 'by-uid', uid);
    return rows.filter((m) => m.status === 'active' && !m.removedAt);
  },
  async reconcileCachedMembershipsForUid(
    uid: string,
    activeMemberships: BusinessMembership[]
  ): Promise<void> {
    const db = await getDb();
    const tx = db.transaction('cachedMemberships', 'readwrite');
    const store = tx.objectStore('cachedMemberships');
    const existing = await store.index('by-uid').getAll(uid);
    const keepIds = new Set(activeMemberships.map((m) => m.id));
    for (const row of existing) {
      if (!keepIds.has(row.id)) {
        await store.delete(row.id);
      }
    }
    for (const m of activeMemberships) {
      await store.put(m);
    }
    await tx.done;
  },

  // --- Batch Put Helpers for Checkpointed Offline Downloads ---
  async putCustomersBatch(rows: Customer[]): Promise<void> {
    if (rows.length === 0) return;
    const db = await getDb();
    const tx = db.transaction('customers', 'readwrite');
    for (const r of rows) await tx.objectStore('customers').put(r);
    await tx.done;
  },
  async putLocationHistoryBatch(rows: CustomerLocationHistory[]): Promise<void> {
    if (rows.length === 0) return;
    const db = await getDb();
    const tx = db.transaction('locationHistory', 'readwrite');
    for (const r of rows) await tx.objectStore('locationHistory').put(r);
    await tx.done;
  },
  async putProductsBatch(rows: Product[]): Promise<void> {
    if (rows.length === 0) return;
    const db = await getDb();
    const tx = db.transaction('products', 'readwrite');
    for (const r of rows) await tx.objectStore('products').put(r);
    await tx.done;
  },
  async putSalesBatch(rows: Sale[]): Promise<void> {
    if (rows.length === 0) return;
    const db = await getDb();
    const tx = db.transaction('sales', 'readwrite');
    for (const r of rows) await tx.objectStore('sales').put(r);
    await tx.done;
  },
  async putOrdersBatch(rows: Order[]): Promise<void> {
    if (rows.length === 0) return;
    const db = await getDb();
    const tx = db.transaction('orders', 'readwrite');
    for (const r of rows) await tx.objectStore('orders').put(r);
    await tx.done;
  },
  async putDeliveriesBatch(rows: Delivery[]): Promise<void> {
    if (rows.length === 0) return;
    const db = await getDb();
    const tx = db.transaction('deliveries', 'readwrite');
    for (const r of rows) await tx.objectStore('deliveries').put(r);
    await tx.done;
  },

  // --- Team Members, Invitations & Rider Availabilities ---
  async listTeamMembers(businessId: string): Promise<BusinessMembership[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('teamMembers', 'by-business', businessId);
    return rows.filter((m) => !m.removedAt).sort((a, b) => a.displayName.localeCompare(b.displayName));
  },
  async replaceTeamMembers(businessId: string, rows: BusinessMembership[]): Promise<void> {
    const db = await getDb();
    const existingKeys = await db.getAllKeysFromIndex('teamMembers', 'by-business', businessId);
    const incomingIds = new Set(rows.map((r) => r.id));
    const tx = db.transaction('teamMembers', 'readwrite');
    for (const key of existingKeys) {
      if (!incomingIds.has(key)) await tx.objectStore('teamMembers').delete(key);
    }
    for (const r of rows) await tx.objectStore('teamMembers').put(r);
    await tx.done;
  },
  async putTeamMembersBatch(rows: BusinessMembership[]): Promise<void> {
    if (rows.length === 0) return;
    const db = await getDb();
    const tx = db.transaction('teamMembers', 'readwrite');
    for (const r of rows) await tx.objectStore('teamMembers').put(r);
    await tx.done;
  },

  async listTeamInvitations(businessId: string): Promise<BusinessInvitation[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('teamInvitations', 'by-business', businessId);
    return rows.sort((a, b) => b.createdAt - a.createdAt);
  },
  async replaceTeamInvitations(businessId: string, rows: BusinessInvitation[]): Promise<void> {
    const db = await getDb();
    const existingKeys = await db.getAllKeysFromIndex('teamInvitations', 'by-business', businessId);
    const incomingIds = new Set(rows.map((r) => r.id));
    const tx = db.transaction('teamInvitations', 'readwrite');
    for (const key of existingKeys) {
      if (!incomingIds.has(key)) await tx.objectStore('teamInvitations').delete(key);
    }
    for (const r of rows) await tx.objectStore('teamInvitations').put(r);
    await tx.done;
  },
  async putTeamInvitationsBatch(rows: BusinessInvitation[]): Promise<void> {
    if (rows.length === 0) return;
    const db = await getDb();
    const tx = db.transaction('teamInvitations', 'readwrite');
    for (const r of rows) await tx.objectStore('teamInvitations').put(r);
    await tx.done;
  },

  async listRiderAvailabilities(businessId: string): Promise<RiderAvailability[]> {
    const db = await getDb();
    return db.getAllFromIndex('riderAvailabilities', 'by-business', businessId);
  },
  async putRiderAvailability(row: RiderAvailability): Promise<void> {
    const db = await getDb();
    const compositeId = row.id || getRiderAvailabilityId(row.businessId, row.uid);
    await db.put('riderAvailabilities', { ...row, id: compositeId });
  },
  async putRiderAvailabilitiesBatch(rows: RiderAvailability[]): Promise<void> {
    if (rows.length === 0) return;
    const db = await getDb();
    const tx = db.transaction('riderAvailabilities', 'readwrite');
    for (const r of rows) {
      if (!r.businessId || !r.uid) continue;
      const compositeId = r.id || getRiderAvailabilityId(r.businessId, r.uid);
      await tx.objectStore('riderAvailabilities').put({ ...r, id: compositeId });
    }
    await tx.done;
  },

  // --- Assignment History ---
  async listAssignmentHistory(businessId: string): Promise<DeliveryAssignmentHistory[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('assignmentHistory', 'by-business', businessId);
    return rows.sort((a, b) => b.timestamp - a.timestamp);
  },
  async listAssignmentHistoryByDelivery(deliveryId: string): Promise<DeliveryAssignmentHistory[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('assignmentHistory', 'by-delivery', deliveryId);
    return rows.sort((a, b) => b.timestamp - a.timestamp);
  },
  async putAssignmentHistory(entry: DeliveryAssignmentHistory): Promise<void> {
    const db = await getDb();
    await db.put('assignmentHistory', entry);
  },
  async putAssignmentHistoryBatch(rows: DeliveryAssignmentHistory[]): Promise<void> {
    if (rows.length === 0) return;
    const db = await getDb();
    const tx = db.transaction('assignmentHistory', 'readwrite');
    for (const r of rows) await tx.objectStore('assignmentHistory').put(r);
    await tx.done;
  },

  // --- Communication Logs ---
  async listCommunicationLogs(businessId: string): Promise<DeliveryCommunicationLog[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('communicationLogs', 'by-business', businessId);
    return rows.sort((a, b) => b.timestamp - a.timestamp);
  },
  async listCommunicationLogsByDelivery(deliveryId: string): Promise<DeliveryCommunicationLog[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('communicationLogs', 'by-delivery', deliveryId);
    return rows.sort((a, b) => b.timestamp - a.timestamp);
  },
  async putCommunicationLog(entry: DeliveryCommunicationLog): Promise<void> {
    const db = await getDb();
    await db.put('communicationLogs', entry);
  },

  // --- Sync Checkpoints ---
  async getSyncCheckpoint(businessId: string, entityKey: OfflineDbEntityKey): Promise<SyncCheckpoint | undefined> {
    const db = await getDb();
    return db.get('syncCheckpoints', `${businessId}_${entityKey}`);
  },
  async putSyncCheckpoint(cp: SyncCheckpoint): Promise<void> {
    const db = await getDb();
    await db.put('syncCheckpoints', cp);
  },
  async listSyncCheckpoints(businessId: string): Promise<SyncCheckpoint[]> {
    const db = await getDb();
    return db.getAllFromIndex('syncCheckpoints', 'by-business', businessId);
  },

  // --- Conflict Records ---
  async listConflicts(businessId: string, includeResolved = false): Promise<ConflictRecord[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('conflicts', 'by-business', businessId);
    return rows
      .filter((c) => includeResolved || !c.resolvedAt)
      .sort((a, b) => b.detectedAt - a.detectedAt);
  },
  async putConflict(conflict: ConflictRecord): Promise<void> {
    const db = await getDb();
    await db.put('conflicts', conflict);
  },
  async resolveConflictRecord(conflictId: string, resolution: 'local' | 'remote'): Promise<ConflictRecord | undefined> {
    const db = await getDb();
    const existing = await db.get('conflicts', conflictId);
    if (!existing) return undefined;
    const updated: ConflictRecord = {
      ...existing,
      resolvedAt: Date.now(),
      resolution,
    };
    await db.put('conflicts', updated);
    return updated;
  },

  // --- Location Photos ---
  async getLocationPhoto(photoId: string): Promise<StoredLocationPhoto | undefined> {
    const db = await getDb();
    return db.get('locationPhotos', photoId);
  },
  async putLocationPhoto(photo: StoredLocationPhoto): Promise<void> {
    const db = await getDb();
    await db.put('locationPhotos', photo);
  },
  async putLocationPhotosBatch(rows: StoredLocationPhoto[]): Promise<void> {
    if (rows.length === 0) return;
    const db = await getDb();
    const tx = db.transaction('locationPhotos', 'readwrite');
    for (const r of rows) await tx.objectStore('locationPhotos').put(r);
    await tx.done;
  },
  async deleteLocationPhoto(photoId: string): Promise<void> {
    const db = await getDb();
    await db.delete('locationPhotos', photoId);
  },
  async listLocationPhotosByBusiness(businessId: string): Promise<StoredLocationPhoto[]> {
    const db = await getDb();
    return db.getAllFromIndex('locationPhotos', 'by-business', businessId);
  },

  // --- Pending Sync Lookup Helper ---
  async getPendingEntityKeys(businessId: string): Promise<Set<string>> {
    const items = await this.listSyncQueue(businessId);
    const set = new Set<string>();
    for (const item of items) {
      set.add(`${item.entityType}:${item.entityId}`);
    }
    return set;
  },

  // --- Inventory Movements Ledger ---
  async listInventoryMovements(businessId: string): Promise<InventoryMovement[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('inventoryMovements', 'by-business', businessId);
    return rows.sort((a, b) => b.timestamp - a.timestamp);
  },
  async listInventoryMovementsByProduct(productId: string): Promise<InventoryMovement[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('inventoryMovements', 'by-product', productId);
    return rows.sort((a, b) => b.timestamp - a.timestamp);
  },
  async putInventoryMovement(entry: InventoryMovement): Promise<void> {
    const db = await getDb();
    await db.put('inventoryMovements', entry);
  },
  async putInventoryMovementWithProductAtomic(entry: InventoryMovement, updatedProduct: Product): Promise<void> {
    const db = await getDb();
    const tx = db.transaction(['inventoryMovements', 'products'], 'readwrite');
    await tx.objectStore('inventoryMovements').put(entry);
    await tx.objectStore('products').put(updatedProduct);
    await tx.done;
  },
  async putInventoryMovementsBatch(rows: InventoryMovement[]): Promise<void> {
    if (rows.length === 0) return;
    const db = await getDb();
    const tx = db.transaction('inventoryMovements', 'readwrite');
    for (const r of rows) await tx.objectStore('inventoryMovements').put(r);
    await tx.done;
  },

  // --- Expenses ---
  async listExpenses(businessId: string): Promise<Expense[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('expenses', 'by-business', businessId);
    return rows.filter((r) => !r.deletedAt).sort((a, b) => b.expenseDate - a.expenseDate);
  },
  async putExpense(expense: Expense): Promise<void> {
    const db = await getDb();
    await db.put('expenses', expense);
  },
  async putExpensesBatch(rows: Expense[]): Promise<void> {
    if (rows.length === 0) return;
    const db = await getDb();
    const tx = db.transaction('expenses', 'readwrite');
    for (const r of rows) await tx.objectStore('expenses').put(r);
    await tx.done;
  },

  // --- CSV Imports History ---
  async listCsvImports(businessId: string): Promise<CsvImportRecord[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('csvImports', 'by-business', businessId);
    return rows.sort((a, b) => b.timestamp - a.timestamp);
  },
  async putCsvImport(record: CsvImportRecord): Promise<void> {
    const db = await getDb();
    await db.put('csvImports', record);
  },
  async putCsvImportsBatch(rows: CsvImportRecord[]): Promise<void> {
    if (rows.length === 0) return;
    const db = await getDb();
    const tx = db.transaction('csvImports', 'readwrite');
    for (const r of rows) await tx.objectStore('csvImports').put(r);
    await tx.done;
  },

  // --- Support Reports (local queue / history) ---
  async listSupportReports(): Promise<SupportReport[]> {
    const db = await getDb();
    const rows = await db.getAll('supportReports');
    return rows.sort((a, b) => b.createdAt - a.createdAt);
  },
  async putSupportReport(report: SupportReport): Promise<void> {
    const db = await getDb();
    await db.put('supportReports', report);
  },

  // --- Delivery Collections (append-only rider handover payment submissions) ---
  async listDeliveryCollections(businessId: string): Promise<DeliveryCollectionRecord[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('deliveryCollections', 'by-business', businessId);
    return rows.sort((a, b) => b.recordedAt - a.recordedAt);
  },
  async listDeliveryCollectionsByDelivery(deliveryId: string): Promise<DeliveryCollectionRecord[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('deliveryCollections', 'by-delivery', deliveryId);
    return rows.sort((a, b) => a.recordedAt - b.recordedAt);
  },
  async putDeliveryCollectionsBatch(rows: DeliveryCollectionRecord[]): Promise<void> {
    if (rows.length === 0) return;
    const db = await getDb();
    const tx = db.transaction('deliveryCollections', 'readwrite');
    for (const r of rows) await tx.objectStore('deliveryCollections').put(r);
    await tx.done;
  },
  /**
   * Atomically converts a fulfilled order into a single Sale record, optionally updating
   * delivery reconciliation state, inventory movements/products, and customer balance
   * (ONLY for newly applied payments — never double-adding debt on conversion!).
   */
  async convertOrderToSaleLocalAtomic(input: {
    order: Order;
    sale: Sale;
    delivery?: Delivery | null;
    collectionsToMarkReconciled?: DeliveryCollectionRecord[];
    customerBalanceDeltaMinor?: number;
    movements?: InventoryMovement[];
    updatedProducts?: Product[];
  }): Promise<Customer | undefined> {
    const db = await getDb();
    const tx = db.transaction(
      ['orders', 'sales', 'deliveries', 'deliveryCollections', 'customers', 'inventoryMovements', 'products'],
      'readwrite'
    );
    await tx.objectStore('orders').put(input.order);
    await tx.objectStore('sales').put(input.sale);
    if (input.delivery) {
      await tx.objectStore('deliveries').put(input.delivery);
    }
    if (input.collectionsToMarkReconciled && input.collectionsToMarkReconciled.length > 0) {
      for (const col of input.collectionsToMarkReconciled) {
        await tx.objectStore('deliveryCollections').put(col);
      }
    }
    if (input.movements && input.movements.length > 0) {
      for (const mv of input.movements) {
        await tx.objectStore('inventoryMovements').put(mv);
      }
    }
    if (input.updatedProducts && input.updatedProducts.length > 0) {
      for (const prod of input.updatedProducts) {
        await tx.objectStore('products').put(prod);
      }
    }
    let updatedCustomer: Customer | undefined;
    const delta = input.customerBalanceDeltaMinor || 0;
    if (input.order.customerId && delta !== 0) {
      const existing = await tx.objectStore('customers').get(input.order.customerId);
      if (existing) {
        updatedCustomer = {
          ...existing,
          outstandingBalanceMinor: Math.max(0, existing.outstandingBalanceMinor + delta),
          updatedAt: Date.now(),
          version: (existing.version || 1) + 1,
        };
        await tx.objectStore('customers').put(updatedCustomer);
      }
    }
    await tx.done;
    return updatedCustomer;
  },
  /**
   * Atomically persists rider delivery completion + append-only deliveryCollections locally
   * so offline submissions are never lost and remain ready to sync.
   */
  async putDeliveryWithCollectionsAtomic(
    delivery: Delivery,
    collections: DeliveryCollectionRecord[]
  ): Promise<void> {
    const db = await getDb();
    const tx = db.transaction(['deliveries', 'deliveryCollections'], 'readwrite');
    await tx.objectStore('deliveries').put(delivery);
    for (const col of collections) {
      await tx.objectStore('deliveryCollections').put(col);
    }
    await tx.done;
  },

  // --- External Rider Delivery Offers ---
  async listExternalOffersByBusiness(businessId: string): Promise<ExternalDeliveryOffer[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('externalOffers', 'by-business', businessId);
    return rows.sort((a, b) => b.createdAt - a.createdAt);
  },
  async listExternalOffersByDelivery(deliveryId: string): Promise<ExternalDeliveryOffer[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('externalOffers', 'by-delivery', deliveryId);
    return rows.sort((a, b) => b.createdAt - a.createdAt);
  },
  async listExternalOffersForRider(riderUid: string): Promise<ExternalDeliveryOffer[]> {
    const db = await getDb();
    const rows = await db.getAllFromIndex('externalOffers', 'by-rider', riderUid);
    return rows.sort((a, b) => b.createdAt - a.createdAt);
  },
  async putExternalOffer(offer: ExternalDeliveryOffer): Promise<void> {
    const db = await getDb();
    await db.put('externalOffers', offer);
  },
  async putExternalOffersBatch(rows: ExternalDeliveryOffer[]): Promise<void> {
    if (rows.length === 0) return;
    const db = await getDb();
    const tx = db.transaction('externalOffers', 'readwrite');
    for (const r of rows) await tx.objectStore('externalOffers').put(r);
    await tx.done;
  },

  // --- Offline Database Storage Report ---
  async getStorageCounts(businessId: string): Promise<{
    customers: number;
    locationHistory: number;
    products: number;
    inventoryMovements: number;
    sales: number;
    orders: number;
    expenses: number;
    csvImports: number;
    deliveries: number;
    members: number;
    invitations: number;
    riderAvailability: number;
    assignmentHistory: number;
    communicationLogs: number;
  }> {
    const db = await getDb();
    const tx = db.transaction(
      [
        'customers',
        'locationHistory',
        'products',
        'inventoryMovements',
        'sales',
        'orders',
        'expenses',
        'csvImports',
        'deliveries',
        'teamMembers',
        'teamInvitations',
        'riderAvailabilities',
        'assignmentHistory',
        'communicationLogs',
      ],
      'readonly'
    );

    const countAll = (
      storeName:
        | 'locationHistory'
        | 'inventoryMovements'
        | 'csvImports'
        | 'teamInvitations'
        | 'riderAvailabilities'
        | 'assignmentHistory'
        | 'communicationLogs'
    ) => tx.objectStore(storeName).index('by-business').count(businessId);

    const countActive = async (
      storeName:
        | 'customers'
        | 'products'
        | 'sales'
        | 'orders'
        | 'expenses'
        | 'deliveries'
        | 'teamMembers',
      isRemoved: (row: { deletedAt?: number | null; removedAt?: number | null }) => boolean
    ): Promise<number> => {
      let active = 0;
      let cursor = await tx.objectStore(storeName).index('by-business').openCursor(businessId);
      while (cursor) {
        if (!isRemoved(cursor.value)) active++;
        cursor = await cursor.continue();
      }
      return active;
    };

    const notSoftDeleted = (r: { deletedAt?: number | null }) => Boolean(r.deletedAt);
    const notRemovedMember = (m: { removedAt?: number | null }) => Boolean(m.removedAt);

    const [
      customers,
      locationHistory,
      products,
      inventoryMovements,
      sales,
      orders,
      expenses,
      csvImports,
      deliveries,
      members,
      invitations,
      riderAvailability,
      assignmentHistory,
      communicationLogs,
    ] = await Promise.all([
      countActive('customers', notSoftDeleted),
      countAll('locationHistory'),
      countActive('products', notSoftDeleted),
      countAll('inventoryMovements'),
      countActive('sales', notSoftDeleted),
      countActive('orders', notSoftDeleted),
      countActive('expenses', notSoftDeleted),
      countAll('csvImports'),
      countActive('deliveries', notSoftDeleted),
      countActive('teamMembers', notRemovedMember),
      countAll('teamInvitations'),
      countAll('riderAvailabilities'),
      countAll('assignmentHistory'),
      countAll('communicationLogs'),
    ]);
    await tx.done;

    return {
      customers,
      locationHistory,
      products,
      inventoryMovements,
      sales,
      orders,
      expenses,
      csvImports,
      deliveries,
      members,
      invitations,
      riderAvailability,
      assignmentHistory,
      communicationLogs,
    };
  },
};
