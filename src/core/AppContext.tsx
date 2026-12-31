import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  GoogleAuthProvider,
  linkWithPopup,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  acceptInvitationAtomic,
  completeRiderOnboarding,
  createBusinessWithOwner,
  deactivateDevicePushToken,
  emitBusinessNotificationEvent,
  expireDispatchIfOpen,
  fetchBusiness,
  fetchPendingInvitationsForEmail,
  fetchUserMemberships,
  reconcileDeliveryToOrderAndSaleAtomic,
  registerDevicePushToken,
  rejectInvitation,
  saveUserNotificationPreferences,
  sendRiderHeartbeat,
  submitRiderDeliveryCompletionWithCollection,
  updateRiderAvailabilityState,
  upsertUserProfile,
} from './cloudService';
import {
  clearNativeTokenOnLogout,
  clearPendingLogoutDeviceCleanup,
  getNativeFcmToken,
  getOrCreatePushDeviceId,
  getPendingLogoutDeviceCleanup,
  isNativeAndroidNotificationHost,
  markPendingLogoutDeviceCleanup,
  normalizeNotificationPreferences,
  refreshNativeFcmToken,
  syncNotificationPreferencesToHost,
} from './notifications';
import { applyHistoricalCostAdjustment } from './financials';
import {
  applyPaymentRecordIdempotent,
  buildConvertedSaleFromOrder,
  computeCustomerBalanceDeltaForOrderCancel,
  deliveryCollectionToPaymentRecord,
  fulfilOrderBeforeSaleConversion,
  getDeterministicSaleIdForOrder,
  mergeDeliveryStateForReconciliation,
} from './orderConversion';
import { auth, db, googleProvider, handleFirestoreError, OperationType, testConnection } from './firebase';
import { localDb } from './localDb';
import {
  buildOfflineDatabaseStatus,
  ensureOfflineBusinessDatabase,
} from './offlineSyncManager';
import {
  buildCustomerPhotoReference,
  deleteLocationPhotoFromCloudBestEffort,
  toFirestoreFriendlyPhotoError,
  uploadLocationPhotoToCloud,
  validateStoredLocationPhoto,
  withTimeout,
} from './photoStorage';
import {
  enqueueBusinessSync,
  enqueueOrderAndLinkedDeliverySync,
  getFirestoreErrorCode,
  queueMigratedRecords,
  removePendingSyncForEntity,
  resolveConflictAndApply,
  subscribeSyncHealth,
  triggerSilentSync,
  type SyncHealth,
} from './syncEngine';
import {
  buildUnrecoverableOrderErrorMessage,
  validateOrderMatchesDelivery,
} from './orderRecovery';
import {
  getRiderAvailabilityId,
  normalizeStaffPermissions,
  OWNER_PERMISSIONS,
  type AppBootState,
  type AppSettings,
  type Business,
  type BusinessInvitation,
  type BusinessMembership,
  type BusinessProfile,
  type ConflictRecord,
  type CsvImportRecord,
  type Customer,
  type CustomerLocationHistory,
  type CustomerLocationPhoto,
  type Delivery,
  type DeliveryCollectionOutcome,
  type DeliveryCollectionRecord,
  type DeliveryCommunicationLog,
  type DeliveryDispatch,
  type DeliveryOutcome,
  type DepotLocation,
  type Expense,
  type InventoryMovement,
  type OfflineDatabaseStatus,
  type OperationalNotification,
  type Order,
  type PaymentMethod,
  type PaymentRecord,
  type Product,
  type RiderAvailability,
  type RiderAvailabilityState,
  type Sale,
  type StaffPermissions,
  type StoredLocationPhoto,
  type SupportReport,
} from './types';
import {
  applyTextSize,
  applyThemeMode,
  getStoredTextSize,
  getStoredThemeMode,
  subscribeSystemThemeChange,
} from './theme';
import { useOnlineStatus } from './usePWAInstall';
import { generateId } from './validation';
import { markPosSessionLocked } from './posSecurity/posAccessService';
import {
  buildPosRecoveryState,
  canTriggerForcedLogout,
  clearPosRecoveryState,
  extractGoogleProvider,
  getRecoveryCooldownRemainingMs,
  hasLinkedGoogleProvider,
  loadLinkedGoogleIdentity,
  loadPosRecoveryState,
  mapFirebaseRecoveryAuthError,
  recordFailedRecoveryAttempt,
  revalidateRecoveredMembership,
  saveLinkedGoogleIdentity,
  savePosRecoveryState,
  validateRecoveryIdentity,
  type PosRecoveryReason,
  type PosRecoveryState,
} from './posSecurity/posRecovery';

import { markStartup, recordCoreStartupMeasures } from './startupMetrics';
import {
  appNavigationManager,
  type NavigationSnapshot,
  type SectionId,
} from './navigation/hierarchicalNavigation';

export type PrimaryTab = SectionId;

export interface SaveCustomerOptions {
  previousPhoto?: CustomerLocationPhoto | null;
  waitForCloudUpload?: boolean;
  allowOfflineQueueOnFailure?: boolean;
}

export interface SaveCustomerResult {
  customer: Customer;
  photoStatus: 'none' | 'uploaded' | 'pending_sync' | 'preserved';
}

interface AppContextValue {
  bootState: AppBootState;
  bootError: string | null;
  isOnline: boolean;
  user: User | null;
  activeBusiness: Business | null;
  activeMembership: BusinessMembership | null;
  memberships: BusinessMembership[];
  pendingInvitations: BusinessInvitation[];
  permissions: StaffPermissions;
  isOwner: boolean;
  isRider: boolean;
  isStaff: boolean;
  activeTab: PrimaryTab;
  setActiveTab: (tab: PrimaryTab) => void;
  navSnapshot: NavigationSnapshot;
  workspaceId: string; // activeBusiness.id when authenticated with business, else 'local'

  // Operational records (local-first reactive mirror)
  customers: Customer[];
  products: Product[];
  inventoryMovements: InventoryMovement[];
  sales: Sale[];
  orders: Order[];
  expenses: Expense[];
  csvImports: CsvImportRecord[];
  deliveries: Delivery[];
  deliveryCollections: DeliveryCollectionRecord[];
  businessProfile: BusinessProfile | null;
  depotLocation: DepotLocation | null;
  teamMembers: BusinessMembership[];
  teamInvitations: BusinessInvitation[];
  riderAvailabilities: RiderAvailability[];
  openDispatches: DeliveryDispatch[];
  notifications: OperationalNotification[];
  settings: AppSettings | null;
  syncHealth: SyncHealth;
  offlineDbStatus: OfflineDatabaseStatus | null;
  conflicts: ConflictRecord[];
  isOfflineSessionRestored: boolean;
  cachedUserDisplay: { uid: string; email: string; displayName: string; photoURL?: string } | null;

  // Auth & onboarding actions
  authLoading: boolean;
  authError: string | null;
  clearAuthError: () => void;
  signInWithGoogle: () => Promise<void>;
  signOutUser: () => Promise<void>;
  createBusiness: (input: {
    name: string;
    category: string;
    phone: string;
    email: string;
    country: string;
    county: string;
    town: string;
    neighbourhood: string;
    physicalAddress: string;
    description?: string;
  }) => Promise<void>;
  acceptInvitation: (inv: BusinessInvitation, options?: string | { rawToken?: string; rawCode?: string }) => Promise<void>;
  declineInvitation: (inv: BusinessInvitation) => Promise<void>;
  selectBusiness: (businessId: string) => Promise<void>;
  finishRiderOnboarding: (initialState: RiderAvailabilityState, phone: string) => Promise<void>;
  setMyRiderAvailability: (state: RiderAvailabilityState) => Promise<void>;

  // Auth invitation prompt state (Scenarios A/B/C)
  authInviteOpen: boolean;
  authInviteCustomerName: string | undefined;
  dismissAuthInvite: () => void;

  // Local data migration confirmation modal (for users joining an existing business)
  pendingMigrationCount: number;
  confirmLocalMigrationToActiveBusiness: () => Promise<void>;
  skipLocalMigrationKeepLocal: () => Promise<void>;

  // CRUD actions (always save locally first, then silently queue remote sync if authenticated business)
  saveCustomer: (
    customer: Customer,
    locationHistoryEntry?: CustomerLocationHistory,
    options?: SaveCustomerOptions
  ) => Promise<SaveCustomerResult>;
  removeCustomer: (customerId: string) => Promise<void>;
  getCustomerHistory: (customerId: string) => Promise<CustomerLocationHistory[]>;
  saveProduct: (product: Product) => Promise<void>;
  recordInventoryMovement: (movement: InventoryMovement, updatedProduct: Product) => Promise<void>;
  saveSale: (sale: Sale, customerBalanceDeltaMinor?: number) => Promise<void>;
  recordPosSale: (
    sale: Sale,
    customerBalanceDeltaMinor: number,
    movements: InventoryMovement[],
    updatedProducts: Product[]
  ) => Promise<void>;
  saveOrder: (order: Order, customerBalanceDeltaMinor?: number) => Promise<void>;
  saveOrderWithDelivery: (
    order: Order,
    delivery: Delivery,
    customerBalanceDeltaMinor?: number
  ) => Promise<{ order: Order; delivery: Delivery }>;
  verifyOrRejectOrderPayment: (input: {
    orderId: string;
    paymentId: string;
    decision: 'verify' | 'reject';
    reason?: string;
  }) => Promise<{ order: Order; delivery: Delivery | null }>;
  recordExternalRiderFeeExpense: (input: {
    delivery: Delivery;
    feeMinor: number;
    method: PaymentMethod;
    reference?: string;
  }) => Promise<{ expense: Expense; delivery: Delivery }>;
  convertOrderToSale: (
    orderId: string,
    options?: { deductInventory?: boolean; markFulfilledNow?: boolean; delivery?: Delivery | null }
  ) => Promise<{ order: Order; sale: Sale; alreadyConverted: boolean }>;
  recordOrderPayment: (
    orderId: string,
    record: PaymentRecord
  ) => Promise<{ order: Order; applied: boolean; alreadyApplied: boolean; overpaymentMinor: number }>;
  recordSalePayment: (
    saleId: string,
    record: PaymentRecord
  ) => Promise<{ sale: Sale; applied: boolean; alreadyApplied: boolean; overpaymentMinor: number }>;
  adjustSaleHistoricalCost: (
    saleId: string,
    lineItemId: string,
    newUnitCostMinor: number,
    reason: string
  ) => Promise<Sale>;
  cancelOrder: (orderId: string, reason?: string) => Promise<Order>;
  reconcileDeliveryToOrderAndSale: (
    deliveryId: string,
    options?: { deductInventory?: boolean; deliveryOverride?: Delivery | null }
  ) => Promise<{
    order: Order;
    sale: Sale;
    delivery: Delivery;
    alreadyConverted: boolean;
    orderRecoveredFromLocal?: boolean;
  }>;
  submitRiderDeliveryHandover: (input: {
    delivery: Delivery;
    deliveryOutcome: DeliveryOutcome;
    collectionOutcome: DeliveryCollectionOutcome;
    collections: DeliveryCollectionRecord[];
    recipientConfirmationName: string;
    completionNotes: string;
    handoverConfirmedAt: number;
  }) => Promise<{ updatedDelivery: Delivery; synced: boolean }>;
  saveExpense: (expense: Expense) => Promise<void>;
  saveCsvImportRecord: (record: CsvImportRecord) => Promise<void>;
  saveSupportReport: (report: SupportReport) => Promise<void>;
  saveDelivery: (delivery: Delivery) => Promise<void>;
  persistDeliveryLocally: (delivery: Delivery) => Promise<void>;
  saveBusinessProfile: (profile: BusinessProfile) => Promise<void>;
  saveDepotLocation: (depot: DepotLocation) => Promise<void>;
  updateSettings: (partial: Partial<AppSettings>) => Promise<void>;
  markNotificationRead: (id: string) => Promise<void>;
  refreshLocalRecords: (bizId?: string) => Promise<void>;
  triggerOpenAuthInvite: (reasonCustomerName?: string) => void;
  setBusinessDispatchExpiryLocal: (seconds: number) => void;
  resolveConflict: (conflictId: string, choice: 'local' | 'remote') => Promise<void>;
  refreshOfflineDbStatus: () => Promise<void>;
  recordCommunicationLog: (entry: Omit<DeliveryCommunicationLog, 'id' | 'businessId' | 'timestamp'>) => Promise<DeliveryCommunicationLog>;
  getDeliveryCommunications: (deliveryId: string) => Promise<DeliveryCommunicationLog[]>;
  posLockActive: boolean;
  setPosLockActive: (locked: boolean) => void;
  posRecoveryState: PosRecoveryState | null;
  posRecoveryBusy: boolean;
  posRecoveryError: string | null;
  posReverifyRequiredBusinessId: string | null;
  clearPosReverifyRequired: (businessId: string) => void;
  hasLinkedGoogleAccount: boolean;
  triggerPosSecurityEscalation: (params: {
    businessId: string;
    failedAttempts: number;
    reason: PosRecoveryReason;
    cooldownUntilMs?: number;
  }) => Promise<boolean>;
  completeGoogleRecovery: () => Promise<boolean>;
  linkGoogleAccountForPosSecurity: () => Promise<{ ok: boolean; message: string }>;
  pushRegistrationState: {
    active: boolean;
    lastRegisteredAt: number | null;
    lastError: string | null;
  };
}

const AppContext = createContext<AppContextValue | null>(null);

export const useApp = (): AppContextValue => {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
};

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const isOnline = useOnlineStatus();
  const [bootState, setBootState] = useState<AppBootState>('initializing');
  const [bootError, setBootError] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [memberships, setMemberships] = useState<BusinessMembership[]>([]);
  const [pendingInvitations, setPendingInvitations] = useState<BusinessInvitation[]>([]);
  const [activeBusiness, setActiveBusiness] = useState<Business | null>(null);
  const [activeMembership, setActiveMembership] = useState<BusinessMembership | null>(null);
  const [navSnapshot, setNavSnapshot] = useState<NavigationSnapshot>(() =>
    appNavigationManager.getSnapshot()
  );
  const activeTab: PrimaryTab = navSnapshot.activeSection;
  const setActiveTab = useCallback((tab: PrimaryTab) => {
    appNavigationManager.switchSection(tab);
  }, []);
  const [posLockActive, setPosLockActive] = useState(false);
  const [posRecoveryState, setPosRecoveryState] = useState<PosRecoveryState | null>(() =>
    loadPosRecoveryState()
  );
  const posRecoveryStateRef = useRef<PosRecoveryState | null>(posRecoveryState);
  const recoveryCompletingRef = useRef(false);
  const [posRecoveryBusy, setPosRecoveryBusy] = useState(false);
  const [posRecoveryError, setPosRecoveryError] = useState<string | null>(null);
  const [posReverifyRequiredBusinessId, setPosReverifyRequiredBusinessId] = useState<string | null>(
    null
  );

  useEffect(() => {
    posRecoveryStateRef.current = posRecoveryState;
  }, [posRecoveryState]);

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [inventoryMovements, setInventoryMovements] = useState<InventoryMovement[]>([]);
  const [sales, setSales] = useState<Sale[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [csvImports, setCsvImports] = useState<CsvImportRecord[]>([]);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [deliveryCollections, setDeliveryCollections] = useState<DeliveryCollectionRecord[]>([]);
  const [businessProfile, setBusinessProfile] = useState<BusinessProfile | null>(null);
  const [depotLocation, setDepotLocation] = useState<DepotLocation | null>(null);
  const [teamMembers, setTeamMembers] = useState<BusinessMembership[]>([]);
  const [teamInvitations, setTeamInvitations] = useState<BusinessInvitation[]>([]);
  const [riderAvailabilities, setRiderAvailabilities] = useState<RiderAvailability[]>([]);
  const [openDispatches, setOpenDispatches] = useState<DeliveryDispatch[]>([]);
  const [notifications, setNotifications] = useState<OperationalNotification[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [syncHealth, setSyncHealth] = useState<SyncHealth>({
    pendingCount: 0,
    unresolvedError: null,
    lastAttemptAt: null,
  });
  const [offlineDbStatus, setOfflineDbStatus] = useState<OfflineDatabaseStatus | null>(null);
  const [conflicts, setConflicts] = useState<ConflictRecord[]>([]);
  const [isOfflineSessionRestored, setIsOfflineSessionRestored] = useState(false);
  const [cachedUserDisplay, setCachedUserDisplay] = useState<{
    uid: string;
    email: string;
    displayName: string;
    photoURL?: string;
  } | null>(null);

  const [authInviteOpen, setAuthInviteOpen] = useState(false);
  const [authInviteCustomerName, setAuthInviteCustomerName] = useState<string | undefined>(undefined);
  const [pendingMigrationCount, setPendingMigrationCount] = useState(0);
  const [pushRegistrationState, setPushRegistrationState] = useState<{
    active: boolean;
    lastRegisteredAt: number | null;
    lastError: string | null;
  }>({ active: false, lastRegisteredAt: null, lastError: null });

  const prevOnlineRef = useRef<boolean>(isOnline);
  const bootCompleteRef = useRef(false);
  const bootAttemptRef = useRef(0);
  const bgSyncInFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const activeBusinessIdRef = useRef<string | null>(activeBusiness?.id || null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    activeBusinessIdRef.current = activeBusiness?.id || null;
  }, [activeBusiness?.id]);

  const workspaceId = activeBusiness?.id || 'local';
  const isOwner = activeMembership?.role === 'owner';
  const isRider = activeMembership?.role === 'rider';
  const isStaff = activeMembership?.role === 'staff';

  // Local unauthenticated users get full pin/customer/local business tools without Guest branding
  const permissions: StaffPermissions = activeMembership
    ? normalizeStaffPermissions(activeMembership.permissions, activeMembership.role)
    : OWNER_PERMISSIONS;

  // Subscribe to centralized hierarchical navigation state updates
  useEffect(() => {
    return appNavigationManager.subscribe(() => {
      setNavSnapshot(appNavigationManager.getSnapshot());
    });
  }, []);

  // Isolate navigation stacks strictly per workspaceId and enforce role/permission roots
  useEffect(() => {
    const allowed: SectionId[] = isRider
      ? ['deliveries', 'account']
      : (() => {
          const list: SectionId[] = ['home', 'customers', 'deliveries'];
          if (
            permissions.canManageSales ||
            permissions.canManageOrders ||
            permissions.canManageProducts ||
            permissions.canUsePos ||
            permissions.canManageInventory ||
            permissions.canManageExpenses ||
            permissions.canImportCsv ||
            permissions.canViewFinancialReports
          ) {
            list.push('sales');
          }
          list.push('account');
          return list;
        })();
    const rootSection: SectionId = isRider ? 'deliveries' : 'home';
    appNavigationManager.setWorkspace(workspaceId, { allowedSections: allowed, rootSection });
  }, [
    workspaceId,
    isRider,
    permissions.canManageSales,
    permissions.canManageOrders,
    permissions.canManageProducts,
    permissions.canUsePos,
    permissions.canManageInventory,
    permissions.canManageExpenses,
    permissions.canImportCsv,
    permissions.canViewFinancialReports,
  ]);

  const refreshLocalRecords = useCallback(
    async (targetBizId?: string) => {
      const bizId = targetBizId || activeBusiness?.id || 'local';
      const [c, p, im, s, o, ex, csv, d, dcol, bp, depot, st, tm, ti, ra, cf, dbStatus] = await Promise.all([
        localDb.listCustomers(bizId),
        localDb.listProducts(bizId),
        localDb.listInventoryMovements(bizId),
        localDb.listSales(bizId),
        localDb.listOrders(bizId),
        localDb.listExpenses(bizId),
        localDb.listCsvImports(bizId),
        localDb.listDeliveries(bizId),
        localDb.listDeliveryCollections(bizId),
        localDb.getBusinessProfile(bizId),
        localDb.getDepotLocation(bizId),
        localDb.getSettings(),
        bizId !== 'local' ? localDb.listTeamMembers(bizId) : Promise.resolve([]),
        bizId !== 'local' ? localDb.listTeamInvitations(bizId) : Promise.resolve([]),
        bizId !== 'local' ? localDb.listRiderAvailabilities(bizId) : Promise.resolve([]),
        bizId !== 'local' ? localDb.listConflicts(bizId, false) : Promise.resolve([]),
        bizId !== 'local' ? buildOfflineDatabaseStatus(bizId) : Promise.resolve(null),
      ]);
      setCustomers(c);
      setProducts(p);
      setInventoryMovements(im);
      setSales(s);
      setOrders(o);
      setExpenses(ex);
      setCsvImports(csv);
      setDeliveries(d);
      setDeliveryCollections(dcol);
      setBusinessProfile(bp || null);
      setDepotLocation(depot || null);
      setSettings(st);
      if (bizId !== 'local') {
        setTeamMembers(tm.map((m) => ({ ...m, permissions: normalizeStaffPermissions(m.permissions, m.role) })));
        setTeamInvitations(ti);
        setRiderAvailabilities(ra);
        setConflicts(cf);
        setOfflineDbStatus(dbStatus);
      } else {
        setConflicts([]);
        setOfflineDbStatus(null);
      }
    },
    [activeBusiness?.id]
  );

  // Sync health listener
  useEffect(() => {
    return subscribeSyncHealth(setSyncHealth);
  }, []);

  // Theme mode synchronization (Light / Dark / System Default)
  useEffect(() => {
    const mode = settings?.theme || getStoredThemeMode();
    applyThemeMode(mode);
    if (mode !== 'system') return;
    return subscribeSystemThemeChange(() => {
      applyThemeMode('system');
    });
  }, [settings?.theme]);

  // Adaptive typography scale synchronization (Small / Default / Large / Extra Large)
  useEffect(() => {
    const preset = settings?.textSize || getStoredTextSize();
    applyTextSize(preset);
  }, [settings?.textSize]);

  const runCoordinatedSync = useCallback(
    async (
      bizId: string,
      role: BusinessMembership['role'],
      uid: string,
      options?: {
        incrementalOnly?: boolean;
        isCancelled?: () => boolean;
        recordBootMark?: boolean;
      }
    ): Promise<void> => {
      if (!bizId || bizId === 'local' || !uid) return;
      if (!navigator.onLine || !auth.currentUser || auth.currentUser.uid !== uid) return;
      if (bgSyncInFlightRef.current || options?.isCancelled?.()) return;

      bgSyncInFlightRef.current = true;
      try {
        // Strictly finish pending local uploads (coalesced across concurrent callers) BEFORE downloading
        try {
          await triggerSilentSync(bizId);
        } catch {
          // Outbox stays persisted in IndexedDB; download still protects pending entity keys
        }

        if (
          options?.isCancelled?.() ||
          !mountedRef.current ||
          !navigator.onLine ||
          !auth.currentUser ||
          auth.currentUser.uid !== uid ||
          activeBusinessIdRef.current !== bizId
        ) {
          return;
        }

        await ensureOfflineBusinessDatabase(bizId, role, uid, {
          incrementalOnly: options?.incrementalOnly,
          onProgress: (status) => {
            if (!options?.isCancelled?.() && mountedRef.current && activeBusinessIdRef.current === bizId) {
              setOfflineDbStatus(status);
            }
          },
        });

        if (options?.isCancelled?.() || !mountedRef.current) return;
        if (options?.recordBootMark) {
          markStartup('background_sync_done');
          recordCoreStartupMeasures();
        }
        if (activeBusinessIdRef.current !== bizId) return;
        await refreshLocalRecords(bizId);
      } catch {
        if (options?.recordBootMark && !options?.isCancelled?.() && mountedRef.current) {
          markStartup('background_sync_done');
        }
      } finally {
        bgSyncInFlightRef.current = false;
      }
    },
    [refreshLocalRecords]
  );

  // Track offline -> online transition for Scenario C (DO NOT interrupt immediately on reconnect)
  useEffect(() => {
    const wasOnline = prevOnlineRef.current;
    prevOnlineRef.current = isOnline;
    if (!isOnline) {
      void localDb.saveSettings({ wasOfflineBeforeOnline: true }).then(setSettings);
    } else if (!wasOnline && isOnline) {
      // Trigger sequential upload-then-incremental-download only for a verified Firebase user
      if (bootCompleteRef.current && user && activeBusiness?.id && activeMembership) {
        void runCoordinatedSync(activeBusiness.id, activeMembership.role, user.uid, {
          incrementalOnly: true,
        });
      }
    }
  }, [isOnline, user, activeBusiness?.id, activeMembership, runCoordinatedSync]);

  // App resume / focus trigger for silent sync + incremental pull
  // Ignores hidden visibility events and throttles rapid gallery-picker round-trips.
  useEffect(() => {
    let lastRefreshAt = 0;
    const onFocus = () => {
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      if (!bootCompleteRef.current || bgSyncInFlightRef.current) return;
      const now = Date.now();
      if (now - lastRefreshAt < 5_000) return;
      lastRefreshAt = now;
      if (user && activeBusiness?.id && activeMembership && navigator.onLine) {
        void runCoordinatedSync(activeBusiness.id, activeMembership.role, user.uid, {
          incrementalOnly: true,
        });
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [user, activeBusiness?.id, activeMembership, runCoordinatedSync]);

  // Rider presence heartbeat (every 60s when online and rider is active)
  useEffect(() => {
    if (!user || !activeBusiness?.id || !isRider || !isOnline) return;
    void sendRiderHeartbeat(activeBusiness.id, user.uid);
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void sendRiderHeartbeat(activeBusiness.id, user.uid);
      }
    }, 60_000);
    return () => window.clearInterval(id);
  }, [user, activeBusiness?.id, isRider, isOnline]);

  // Single authoritative Firebase Auth + Secure Progressive Boot State Machine
  useEffect(() => {
    let cancelled = false;
    void refreshLocalRecords('local').catch(() => {
      // Never wipe local data or block boot if IndexedDB fails to open
    });

    // Defer non-essential server connectivity probe until after initial usable screen renders
    const connProbeTimer = window.setTimeout(() => {
      if (!cancelled && (typeof navigator === 'undefined' || navigator.onLine)) {
        void testConnection();
      }
    }, 1500);

    const clearBusinessUiState = () => {
      activeBusinessIdRef.current = null;
      setMemberships([]);
      setPendingInvitations([]);
      setActiveBusiness(null);
      setActiveMembership(null);
      setTeamMembers([]);
      setTeamInvitations([]);
      setRiderAvailabilities([]);
      setOpenDispatches([]);
      setNotifications([]);
      setConflicts([]);
      setOfflineDbStatus(null);
    };

    const runBackgroundSyncOnce = (bizId: string, role: BusinessMembership['role'], uid: string) => {
      void runCoordinatedSync(bizId, role, uid, {
        isCancelled: () => cancelled,
        recordBootMark: true,
      });
    };

    // Helper: restore cached authenticated business session strictly from IndexedDB.
    // Requires a verified Firebase UID and validates active non-removed membership and
    // matching businessId to prevent any cross-user or cross-business leakage. Never erases records on error.
    const tryRestoreCachedSession = async (
      expectedUid: string
    ): Promise<{ restored: boolean; businessId?: string; role?: BusinessMembership['role'] }> => {
      try {
        const targetUid = expectedUid.trim();
        if (!targetUid) return { restored: false };
        const [cachedCtx, st] = await Promise.all([
          localDb.getSessionContext(),
          localDb.getSettings(),
        ]);

        const cachedMems = (await localDb.listCachedMembershipsByUid(targetUid)).filter(
          (m) =>
            m.uid === targetUid &&
            m.status === 'active' &&
            !m.removedAt &&
            typeof m.businessId === 'string' &&
            m.businessId.trim().length > 0
        );
        if (cachedMems.length === 0) return { restored: false };

        const preferredBizId =
          st.lastActiveBusinessId || (cachedCtx?.uid === targetUid ? cachedCtx.lastBusinessId : undefined);
        const preferred =
          cachedMems.find((m) => m.businessId === preferredBizId) || cachedMems[0];
        const rawCachedBiz = await localDb.getCachedBusiness(preferred.businessId);
        // Strict workspace isolation: ignore cachedBusiness if its id mismatches preferred.businessId
        const cachedBiz = rawCachedBiz && rawCachedBiz.id === preferred.businessId ? rawCachedBiz : undefined;
        if (cancelled) return { restored: true, businessId: preferred.businessId, role: preferred.role };

        if (cachedCtx && cachedCtx.uid === targetUid) {
          setCachedUserDisplay({
            uid: cachedCtx.uid,
            email: cachedCtx.email,
            displayName: cachedCtx.displayName,
            photoURL: cachedCtx.photoURL,
          });
        }
        activeBusinessIdRef.current = preferred.businessId;
        setMemberships(cachedMems);
        setActiveMembership({
          ...preferred,
          permissions: normalizeStaffPermissions(preferred.permissions, preferred.role),
        });
        setActiveBusiness(
          cachedBiz || {
            id: preferred.businessId,
            name: preferred.businessName,
            category: 'Business',
            ownerUid: preferred.role === 'owner' ? preferred.uid : '',
            currency: 'KES',
            country: 'Kenya',
            county: '',
            town: '',
            neighbourhood: '',
            physicalAddress: '',
            dispatchExpirySeconds: 60,
            createdAt: preferred.joinedAt,
            updatedAt: preferred.updatedAt,
          }
        );
        setIsOfflineSessionRestored(true);
        await refreshLocalRecords(preferred.businessId);
        markStartup('local_session_ready');
        if (preferred.role === 'rider' && !preferred.onboardingCompleted) {
          setBootState('rider_onboarding');
        } else {
          setBootState('authenticated');
          if (preferred.role === 'rider') {
            setActiveTab('deliveries');
          }
        }
        bootCompleteRef.current = true;
        return { restored: true, businessId: preferred.businessId, role: preferred.role };
      } catch (err) {
        console.warn('Cached session restore skipped:', err instanceof Error ? err.message : 'Storage unavailable');
        return { restored: false };
      }
    };

    const verifyAndReconcileRemote = async (
      firebaseUser: User,
      attemptSeq: number,
      alreadyRestoredBizId?: string
    ) => {
      const isStale = () => cancelled || attemptSeq !== bootAttemptRef.current;

      const [st] = await Promise.all([
        localDb.getSettings().catch(() => ({
          id: 'app_settings' as const,
          lastActiveBusinessId: undefined,
          localMigrationPromptedForBusinessIds: [] as string[],
        })),
        upsertUserProfile({
          uid: firebaseUser.uid,
          email: firebaseUser.email,
          displayName: firebaseUser.displayName,
          photoURL: firebaseUser.photoURL,
        }),
      ]);

      const [mems, invs] = await Promise.all([
        fetchUserMemberships(firebaseUser.uid),
        firebaseUser.email ? fetchPendingInvitationsForEmail(firebaseUser.email) : Promise.resolve([]),
      ]);

      if (isStale()) return;

      const activeMems = mems.filter(
        (m) => m.uid === firebaseUser.uid && m.status === 'active' && !m.removedAt
      );
      setMemberships(activeMems);
      setPendingInvitations(invs);
      // Evict revoked memberships from the cache store strictly (never touches user records)
      await localDb.reconcileCachedMembershipsForUid(firebaseUser.uid, activeMems).catch(() => undefined);

      if (activeMems.length === 0) {
        // Membership removed/revoked or first-time account: clear active business UI immediately
        setIsOfflineSessionRestored(false);
        clearBusinessUiState();
        await refreshLocalRecords('local').catch(() => undefined);
        markStartup('membership_verification_done');
        recordCoreStartupMeasures();
        setBootState('business_onboarding');
        bootCompleteRef.current = true;
        return;
      }

      const preferred =
        activeMems.find((m) => m.businessId === st.lastActiveBusinessId) || activeMems[0];
      const biz = await fetchBusiness(preferred.businessId);
      if (isStale()) return;

      const resolvedBiz: Business =
        biz && biz.id === preferred.businessId
          ? biz
          : {
              id: preferred.businessId,
              name: preferred.businessName,
              category: 'Business',
              ownerUid: preferred.role === 'owner' ? preferred.uid : '',
              currency: 'KES',
              country: 'Kenya',
              county: '',
              town: '',
              neighbourhood: '',
              physicalAddress: '',
              dispatchExpirySeconds: 60,
              createdAt: preferred.joinedAt,
              updatedAt: preferred.updatedAt,
            };

      await Promise.all([
        localDb.putCachedBusiness(resolvedBiz),
        localDb.saveSessionContext({
          id: 'active_session',
          uid: firebaseUser.uid,
          email: firebaseUser.email || '',
          displayName: firebaseUser.displayName || firebaseUser.email || '',
          photoURL: firebaseUser.photoURL || undefined,
          lastBusinessId: preferred.businessId,
          lastAuthenticatedAt: Date.now(),
        }),
        localDb.saveSettings({ lastActiveBusinessId: preferred.businessId }),
      ]).catch(() => undefined);

      if (isStale()) return;

      // Apply authoritative server role, permissions & business document immediately
      const normalizedPreferred: BusinessMembership = {
        ...preferred,
        permissions: normalizeStaffPermissions(preferred.permissions, preferred.role),
      };
      activeBusinessIdRef.current = resolvedBiz.id;
      setActiveMembership(normalizedPreferred);
      setActiveBusiness(resolvedBiz);
      setIsOfflineSessionRestored(false);

      // Snapshot linked Google identity strictly for future POS escalation verification
      const googleEntry = extractGoogleProvider(firebaseUser);
      if (googleEntry?.uid) {
        saveLinkedGoogleIdentity({
          firebaseUid: firebaseUser.uid,
          googleProviderUid: googleEntry.uid,
          email: googleEntry.email || firebaseUser.email || '',
          businessId: preferred.businessId,
          role: preferred.role,
          capturedAtMs: Date.now(),
        });
      }

      // Refresh local records whenever no matching cache was shown or business changed after revocation
      if (!alreadyRestoredBizId || alreadyRestoredBizId !== preferred.businessId) {
        await refreshLocalRecords(preferred.businessId).catch(() => undefined);
      }

      // Check if local unassigned records exist when entering an existing business
      const localCount = await localDb.countLocalUnassignedCustomers().catch(() => 0);
      const alreadyPrompted = (st.localMigrationPromptedForBusinessIds || []).includes(
        preferred.businessId
      );
      if (localCount > 0 && !alreadyPrompted && preferred.role !== 'rider') {
        setPendingMigrationCount(localCount);
      }

      markStartup('membership_verification_done');
      recordCoreStartupMeasures();

      if (preferred.role === 'rider' && !preferred.onboardingCompleted) {
        setBootState('rider_onboarding');
      } else {
        setBootState('authenticated');
        if (preferred.role === 'rider') {
          setActiveTab('deliveries');
        }
      }
      bootCompleteRef.current = true;

      // Upload pending local edits, then download full authorized DB into IndexedDB
      runBackgroundSyncOnce(preferred.businessId, preferred.role, firebaseUser.uid);
    };

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      const attemptSeq = ++bootAttemptRef.current;
      const isStale = () => cancelled || attemptSeq !== bootAttemptRef.current;

      markStartup('authentication_verified', { allowRepeat: true });

      try {
        // Mandatory Google recovery gate MUST take priority over any persisted browser/Firebase session
        const activeRecovery = posRecoveryStateRef.current || loadPosRecoveryState();
        if (activeRecovery?.active && !recoveryCompletingRef.current) {
          posRecoveryStateRef.current = activeRecovery;
          setPosRecoveryState(activeRecovery);
          setPosLockActive(true);
          setBootState('unauthenticated');
          bootCompleteRef.current = true;
          return;
        }
        if (recoveryCompletingRef.current) {
          return;
        }

        if (!firebaseUser) {
          // Never restore cached business sessions without a verified Firebase Auth user,
          // even when offline. Unauthenticated users stay in local-only mode with local records preserved.
          setUser(null);
          setCachedUserDisplay(null);
          setIsOfflineSessionRestored(false);
          clearBusinessUiState();
          await refreshLocalRecords('local').catch(() => undefined);
          markStartup('local_session_ready');
          setBootState('unauthenticated');
          if (appNavigationManager.getActiveSection() !== 'account') {
            appNavigationManager.switchSection('home');
          }
          bootCompleteRef.current = true;
          return;
        }

        setUser(firebaseUser);
        setCachedUserDisplay({
          uid: firebaseUser.uid,
          email: firebaseUser.email || '',
          displayName: firebaseUser.displayName || firebaseUser.email || '',
          photoURL: firebaseUser.photoURL || undefined,
        });

        // Fast offline path when Firebase Auth persisted a verified user locally while device is offline
        if (!navigator.onLine) {
          const offlineRestore = await tryRestoreCachedSession(firebaseUser.uid);
          if (offlineRestore.restored) return;
        }

        // Progressive startup: immediately restore matching local cache for this verified Firebase UID,
        // then reconcile authoritative memberships/permissions/revocations in the background.
        const quickRestore = await tryRestoreCachedSession(firebaseUser.uid);
        if (isStale()) return;

        if (!quickRestore.restored) {
          // First-time account or no cached session: verify remotely before showing protected UI
          setIsOfflineSessionRestored(false);
          setBootState('membership_verification');
          await verifyAndReconcileRemote(firebaseUser, attemptSeq);
          return;
        }

        // Non-blocking authoritative server verification & reconciliation
        void verifyAndReconcileRemote(firebaseUser, attemptSeq, quickRestore.businessId).catch(
          async (err) => {
            if (isStale()) return;
            const code = getFirestoreErrorCode(err);
            if (code === 'permission-denied' || code === 'unauthenticated') {
              // Revoke cached business access immediately without deleting user business records
              await localDb.reconcileCachedMembershipsForUid(firebaseUser.uid, []).catch(() => undefined);
              if (isStale()) return;
              setIsOfflineSessionRestored(false);
              clearBusinessUiState();
              await refreshLocalRecords('local').catch(() => undefined);
              setBootError(
                code === 'unauthenticated'
                  ? 'Your session expired. Please sign in again to access your business.'
                  : 'Your access to this business could not be verified or was revoked.'
              );
              setBootState(code === 'unauthenticated' ? 'unauthenticated' : 'business_onboarding');
              bootCompleteRef.current = true;
              markStartup('membership_verification_done');
              recordCoreStartupMeasures();
              return;
            }
            console.warn(
              'Background membership verification deferred:',
              err instanceof Error ? err.message : 'Network unavailable'
            );
            // Keep locally restored workspace accessible while offline/degraded; never wipe local records
            markStartup('membership_verification_done');
            recordCoreStartupMeasures();
          }
        );
      } catch (err) {
        if (isStale()) return;
        console.error('Boot error:', err);
        const code = getFirestoreErrorCode(err);
        // Never restore cached business access on auth/permission revocation errors
        if (code !== 'permission-denied' && code !== 'unauthenticated' && auth.currentUser?.uid) {
          const fallback = await tryRestoreCachedSession(auth.currentUser.uid);
          if (fallback.restored) {
            setBootError(null);
            return;
          }
        }
        clearBusinessUiState();
        await refreshLocalRecords('local').catch(() => undefined);
        setBootError(
          code === 'unavailable'
            ? 'You appear to be offline. Connect to the internet to verify your account.'
            : err instanceof Error
              ? err.message
              : 'Unable to verify account status.'
        );
        setBootState('unauthenticated');
        bootCompleteRef.current = true;
      }
    });

    return () => {
      cancelled = true;
      window.clearTimeout(connProbeTimer);
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cross-device real-time Firestore listeners (strictly gated on auth + activeBusiness)
  useEffect(() => {
    const bizId = activeBusiness?.id;
    const uid = user?.uid;
    if (!bizId || !uid || bootState !== 'authenticated') return;

    const unsubs: (() => void)[] = [];

    // Customers listener (protects pending local edits & preserves all offline-downloaded rows)
    if (!isRider) {
      unsubs.push(
        onSnapshot(
          query(collection(db, `businesses/${bizId}/customers`), limit(400)),
          async (snap) => {
            const pending = await localDb.getPendingEntityKeys(bizId);
            const batch: Customer[] = [];
            snap.forEach((docSnap) => {
              const data = docSnap.data() as Customer;
              if (!pending.has(`customers:${data.id}`)) {
                batch.push(data);
              }
            });
            await localDb.putCustomersBatch(batch);
            const allLocal = await localDb.listCustomers(bizId);
            setCustomers(allLocal);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, `businesses/${bizId}/customers`, false)
        )
      );

      // Products listener
      unsubs.push(
        onSnapshot(
          query(collection(db, `businesses/${bizId}/products`), limit(400)),
          async (snap) => {
            const pending = await localDb.getPendingEntityKeys(bizId);
            const batch: Product[] = [];
            snap.forEach((d) => {
              const data = d.data() as Product;
              if (!pending.has(`products:${data.id}`)) batch.push(data);
            });
            await localDb.putProductsBatch(batch);
            const allLocal = await localDb.listProducts(bizId);
            setProducts(allLocal);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, `businesses/${bizId}/products`, false)
        )
      );

      // Sales listener
      unsubs.push(
        onSnapshot(
          query(collection(db, `businesses/${bizId}/sales`), limit(300)),
          async (snap) => {
            const pending = await localDb.getPendingEntityKeys(bizId);
            const batch: Sale[] = [];
            snap.forEach((d) => {
              const data = d.data() as Sale;
              if (!pending.has(`sales:${data.id}`)) batch.push(data);
            });
            await localDb.putSalesBatch(batch);
            const allLocal = await localDb.listSales(bizId);
            setSales(allLocal);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, `businesses/${bizId}/sales`, false)
        )
      );

      // Orders listener
      unsubs.push(
        onSnapshot(
          query(collection(db, `businesses/${bizId}/orders`), limit(300)),
          async (snap) => {
            const pending = await localDb.getPendingEntityKeys(bizId);
            const batch: Order[] = [];
            snap.forEach((d) => {
              const data = d.data() as Order;
              if (!pending.has(`orders:${data.id}`)) batch.push(data);
            });
            await localDb.putOrdersBatch(batch);
            const allLocal = await localDb.listOrders(bizId);
            setOrders(allLocal);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, `businesses/${bizId}/orders`, false)
        )
      );

      // Team members listener (persisted to IndexedDB for offline access)
      unsubs.push(
        onSnapshot(
          query(collection(db, `businesses/${bizId}/members`), limit(100)),
          (snap) => {
            const rows = snap.docs.map((d) => {
              const raw = d.data() as BusinessMembership;
              return { ...raw, permissions: normalizeStaffPermissions(raw.permissions, raw.role) };
            });
            void localDb.replaceTeamMembers(bizId, rows);
            setTeamMembers(rows.filter((m) => !m.removedAt));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, `businesses/${bizId}/members`, false)
        )
      );

      // Non-fatal real-time listeners for inventoryMovements, expenses, csvImports
      unsubs.push(
        onSnapshot(
          query(collection(db, `businesses/${bizId}/inventoryMovements`), limit(400)),
          async (snap) => {
            const pending = await localDb.getPendingEntityKeys(bizId);
            const batch: InventoryMovement[] = [];
            snap.forEach((d) => {
              const data = d.data() as InventoryMovement;
              if (!pending.has(`inventoryMovements:${data.id}`)) batch.push(data);
            });
            await localDb.putInventoryMovementsBatch(batch);
            const allLocal = await localDb.listInventoryMovements(bizId);
            setInventoryMovements(allLocal);
          },
          () => {
            // Silent fallback when updated Firestore rules are not yet deployed
          }
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, `businesses/${bizId}/expenses`), limit(400)),
          async (snap) => {
            const pending = await localDb.getPendingEntityKeys(bizId);
            const batch: Expense[] = [];
            snap.forEach((d) => {
              const data = d.data() as Expense;
              if (!pending.has(`expenses:${data.id}`)) batch.push(data);
            });
            await localDb.putExpensesBatch(batch);
            const allLocal = await localDb.listExpenses(bizId);
            setExpenses(allLocal);
          },
          () => {
            // Silent fallback when updated Firestore rules are not yet deployed
          }
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, `businesses/${bizId}/csvImports`), limit(100)),
          async (snap) => {
            const batch: CsvImportRecord[] = [];
            snap.forEach((d) => {
              batch.push(d.data() as CsvImportRecord);
            });
            await localDb.putCsvImportsBatch(batch);
            const allLocal = await localDb.listCsvImports(bizId);
            setCsvImports(allLocal);
          },
          () => {
            // Silent fallback when updated Firestore rules are not yet deployed
          }
        )
      );

      // Team invitations listener (persisted to IndexedDB for offline access)
      if (isOwner) {
        unsubs.push(
          onSnapshot(
            query(collection(db, `businesses/${bizId}/invitations`), limit(100)),
            (snap) => {
              const rows = snap.docs.map((d) => d.data() as BusinessInvitation);
              rows.sort((a, b) => b.createdAt - a.createdAt);
              void localDb.replaceTeamInvitations(bizId, rows);
              setTeamInvitations(rows);
            },
            (err) => handleFirestoreError(err, OperationType.LIST, `businesses/${bizId}/invitations`, false)
          )
        );
      }
    }

    // Deliveries listener (riders only see deliveries assigned to them; business sees all)
    const delQuery = isRider
      ? query(
          collection(db, `businesses/${bizId}/deliveries`),
          where('assignedToUid', '==', uid),
          limit(150)
        )
      : query(collection(db, `businesses/${bizId}/deliveries`), limit(300));

    unsubs.push(
      onSnapshot(
        delQuery,
        async (snap) => {
          const pending = await localDb.getPendingEntityKeys(bizId);
          const batch: Delivery[] = [];
          snap.forEach((d) => {
            const data = d.data() as Delivery;
            if (!pending.has(`deliveries:${data.id}`)) batch.push(data);
          });
          await localDb.putDeliveriesBatch(batch);
          const allLocal = await localDb.listDeliveries(bizId);
          setDeliveries(allLocal);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `businesses/${bizId}/deliveries`, false)
      )
    );

    if (!isRider) {
      unsubs.push(
        onSnapshot(
          query(collection(db, `businesses/${bizId}/deliveryCollections`), limit(200)),
          async (snap) => {
            const batch: DeliveryCollectionRecord[] = [];
            snap.forEach((d) => {
              batch.push(d.data() as DeliveryCollectionRecord);
            });
            await localDb.putDeliveryCollectionsBatch(batch);
            const allLocal = await localDb.listDeliveryCollections(bizId);
            setDeliveryCollections(allLocal);
          },
          () => {
            // Non-fatal if collection rules are not yet deployed in production
          }
        )
      );
    }

    // Settings: profile & depot
    unsubs.push(
      onSnapshot(
        doc(db, `businesses/${bizId}/settings/profile`),
        (snap) => {
          if (snap.exists()) {
            const data = snap.data() as BusinessProfile;
            setBusinessProfile(data);
            void localDb.putBusinessProfile(data);
          }
        },
        (err) => handleFirestoreError(err, OperationType.GET, `businesses/${bizId}/settings/profile`, false)
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, `businesses/${bizId}/settings/depot`),
        (snap) => {
          if (snap.exists()) {
            const data = snap.data() as DepotLocation;
            setDepotLocation(data);
            void localDb.putDepotLocation(data);
          }
        },
        (err) => handleFirestoreError(err, OperationType.GET, `businesses/${bizId}/settings/depot`, false)
      )
    );

    // Rider availabilities (persisted to IndexedDB with composite businessId_uid key)
    unsubs.push(
      onSnapshot(
        query(collection(db, `businesses/${bizId}/riderAvailability`), limit(50)),
        (snap) => {
          const rows = snap.docs.map((d) => {
            const raw = d.data() as RiderAvailability;
            const riderUid = raw.uid || d.id;
            return {
              ...raw,
              uid: riderUid,
              businessId: bizId,
              id: getRiderAvailabilityId(bizId, riderUid),
            };
          });
          void localDb.putRiderAvailabilitiesBatch(rows);
          setRiderAvailabilities(rows);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `businesses/${bizId}/riderAvailability`, false)
      )
    );

    // Open dispatches (authoritative pending-request list)
    const dspQuery = isRider
      ? query(
          collection(db, `businesses/${bizId}/dispatches`),
          where('recipientUids', 'array-contains', uid),
          where('status', '==', 'open'),
          limit(25)
        )
      : query(
          collection(db, `businesses/${bizId}/dispatches`),
          where('status', '==', 'open'),
          limit(25)
        );
    unsubs.push(
      onSnapshot(
        dspQuery,
        (snap) => {
          const rows = snap.docs.map((d) => d.data() as DeliveryDispatch);
          setOpenDispatches(rows);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `businesses/${bizId}/dispatches`, false)
      )
    );

    // Operational notifications
    const notifTarget = isOwner ? ['owners', uid] : [uid];
    unsubs.push(
      onSnapshot(
        query(
          collection(db, `businesses/${bizId}/notifications`),
          where('targetUid', 'in', notifTarget),
          orderBy('createdAt', 'desc'),
          limit(30)
        ),
        (snap) => {
          setNotifications(snap.docs.map((d) => d.data() as OperationalNotification));
        },
        () => {
          // Fallback without composite index if needed
          const fallbackQ = query(
            collection(db, `businesses/${bizId}/notifications`),
            where('targetUid', '==', isOwner ? 'owners' : uid),
            limit(30)
          );
          const unsubFallback = onSnapshot(fallbackQ, (snap) => {
            const rows = snap.docs.map((d) => d.data() as OperationalNotification);
            rows.sort((a, b) => b.createdAt - a.createdAt);
            setNotifications(rows);
          });
          unsubs.push(unsubFallback);
        }
      )
    );

    return () => {
      for (const u of unsubs) u();
    };
  }, [activeBusiness?.id, user?.uid, bootState, isOwner, isRider]);

  // Periodically check expired open dispatches on owner side
  useEffect(() => {
    if (!isOwner || !activeBusiness?.id || openDispatches.length === 0) return;
    const id = window.setInterval(() => {
      const now = Date.now();
      for (const dsp of openDispatches) {
        if (dsp.status === 'open' && now >= dsp.expiresAt) {
          void expireDispatchIfOpen(activeBusiness.id, dsp.id);
        }
      }
    }, 3000);
    return () => window.clearInterval(id);
  }, [isOwner, activeBusiness?.id, openDispatches]);

  // --- Auth actions ---
  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    setAuthLoading(true);
    try {
      await signInWithPopup(auth, googleProvider);
      setAuthInviteOpen(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to sign in with Google.';
      if (!msg.toLowerCase().includes('popup-closed')) {
        setAuthError(msg);
      }
    } finally {
      setAuthLoading(false);
    }
  }, []);

  const signOutUser = useCallback(async () => {
    const currentUid = auth.currentUser?.uid || user?.uid;
    const deviceId = getOrCreatePushDeviceId();
    if (currentUid) {
      const deactivated = await deactivateDevicePushToken(currentUid, deviceId).catch(() => false);
      if (!deactivated) {
        markPendingLogoutDeviceCleanup(currentUid, deviceId);
      } else {
        clearPendingLogoutDeviceCleanup();
      }
    }
    setPushRegistrationState({ active: false, lastRegisteredAt: null, lastError: null });
    clearNativeTokenOnLogout();
    await localDb.clearSessionContext();
    await localDb.saveSettings({ lastActiveBusinessId: null });
    setIsOfflineSessionRestored(false);
    setCachedUserDisplay(null);
    setActiveBusiness(null);
    setActiveMembership(null);
    setTeamMembers([]);
    setTeamInvitations([]);
    setRiderAvailabilities([]);
    setConflicts([]);
    setOfflineDbStatus(null);
    if (auth.currentUser) {
      await signOut(auth);
    }
    await refreshLocalRecords('local');
    setBootState('unauthenticated');
    appNavigationManager.setWorkspace('local', { resetToRoot: true });
  }, [refreshLocalRecords, user?.uid]);

  const hasLinkedGoogleAccount = hasLinkedGoogleProvider(user);

  const clearPosReverifyRequired = useCallback((businessId: string) => {
    setPosReverifyRequiredBusinessId((prev) => (prev === businessId ? null : prev));
  }, []);

  const triggerPosSecurityEscalation = useCallback(
    async (params: {
      businessId: string;
      failedAttempts: number;
      reason: PosRecoveryReason;
      cooldownUntilMs?: number;
    }): Promise<boolean> => {
      const currentGoogle = extractGoogleProvider(user);
      const savedIdentity = loadLinkedGoogleIdentity();
      const expectedUid = user?.uid || savedIdentity?.firebaseUid || '';
      const expectedGoogleProviderUid =
        currentGoogle?.uid ||
        (savedIdentity && savedIdentity.firebaseUid === expectedUid
          ? savedIdentity.googleProviderUid
          : '');
      const expectedEmail =
        currentGoogle?.email ||
        user?.email ||
        (savedIdentity && savedIdentity.firebaseUid === expectedUid ? savedIdentity.email : '');

      // Standalone local workspaces with no linked Google account stay on local progressive lockout
      if (!expectedUid || !expectedGoogleProviderUid) {
        markPosSessionLocked(params.businessId);
        return false;
      }

      const nowMs = Date.now();
      const existing = posRecoveryStateRef.current || loadPosRecoveryState();
      const shouldSignOut = canTriggerForcedLogout({ currentState: existing, nowMs });

      const nextState = buildPosRecoveryState({
        businessId: params.businessId,
        businessName: activeBusiness?.name || existing?.businessName || 'DeliverPin Business',
        expectedUid,
        expectedGoogleProviderUid,
        expectedEmail,
        previousRole: activeMembership?.role || savedIdentity?.role || 'staff',
        reason: params.reason,
        failedAttempts: params.failedAttempts,
        cooldownUntilMs: params.cooldownUntilMs,
        nowMs,
        existing,
      });

      // 1. Invalidate local POS authorization immediately WITHOUT resetting counters
      markPosSessionLocked(params.businessId);
      // 2. Persist mandatory recovery state across restarts
      savePosRecoveryState(nextState);
      posRecoveryStateRef.current = nextState;
      setPosRecoveryState(nextState);
      setPosRecoveryError(null);
      setPosLockActive(true);
      setPosReverifyRequiredBusinessId(params.businessId);

      // 3. Terminate active Firebase Auth session while PRESERVING all localDb records & pending uploads
      if (shouldSignOut && auth.currentUser) {
        try {
          await signOut(auth);
        } catch {
          // Recovery screen remains active regardless of sign-out error
        }
      }
      setUser(null);
      setActiveBusiness(null);
      setActiveMembership(null);
      setBootState('unauthenticated');
      return true;
    },
    [activeBusiness?.name, activeMembership?.role, user]
  );

  const completeGoogleRecovery = useCallback(async (): Promise<boolean> => {
    const current = posRecoveryStateRef.current || loadPosRecoveryState();
    if (!current || !current.active) return false;

    const nowMs = Date.now();
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const msg =
        'An active internet connection is required to verify your Google account and restore access.';
      const next = recordFailedRecoveryAttempt(current, msg, nowMs);
      savePosRecoveryState(next);
      posRecoveryStateRef.current = next;
      setPosRecoveryState(next);
      setPosRecoveryError(msg);
      return false;
    }

    const cooldownMs = getRecoveryCooldownRemainingMs(current, nowMs);
    if (cooldownMs > 0) {
      const msg = 'Too many recovery attempts. Wait a moment before trying Google Sign-In again.';
      setPosRecoveryError(msg);
      return false;
    }

    setPosRecoveryBusy(true);
    setPosRecoveryError(null);
    recoveryCompletingRef.current = true;

    try {
      // Force a fresh authentication event rather than accepting a cached session
      if (auth.currentUser) {
        await signOut(auth);
      }

      const freshProvider = new GoogleAuthProvider();
      freshProvider.setCustomParameters({
        prompt: 'select_account',
        ...(current.expectedEmail ? { login_hint: current.expectedEmail } : {}),
      });

      const cred = await signInWithPopup(auth, freshProvider);
      const idTokenResult = await cred.user.getIdTokenResult(true);

      const identityCheck = validateRecoveryIdentity({
        firebaseUser: {
          uid: cred.user.uid,
          email: cred.user.email,
          isAnonymous: cred.user.isAnonymous,
          providerData: cred.user.providerData,
        },
        idTokenResult: {
          signInProvider: idTokenResult.signInProvider,
          authTime: idTokenResult.authTime,
          expirationTime: idTokenResult.expirationTime,
        },
        recoveryState: current,
        isOnline: typeof navigator === 'undefined' ? true : navigator.onLine,
        nowMs: Date.now(),
      });

      if (!identityCheck.ok) {
        await signOut(auth).catch(() => undefined);
        const updated = recordFailedRecoveryAttempt(current, identityCheck.message, Date.now());
        savePosRecoveryState(updated);
        posRecoveryStateRef.current = updated;
        setPosRecoveryState(updated);
        setPosRecoveryError(identityCheck.message);
        return false;
      }

      // Revalidate business membership, status, role, and permissions from Firestore
      const [mems, biz] = await Promise.all([
        fetchUserMemberships(cred.user.uid),
        fetchBusiness(current.businessId),
      ]);
      const memCheck = revalidateRecoveredMembership({
        memberships: mems,
        expectedBusinessId: current.businessId,
        previousRole: current.previousRole,
      });

      if (!memCheck.ok || !memCheck.membership) {
        await signOut(auth).catch(() => undefined);
        const msg = memCheck.message || 'Business access could not be revalidated.';
        const updated = recordFailedRecoveryAttempt(current, msg, Date.now());
        savePosRecoveryState(updated);
        posRecoveryStateRef.current = updated;
        setPosRecoveryState(updated);
        setPosRecoveryError(msg);
        return false;
      }

      const activeMems = mems.filter((m) => m.status === 'active' && !m.removedAt);
      const resolvedBiz: Business = biz || {
        id: memCheck.membership.businessId,
        name: memCheck.membership.businessName,
        category: 'Business',
        ownerUid: memCheck.membership.role === 'owner' ? memCheck.membership.uid : '',
        currency: 'KES',
        country: 'Kenya',
        county: '',
        town: '',
        neighbourhood: '',
        physicalAddress: '',
        dispatchExpirySeconds: 60,
        createdAt: memCheck.membership.joinedAt,
        updatedAt: memCheck.membership.updatedAt,
      };

      // Update identity snapshot, keep POS locked until passcode re-verification or Owner setup/reset
      saveLinkedGoogleIdentity({
        firebaseUid: identityCheck.firebaseUid,
        googleProviderUid: identityCheck.googleProviderUid,
        email: identityCheck.email,
        businessId: current.businessId,
        role: memCheck.membership.role,
        capturedAtMs: Date.now(),
      });
      markPosSessionLocked(current.businessId);
      setPosReverifyRequiredBusinessId(current.businessId);

      // Clear mandatory recovery ONLY after all identity & membership checks pass
      clearPosRecoveryState();
      posRecoveryStateRef.current = null;
      setPosRecoveryState(null);
      setPosRecoveryError(null);
      setPosLockActive(false);

      setUser(cred.user);
      setCachedUserDisplay({
        uid: cred.user.uid,
        email: cred.user.email || '',
        displayName: cred.user.displayName || cred.user.email || '',
        photoURL: cred.user.photoURL || undefined,
      });
      setMemberships(activeMems);
      setActiveMembership(memCheck.membership);
      setActiveBusiness(resolvedBiz);
      await localDb.putCachedMembershipsBatch(activeMems);
      await localDb.putCachedBusiness(resolvedBiz);
      await localDb.saveSessionContext({
        id: 'active_session',
        uid: cred.user.uid,
        email: cred.user.email || '',
        displayName: cred.user.displayName || cred.user.email || '',
        photoURL: cred.user.photoURL || undefined,
        lastBusinessId: resolvedBiz.id,
        lastAuthenticatedAt: Date.now(),
      });
      await refreshLocalRecords(resolvedBiz.id);
      setBootState('authenticated');
      return true;
    } catch (err) {
      await signOut(auth).catch(() => undefined);
      const mapped = mapFirebaseRecoveryAuthError(err);
      const updated = recordFailedRecoveryAttempt(current, mapped.message, Date.now());
      savePosRecoveryState(updated);
      posRecoveryStateRef.current = updated;
      setPosRecoveryState(updated);
      setPosRecoveryError(mapped.message);
      return false;
    } finally {
      recoveryCompletingRef.current = false;
      setPosRecoveryBusy(false);
    }
  }, [refreshLocalRecords]);

  const linkGoogleAccountForPosSecurity = useCallback(async (): Promise<{
    ok: boolean;
    message: string;
  }> => {
    if (!auth.currentUser) {
      return { ok: false, message: 'Sign in first before linking a Google account.' };
    }
    if (hasLinkedGoogleProvider(auth.currentUser)) {
      return { ok: true, message: 'Google account is already linked.' };
    }
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const res = await linkWithPopup(auth.currentUser, provider);
      const googleEntry = extractGoogleProvider(res.user);
      if (!googleEntry?.uid) {
        return { ok: false, message: 'Google linking did not return a Google account identity.' };
      }
      saveLinkedGoogleIdentity({
        firebaseUid: res.user.uid,
        googleProviderUid: googleEntry.uid,
        email: googleEntry.email || res.user.email || '',
        businessId: activeBusiness?.id || 'local',
        role: activeMembership?.role || 'staff',
        capturedAtMs: Date.now(),
      });
      setUser(res.user);
      return { ok: true, message: 'Google account linked for POS security recovery.' };
    } catch (err) {
      const mapped = mapFirebaseRecoveryAuthError(err);
      return { ok: false, message: mapped.message };
    }
  }, [activeBusiness?.id, activeMembership?.role]);

  const createBusiness = useCallback(
    async (input: {
      name: string;
      category: string;
      phone: string;
      email: string;
      country: string;
      county: string;
      town: string;
      neighbourhood: string;
      physicalAddress: string;
      description?: string;
    }) => {
      if (!user) throw new Error('Sign in required to create a business.');
      const { business, membership, profile } = await createBusinessWithOwner({
        ownerUid: user.uid,
        ownerEmail: user.email || input.email,
        ownerName: user.displayName || input.email || 'Owner',
        ...input,
      });

      // Migrate eligible local records automatically into the NEW business (Scenario E)
      const localCount = await localDb.countLocalUnassignedCustomers();
      if (localCount > 0) {
        const migrated = await localDb.cloneLocalIntoBusiness(business.id, user.uid);
        await queueMigratedRecords(business.id, migrated);
        await localDb.clearMigratedLocalRecords();
      }

      await localDb.putBusinessProfile(profile);
      await localDb.putCachedBusiness(business);
      await localDb.putCachedMembershipsBatch([membership]);
      await localDb.saveSessionContext({
        id: 'active_session',
        uid: user.uid,
        email: user.email || '',
        displayName: user.displayName || user.email || '',
        photoURL: user.photoURL || undefined,
        lastBusinessId: business.id,
        lastAuthenticatedAt: Date.now(),
      });
      await localDb.saveSettings({ lastActiveBusinessId: business.id });
      setMemberships((prev) => [...prev, membership]);
      setActiveMembership(membership);
      setActiveBusiness(business);
      setBusinessProfile(profile);
      await refreshLocalRecords(business.id);
      setBootState('authenticated');
      setActiveTab('home');
      void ensureOfflineBusinessDatabase(business.id, membership.role, user.uid, {
        onProgress: setOfflineDbStatus,
      });
    },
    [user, refreshLocalRecords]
  );

  const acceptInvitation = useCallback(
    async (inv: BusinessInvitation, options?: string | { rawToken?: string; rawCode?: string }) => {
      if (!user || !user.email) throw new Error('Sign in required to accept an invitation.');
      const acceptOpts =
        typeof options === 'string' ? { rawToken: options } : options;
      const membership = await acceptInvitationAtomic(
        inv.id,
        {
          uid: user.uid,
          email: user.email,
          displayName: user.displayName || user.email,
        },
        acceptOpts
      );
      setPendingInvitations((prev) => prev.filter((i) => i.id !== inv.id));
      setMemberships((prev) => [...prev.filter((m) => m.id !== membership.id), membership]);
      const biz = await fetchBusiness(membership.businessId);
      const resolvedBiz: Business = biz || {
        id: membership.businessId,
        name: membership.businessName,
        category: 'Business',
        ownerUid: '',
        currency: 'KES',
        country: 'Kenya',
        county: '',
        town: '',
        neighbourhood: '',
        physicalAddress: '',
        dispatchExpirySeconds: 60,
        createdAt: membership.joinedAt,
        updatedAt: membership.updatedAt,
      };
      setActiveMembership(membership);
      setActiveBusiness(resolvedBiz);
      await Promise.all([
        localDb.putCachedBusiness(resolvedBiz),
        localDb.putCachedMembershipsBatch([membership]),
        localDb.saveSessionContext({
          id: 'active_session',
          uid: user.uid,
          email: user.email,
          displayName: user.displayName || user.email,
          photoURL: user.photoURL || undefined,
          lastBusinessId: membership.businessId,
          lastAuthenticatedAt: Date.now(),
        }),
        localDb.saveSettings({ lastActiveBusinessId: membership.businessId }),
      ]);
      await refreshLocalRecords(membership.businessId);
      if (membership.role === 'rider' && !membership.onboardingCompleted) {
        setBootState('rider_onboarding');
      } else {
        setBootState('authenticated');
        setActiveTab(membership.role === 'rider' ? 'deliveries' : 'home');
      }
      void ensureOfflineBusinessDatabase(membership.businessId, membership.role, user.uid, {
        onProgress: setOfflineDbStatus,
      }).then(() => refreshLocalRecords(membership.businessId));
      // Note: Do NOT auto-migrate private local records into someone else's existing business!
    },
    [user, refreshLocalRecords]
  );

  const declineInvitation = useCallback(
    async (inv: BusinessInvitation) => {
      const roleLabel =
        inv.role === 'rider' ? 'Rider' : inv.hasRiderAccess ? 'Staff and Rider' : 'Staff';
      await rejectInvitation(inv.id, inv.businessId, {
        tokenHash: inv.tokenHash,
        codeHash: inv.codeHash,
        actorUid: user?.uid,
        actorName: user?.displayName || user?.email || 'Invitee',
        roleLabel,
      });
      setPendingInvitations((prev) => prev.filter((i) => i.id !== inv.id));
    },
    [user]
  );

  const selectBusiness = useCallback(
    async (businessId: string) => {
      if (posLockActive) {
        return;
      }
      const mem = memberships.find((m) => m.businessId === businessId);
      if (!mem) return;
      const biz = navigator.onLine
        ? await fetchBusiness(businessId).catch(() => localDb.getCachedBusiness(businessId))
        : await localDb.getCachedBusiness(businessId);
      setActiveMembership(mem);
      setActiveBusiness(biz || null);
      if (biz) await localDb.putCachedBusiness(biz);
      await localDb.saveSettings({ lastActiveBusinessId: businessId });
      await refreshLocalRecords(businessId);
      setBootState(mem.role === 'rider' && !mem.onboardingCompleted ? 'rider_onboarding' : 'authenticated');
      setActiveTab(mem.role === 'rider' ? 'deliveries' : 'home');
      if (user && navigator.onLine) {
        void ensureOfflineBusinessDatabase(businessId, mem.role, user.uid, {
          onProgress: setOfflineDbStatus,
        }).then(() => refreshLocalRecords(businessId));
      }
    },
    [memberships, posLockActive, refreshLocalRecords, user]
  );

  const finishRiderOnboarding = useCallback(
    async (initialState: RiderAvailabilityState, phone: string) => {
      if (!user || !activeBusiness) return;
      await completeRiderOnboarding(
        activeBusiness.id,
        user.uid,
        user.displayName || user.email || 'Rider',
        user.email || '',
        phone,
        initialState
      );
      setActiveMembership((prev) => (prev ? { ...prev, onboardingCompleted: true } : prev));
      setBootState('authenticated');
      setActiveTab('deliveries');
    },
    [user, activeBusiness]
  );

  const setMyRiderAvailability = useCallback(
    async (state: RiderAvailabilityState) => {
      if (!user || !activeBusiness) return;
      await updateRiderAvailabilityState(activeBusiness.id, user.uid, state, {
        displayName: user.displayName || user.email || 'Rider',
        email: user.email || '',
        phone: activeMembership?.phone || '',
      });
    },
    [user, activeBusiness, activeMembership?.phone]
  );

  // Explicit migration decision for joining/switching to an existing business
  const confirmLocalMigrationToActiveBusiness = useCallback(async () => {
    if (!user || !activeBusiness) return;
    const migrated = await localDb.cloneLocalIntoBusiness(activeBusiness.id, user.uid);
    await queueMigratedRecords(activeBusiness.id, migrated);
    await localDb.clearMigratedLocalRecords();
    const current = await localDb.getSettings();
    const prompted = Array.from(
      new Set([...(current.localMigrationPromptedForBusinessIds || []), activeBusiness.id])
    );
    await localDb.saveSettings({ localMigrationPromptedForBusinessIds: prompted });
    setPendingMigrationCount(0);
    await refreshLocalRecords(activeBusiness.id);
  }, [user, activeBusiness, refreshLocalRecords]);

  const skipLocalMigrationKeepLocal = useCallback(async () => {
    if (!activeBusiness) return;
    const current = await localDb.getSettings();
    const prompted = Array.from(
      new Set([...(current.localMigrationPromptedForBusinessIds || []), activeBusiness.id])
    );
    await localDb.saveSettings({ localMigrationPromptedForBusinessIds: prompted });
    setPendingMigrationCount(0);
  }, [activeBusiness]);

  // Exact Scenarios A / B / C auth invitation logic
  const triggerOpenAuthInvite = useCallback(
    (reasonCustomerName?: string) => {
      // Scenario D: authenticated users never see account creation invitations
      if (user) return;
      // Scenario A: saving while offline NEVER triggers an auth invitation
      if (!navigator.onLine) return;

      void localDb.getSettings().then((st) => {
        const recentlyDismissed =
          st.authInviteDismissedAt && Date.now() - st.authInviteDismissedAt < 10 * 60 * 1000;
        // Scenario C: do not repeatedly prompt after every pin save
        if (recentlyDismissed && !st.wasOfflineBeforeOnline) return;
        setAuthInviteCustomerName(reasonCustomerName);
        setAuthInviteOpen(true);
        void localDb
          .saveSettings({
            hasSavedPinBefore: true,
            wasOfflineBeforeOnline: false,
            authInviteShownCount: (st.authInviteShownCount || 0) + 1,
          })
          .then(setSettings);
      });
    },
    [user]
  );

  const dismissAuthInvite = useCallback(() => {
    setAuthInviteOpen(false);
    void localDb.saveSettings({ authInviteDismissedAt: Date.now() }).then(setSettings);
  }, []);

  // --- Local-First CRUD Actions ---
  const saveCustomer = useCallback(
    async (
      customer: Customer,
      locationHistoryEntry?: CustomerLocationHistory,
      options: SaveCustomerOptions = {}
    ): Promise<SaveCustomerResult> => {
      const bizId = workspaceId;
      const actorUid = user?.uid || 'local';
      const now = Date.now();
      const {
        previousPhoto = null,
        waitForCloudUpload = false,
        allowOfflineQueueOnFailure = false,
      } = options;
      const incomingPhoto = customer.locationPhoto || null;
      const canCloudSyncNow = Boolean(bizId !== 'local' && user && navigator.onLine);

      let resolvedPhotoRef: CustomerLocationPhoto | null = null;
      let storedPhotoToPersist: StoredLocationPhoto | null = null;
      let photoStatus: SaveCustomerResult['photoStatus'] = 'none';
      const isReplacingDifferentPhoto = Boolean(previousPhoto && (!incomingPhoto || incomingPhoto.id !== previousPhoto.id));

      if (incomingPhoto) {
        const isUnchangedExisting = Boolean(previousPhoto && previousPhoto.id === incomingPhoto.id);
        if (isUnchangedExisting) {
          resolvedPhotoRef = { ...previousPhoto! };
          photoStatus = 'preserved';
        } else if (incomingPhoto.dataUrl) {
          const candidate: StoredLocationPhoto = {
            id: incomingPhoto.id,
            customerId: customer.id,
            businessId: bizId,
            dataUrl: incomingPhoto.dataUrl,
            thumbnailDataUrl: incomingPhoto.thumbnailDataUrl,
            mimeType: 'image/jpeg',
            width: incomingPhoto.width,
            height: incomingPhoto.height,
            originalBytes: incomingPhoto.originalBytes,
            compressedBytes: incomingPhoto.compressedBytes,
            uploadedBy: actorUid,
            createdAt: incomingPhoto.createdAt || now,
            updatedAt: now,
            version: incomingPhoto.version || (previousPhoto?.version || 0) + 1,
          };
          validateStoredLocationPhoto(candidate);
          storedPhotoToPersist = candidate;
          // Persist full bytes locally right away so an interrupted upload never loses the image bytes.
          await localDb.putLocationPhoto(candidate);

          if (canCloudSyncNow && (waitForCloudUpload || !allowOfflineQueueOnFailure)) {
            try {
              // Step A: Upload image bytes to dedicated Firestore subcollection FIRST and await acknowledgement.
              await uploadLocationPhotoToCloud(candidate);
              resolvedPhotoRef = buildCustomerPhotoReference(candidate, 'uploaded');
              photoStatus = 'uploaded';
            } catch (err) {
              if (!allowOfflineQueueOnFailure) {
                throw new Error(toFirestoreFriendlyPhotoError(err));
              }
              resolvedPhotoRef = buildCustomerPhotoReference(candidate, 'pending_sync');
              photoStatus = 'pending_sync';
            }
          } else {
            resolvedPhotoRef = buildCustomerPhotoReference(candidate, 'pending_sync');
            photoStatus = 'pending_sync';
          }
        } else {
          // Photo metadata without inline dataUrl (e.g. preserved remote reference)
          resolvedPhotoRef = {
            ...incomingPhoto,
            customerId: customer.id,
            businessId: bizId,
          };
          photoStatus = incomingPhoto.uploadStatus === 'pending_sync' ? 'pending_sync' : 'preserved';
        }
      }

      const record: Customer = {
        ...customer,
        businessId: bizId,
        locationPhoto: resolvedPhotoRef,
        createdBy: customer.createdBy || actorUid,
        updatedBy: actorUid,
        updatedAt: now,
        version: (customer.version || 0) + 1,
      };

      // Step B: When online & caller requested confirmed upload, write customer doc to Firestore and wait for confirmation
      // before updating local state or deleting any superseded photo.
      if (canCloudSyncNow && waitForCloudUpload && photoStatus !== 'pending_sync') {
        const cleanCustomer: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(record)) {
          if (v !== undefined) cleanCustomer[k] = v;
        }
        try {
          await withTimeout(
            setDoc(
              doc(db, `businesses/${bizId}/customers/${record.id}`),
              { ...cleanCustomer, serverSyncedAt: serverTimestamp() },
              { merge: true }
            ),
            20_000,
            'Customer save'
          );
        } catch (err) {
          if (!allowOfflineQueueOnFailure) {
            throw new Error(toFirestoreFriendlyPhotoError(err));
          }
          // Fall back cleanly to offline sync queue keeping photo reference as pending_sync
          if (storedPhotoToPersist) {
            record.locationPhoto = buildCustomerPhotoReference(storedPhotoToPersist, 'pending_sync');
            photoStatus = 'pending_sync';
          }
          await localDb.putCustomer(record);
          if (locationHistoryEntry) {
            await localDb.putLocationHistory({ ...locationHistoryEntry, businessId: bizId });
          }
          setCustomers((prev) => {
            const others = prev.filter((c) => c.id !== record.id);
            return [record, ...others].sort((a, b) => b.updatedAt - a.updatedAt);
          });
          if (storedPhotoToPersist) {
            await enqueueBusinessSync(bizId, 'locationPhotos', storedPhotoToPersist.id, storedPhotoToPersist);
          }
          await enqueueBusinessSync(bizId, 'customers', record.id, record);
          if (locationHistoryEntry) {
            await enqueueBusinessSync(bizId, 'locationHistory', locationHistoryEntry.id, {
              ...locationHistoryEntry,
              businessId: bizId,
            });
          }
          return { customer: record, photoStatus };
        }

        await localDb.putCustomer(record);
        if (locationHistoryEntry) {
          await localDb.putLocationHistory({ ...locationHistoryEntry, businessId: bizId });
          await enqueueBusinessSync(bizId, 'locationHistory', locationHistoryEntry.id, {
            ...locationHistoryEntry,
            businessId: bizId,
          });
        }
        setCustomers((prev) => {
          const others = prev.filter((c) => c.id !== record.id);
          return [record, ...others].sort((a, b) => b.updatedAt - a.updatedAt);
        });

        // Step C: Only AFTER both new photo upload and customer DB update succeed, clean up old photo best-effort.
        if (isReplacingDifferentPhoto && previousPhoto?.id) {
          void localDb.deleteLocationPhoto(previousPhoto.id).catch(() => {});
          void deleteLocationPhotoFromCloudBestEffort(bizId, previousPhoto.id);
        }
        return { customer: record, photoStatus };
      }

      // Local-first / offline / queued path
      await localDb.putCustomer(record);
      if (locationHistoryEntry) {
        await localDb.putLocationHistory({ ...locationHistoryEntry, businessId: bizId });
      }
      setCustomers((prev) => {
        const others = prev.filter((c) => c.id !== record.id);
        return [record, ...others].sort((a, b) => b.updatedAt - a.updatedAt);
      });

      if (bizId !== 'local') {
        if (storedPhotoToPersist && photoStatus === 'pending_sync') {
          await enqueueBusinessSync(bizId, 'locationPhotos', storedPhotoToPersist.id, storedPhotoToPersist);
        }
        await enqueueBusinessSync(bizId, 'customers', record.id, record);
        if (locationHistoryEntry) {
          await enqueueBusinessSync(bizId, 'locationHistory', locationHistoryEntry.id, {
            ...locationHistoryEntry,
            businessId: bizId,
          });
        }
      }

      // Only remove local cached copy of superseded photo once DB write succeeded AND we are not replacing over a failed upload
      if (isReplacingDifferentPhoto && previousPhoto?.id && bizId === 'local') {
        void localDb.deleteLocationPhoto(previousPhoto.id).catch(() => {});
      }

      return { customer: record, photoStatus };
    },
    [workspaceId, user]
  );

  const removeCustomer = useCallback(
    async (customerId: string) => {
      const bizId = workspaceId;
      await localDb.deleteCustomerSoft(customerId, bizId);
      setCustomers((prev) => prev.filter((c) => c.id !== customerId));
      if (bizId !== 'local') {
        const deleted = await localDb.getCustomer(customerId);
        if (deleted) {
          await enqueueBusinessSync(bizId, 'customers', customerId, deleted, 'delete');
        }
      }
    },
    [workspaceId]
  );

  const getCustomerHistory = useCallback(async (customerId: string) => {
    return localDb.listLocationHistoryByCustomer(customerId);
  }, []);

  const saveProduct = useCallback(
    async (product: Product) => {
      const bizId = workspaceId;
      const record: Product = {
        ...product,
        businessId: bizId,
        updatedAt: Date.now(),
        version: (product.version || 0) + 1,
      };
      await localDb.putProduct(record);
      setProducts((prev) => {
        const others = prev.filter((p) => p.id !== record.id);
        return [...others, record].sort((a, b) => a.name.localeCompare(b.name));
      });
      if (bizId !== 'local') {
        await enqueueBusinessSync(bizId, 'products', record.id, record);
      }
    },
    [workspaceId]
  );

  const recordInventoryMovement = useCallback(
    async (movement: InventoryMovement, updatedProduct: Product) => {
      const bizId = workspaceId;
      const now = Date.now();
      const mvRecord: InventoryMovement = {
        ...movement,
        businessId: bizId,
        actorUid: movement.actorUid || user?.uid || 'local',
        updatedAt: now,
        version: (movement.version || 0) + 1,
      };
      const prodRecord: Product = {
        ...updatedProduct,
        businessId: bizId,
        updatedAt: now,
        updatedBy: user?.uid || 'local',
        version: (updatedProduct.version || 0) + 1,
      };
      await localDb.putInventoryMovementWithProductAtomic(mvRecord, prodRecord);
      setInventoryMovements((prev) =>
        [mvRecord, ...prev.filter((m) => m.id !== mvRecord.id)].sort((a, b) => b.timestamp - a.timestamp)
      );
      setProducts((prev) =>
        [...prev.filter((p) => p.id !== prodRecord.id), prodRecord].sort((a, b) =>
          a.name.localeCompare(b.name)
        )
      );
      if (bizId !== 'local') {
        await enqueueBusinessSync(bizId, 'products', prodRecord.id, prodRecord);
        await enqueueBusinessSync(bizId, 'inventoryMovements', mvRecord.id, mvRecord);
      }
    },
    [workspaceId, user?.uid]
  );

  const saveOrderWithDelivery = useCallback(
    async (
      order: Order,
      delivery: Delivery,
      customerBalanceDeltaMinor = 0
    ): Promise<{ order: Order; delivery: Delivery }> => {
      const bizId = workspaceId;
      const now = Date.now();
      const { evaluateOrderPaymentTrust } = await import('./deliveryWorkflow');
      const trust = evaluateOrderPaymentTrust(order);
      const orderRecord: Order = {
        ...order,
        businessId: bizId,
        deliveryRequired: true,
        deliveryId: delivery.id,
        paymentVerificationStatus: trust.verificationStatus,
        createdBy: order.createdBy || user?.uid || 'local',
        updatedAt: now,
        version: (order.version || 0) + 1,
      };
      const deliveryRecord: Delivery = {
        ...delivery,
        businessId: bizId,
        orderId: orderRecord.id,
        orderNumber: orderRecord.orderNumber,
        orderTotalMinor: orderRecord.totalMinor,
        orderAmountPaidMinor: trust.recordedPaidMinor,
        amountToCollectMinor: trust.balanceDueMinor,
        advancePaymentVerified: trust.advanceFullyVerified,
        paymentVerificationStatus: trust.verificationStatus,
        createdBy: delivery.createdBy || user?.uid || 'local',
        updatedAt: now,
        version: (delivery.version || 0) + 1,
      };

      const updatedCust = await localDb.putOrderWithBalanceAtomic(
        orderRecord,
        customerBalanceDeltaMinor,
        deliveryRecord
      );
      setOrders((prev) =>
        [orderRecord, ...prev.filter((o) => o.id !== orderRecord.id)].sort((a, b) => b.createdAt - a.createdAt)
      );
      setDeliveries((prev) =>
        [deliveryRecord, ...prev.filter((d) => d.id !== deliveryRecord.id)].sort((a, b) => b.createdAt - a.createdAt)
      );
      if (updatedCust) {
        setCustomers((prev) => prev.map((c) => (c.id === updatedCust.id ? updatedCust : c)));
      }
      if (bizId !== 'local') {
        await enqueueOrderAndLinkedDeliverySync(
          bizId,
          orderRecord as unknown as { id: string } & Record<string, unknown>,
          deliveryRecord as unknown as { id: string } & Record<string, unknown>,
          updatedCust
            ? (updatedCust as unknown as { id: string } & Record<string, unknown>)
            : null
        );
        if (user?.uid && navigator.onLine && (order.version || 0) === 0) {
          void emitBusinessNotificationEvent({
            businessId: bizId,
            actorUid: user.uid,
            type: 'new_order',
            dedupeKey: `new_order_${orderRecord.id}`,
            orderId: orderRecord.id,
            deliveryId: deliveryRecord.id,
            entityRef: orderRecord.orderNumber,
            targetScreen: 'delivery_detail',
            title: `New Delivery ${orderRecord.orderNumber}`,
            body: `Delivery ${deliveryRecord.deliveryNumber} created.`,
          });
        }
      }
      return { order: orderRecord, delivery: deliveryRecord };
    },
    [workspaceId, user?.uid]
  );

  const verifyOrRejectOrderPayment = useCallback(
    async (input: {
      orderId: string;
      paymentId: string;
      decision: 'verify' | 'reject';
      reason?: string;
    }): Promise<{ order: Order; delivery: Delivery | null }> => {
      const canVerify =
        isOwner ||
        permissions.canManageSales ||
        permissions.canManageOrders ||
        permissions.canViewFinancialReports;
      if (!canVerify) {
        throw new Error('Only authorised business owners or managers can verify or reject payments.');
      }
      const targetOrder = orders.find((o) => o.id === input.orderId);
      if (!targetOrder) throw new Error('Order not found.');
      const now = Date.now();
      const actorUid = user?.uid || 'local';
      const actorName = user?.displayName || activeMembership?.displayName || 'Business';
      const { evaluateOrderPaymentTrust } = await import('./deliveryWorkflow');

      const nextHistory: PaymentRecord[] = (targetOrder.paymentHistory || []).map((p) => {
        if (p.id !== input.paymentId) return p;
        if (input.decision === 'verify') {
          return {
            ...p,
            verificationStatus: 'verified',
            verifiedByUid: actorUid,
            verifiedByName: actorName,
            verifiedAt: now,
            rejectionReason: null,
          };
        }
        return {
          ...p,
          verificationStatus: 'rejected',
          verifiedByUid: actorUid,
          verifiedByName: actorName,
          verifiedAt: now,
          rejectionReason: input.reason?.trim() || 'Could not confirm receipt in business account.',
        };
      });

      const prevTrust = evaluateOrderPaymentTrust(targetOrder);
      const nextTrust = evaluateOrderPaymentTrust({
        ...targetOrder,
        paymentHistory: nextHistory,
      });
      const updatedOrder: Order = {
        ...targetOrder,
        paymentHistory: nextHistory,
        amountPaidMinor: nextTrust.recordedPaidMinor,
        paymentStatus: nextTrust.paymentStatus,
        paymentVerificationStatus: nextTrust.verificationStatus,
        updatedAt: now,
        version: (targetOrder.version || 1) + 1,
      };
      // Adjust customer balance if rejecting a previously counted payment
      const balanceDelta = prevTrust.recordedPaidMinor - nextTrust.recordedPaidMinor;

      const linkedDel = targetOrder.deliveryId
        ? deliveries.find((d) => d.id === targetOrder.deliveryId)
        : undefined;
      const updatedDelivery: Delivery | null = linkedDel
        ? {
            ...linkedDel,
            orderAmountPaidMinor: nextTrust.recordedPaidMinor,
            amountToCollectMinor: nextTrust.balanceDueMinor,
            advancePaymentVerified: nextTrust.advanceFullyVerified,
            paymentVerificationStatus: nextTrust.verificationStatus,
            dispatchBlockedReason:
              linkedDel.riderRelation === 'external_rider' && !nextTrust.advanceFullyVerified
                ? 'Advance payment directly to the business M-Pesa Till/Paybill must be verified before dispatch.'
                : null,
            updatedAt: now,
            version: (linkedDel.version || 1) + 1,
          }
        : null;

      const updatedCust = await localDb.putOrderWithBalanceAtomic(
        updatedOrder,
        balanceDelta,
        updatedDelivery
      );
      setOrders((prev) =>
        [updatedOrder, ...prev.filter((o) => o.id !== updatedOrder.id)].sort((a, b) => b.createdAt - a.createdAt)
      );
      if (updatedDelivery) {
        setDeliveries((prev) =>
          [updatedDelivery, ...prev.filter((d) => d.id !== updatedDelivery.id)].sort((a, b) => b.createdAt - a.createdAt)
        );
      }
      if (updatedCust) {
        setCustomers((prev) => prev.map((c) => (c.id === updatedCust.id ? updatedCust : c)));
      }
      if (workspaceId !== 'local') {
        await enqueueBusinessSync(workspaceId, 'orders', updatedOrder.id, updatedOrder);
        if (updatedDelivery) {
          await enqueueBusinessSync(workspaceId, 'deliveries', updatedDelivery.id, updatedDelivery);
        }
        if (updatedCust) {
          await enqueueBusinessSync(workspaceId, 'customers', updatedCust.id, updatedCust);
        }
        if (user?.uid && navigator.onLine) {
          void emitBusinessNotificationEvent({
            businessId: workspaceId,
            actorUid,
            type: input.decision === 'verify' ? 'payment_verified' : 'payment_rejected',
            dedupeKey: `pay_${input.decision}_${input.paymentId}`,
            orderId: updatedOrder.id,
            deliveryId: updatedDelivery?.id,
            entityRef: updatedOrder.orderNumber,
            targetScreen: updatedDelivery ? 'delivery_detail' : 'sales_orders',
            title:
              input.decision === 'verify'
                ? `Payment Verified (${updatedOrder.orderNumber})`
                : `Payment Rejected (${updatedOrder.orderNumber})`,
            body:
              input.decision === 'verify'
                ? 'Payment receipt verified by authorised business staff.'
                : 'Payment could not be confirmed. Follow up before dispatch.',
          });
        }
      }
      return { order: updatedOrder, delivery: updatedDelivery };
    },
    [workspaceId, isOwner, permissions, orders, deliveries, user?.uid, user?.displayName, activeMembership?.displayName]
  );

  const recordExternalRiderFeeExpense = useCallback(
    async (input: {
      delivery: Delivery;
      feeMinor: number;
      method: PaymentMethod;
      reference?: string;
    }): Promise<{ expense: Expense; delivery: Delivery }> => {
      const bizId = workspaceId;
      const actorUid = user?.uid || 'local';
      const actorName = user?.displayName || activeMembership?.displayName || 'Business';
      const { buildDeliveryFeeExpense } = await import('./deliveryWorkflow');
      const expense = buildDeliveryFeeExpense({
        delivery: input.delivery,
        feeMinor: input.feeMinor,
        method: input.method,
        reference: input.reference,
        actorUid,
        actorName,
      });
      const updatedDelivery: Delivery = {
        ...input.delivery,
        deliveryFeeMinor: Math.max(0, Math.round(input.feeMinor)),
        deliveryFeeExpenseId: expense.id,
        updatedAt: Date.now(),
        version: (input.delivery.version || 1) + 1,
      };
      await localDb.putExpense(expense);
      await localDb.putDelivery(updatedDelivery);
      setExpenses((prev) =>
        [expense, ...prev.filter((e) => e.id !== expense.id)].sort((a, b) => b.expenseDate - a.expenseDate)
      );
      setDeliveries((prev) =>
        [updatedDelivery, ...prev.filter((d) => d.id !== updatedDelivery.id)].sort((a, b) => b.createdAt - a.createdAt)
      );
      if (bizId !== 'local') {
        await enqueueBusinessSync(bizId, 'expenses', expense.id, expense);
        await enqueueBusinessSync(bizId, 'deliveries', updatedDelivery.id, updatedDelivery);
      }
      return { expense, delivery: updatedDelivery };
    },
    [workspaceId, user?.uid, user?.displayName, activeMembership?.displayName]
  );

  const saveSale = useCallback(
    async (sale: Sale, customerBalanceDeltaMinor = 0) => {
      const bizId = workspaceId;
      const record: Sale = {
        ...sale,
        businessId: bizId,
        createdBy: sale.createdBy || user?.uid || 'local',
        updatedAt: Date.now(),
        version: (sale.version || 0) + 1,
      };
      const updatedCust = await localDb.putSaleWithBalanceAtomic(record, customerBalanceDeltaMinor);
      setSales((prev) => [record, ...prev.filter((s) => s.id !== record.id)].sort((a, b) => b.createdAt - a.createdAt));

      if (updatedCust) {
        setCustomers((prev) => prev.map((c) => (c.id === updatedCust.id ? updatedCust : c)));
        if (bizId !== 'local') {
          await enqueueBusinessSync(bizId, 'customers', updatedCust.id, updatedCust);
        }
      }

      if (bizId !== 'local') {
        await enqueueBusinessSync(bizId, 'sales', record.id, record);
      }
    },
    [workspaceId, user?.uid]
  );

  const recordPosSale = useCallback(
    async (
      sale: Sale,
      customerBalanceDeltaMinor: number,
      movements: InventoryMovement[],
      updatedProducts: Product[]
    ) => {
      const bizId = workspaceId;
      const now = Date.now();
      const actorUid = user?.uid || 'local';
      const saleRecord: Sale = {
        ...sale,
        businessId: bizId,
        createdBy: sale.createdBy || actorUid,
        updatedAt: now,
        version: (sale.version || 0) + 1,
      };
      const mvRecords: InventoryMovement[] = movements.map((m) => ({
        ...m,
        businessId: bizId,
        actorUid: m.actorUid || actorUid,
        updatedAt: now,
        version: (m.version || 0) + 1,
      }));
      const prodRecords: Product[] = updatedProducts.map((p) => ({
        ...p,
        businessId: bizId,
        updatedAt: now,
        updatedBy: actorUid,
        version: (p.version || 0) + 1,
      }));

      const updatedCust = await localDb.putPosSaleAtomic(
        saleRecord,
        customerBalanceDeltaMinor,
        mvRecords,
        prodRecords
      );
      setSales((prev) =>
        [saleRecord, ...prev.filter((s) => s.id !== saleRecord.id)].sort((a, b) => b.createdAt - a.createdAt)
      );
      if (mvRecords.length > 0) {
        const ids = new Set(mvRecords.map((m) => m.id));
        setInventoryMovements((prev) =>
          [...mvRecords, ...prev.filter((m) => !ids.has(m.id))].sort((a, b) => b.timestamp - a.timestamp)
        );
      }
      if (prodRecords.length > 0) {
        const pMap = new Map(prodRecords.map((p) => [p.id, p]));
        setProducts((prev) =>
          prev.map((p) => pMap.get(p.id) || p).sort((a, b) => a.name.localeCompare(b.name))
        );
      }
      if (updatedCust) {
        setCustomers((prev) => prev.map((c) => (c.id === updatedCust.id ? updatedCust : c)));
      }
      if (bizId !== 'local') {
        if (updatedCust) {
          await enqueueBusinessSync(bizId, 'customers', updatedCust.id, updatedCust);
        }
        for (const p of prodRecords) {
          await enqueueBusinessSync(bizId, 'products', p.id, p);
        }
        await enqueueBusinessSync(bizId, 'sales', saleRecord.id, saleRecord);
        for (const m of mvRecords) {
          await enqueueBusinessSync(bizId, 'inventoryMovements', m.id, m);
        }
      }
    },
    [workspaceId, user?.uid]
  );

  const saveExpense = useCallback(
    async (expense: Expense) => {
      const bizId = workspaceId;
      const record: Expense = {
        ...expense,
        businessId: bizId,
        createdBy: expense.createdBy || user?.uid || 'local',
        updatedAt: Date.now(),
        version: (expense.version || 0) + 1,
      };
      await localDb.putExpense(record);
      setExpenses((prev) =>
        [record, ...prev.filter((e) => e.id !== record.id)]
          .filter((e) => !e.deletedAt)
          .sort((a, b) => b.expenseDate - a.expenseDate)
      );
      if (bizId !== 'local') {
        await enqueueBusinessSync(bizId, 'expenses', record.id, record);
      }
    },
    [workspaceId, user?.uid]
  );

  const saveCsvImportRecord = useCallback(
    async (record: CsvImportRecord) => {
      const bizId = workspaceId;
      const full: CsvImportRecord = {
        ...record,
        businessId: bizId,
        updatedAt: Date.now(),
      };
      await localDb.putCsvImport(full);
      setCsvImports((prev) =>
        [full, ...prev.filter((r) => r.id !== full.id)].sort((a, b) => b.timestamp - a.timestamp)
      );
      if (bizId !== 'local') {
        await enqueueBusinessSync(bizId, 'csvImports', full.id, full);
      }
    },
    [workspaceId]
  );

  const saveSupportReport = useCallback(async (report: SupportReport) => {
    await localDb.putSupportReport(report);
  }, []);

  const saveOrder = useCallback(
    async (order: Order, customerBalanceDeltaMinor = 0) => {
      const bizId = workspaceId;
      const record: Order = {
        ...order,
        businessId: bizId,
        createdBy: order.createdBy || user?.uid || 'local',
        updatedAt: Date.now(),
        version: (order.version || 0) + 1,
      };
      const updatedCust = await localDb.putOrderWithBalanceAtomic(record, customerBalanceDeltaMinor);
      setOrders((prev) => [record, ...prev.filter((o) => o.id !== record.id)].sort((a, b) => b.createdAt - a.createdAt));

      if (updatedCust) {
        setCustomers((prev) => prev.map((c) => (c.id === updatedCust.id ? updatedCust : c)));
        if (bizId !== 'local') {
          await enqueueBusinessSync(bizId, 'customers', updatedCust.id, updatedCust);
        }
      }

      if (bizId !== 'local') {
        await enqueueBusinessSync(bizId, 'orders', record.id, record);
        if (user?.uid && navigator.onLine && (order.version || 0) === 0) {
          void emitBusinessNotificationEvent({
            businessId: bizId,
            actorUid: user.uid,
            type: 'new_order',
            dedupeKey: `new_order_${record.id}`,
            orderId: record.id,
            entityRef: record.orderNumber,
            targetScreen: 'sales_orders',
            title: `New Delivery ${record.orderNumber}`,
            body: `A new delivery was created for ${record.customerName}.`,
          });
        }
      }
    },
    [workspaceId, user?.uid]
  );

  const convertOrderToSale = useCallback(
    async (
      orderId: string,
      options?: { deductInventory?: boolean; markFulfilledNow?: boolean; delivery?: Delivery | null }
    ): Promise<{ order: Order; sale: Sale; alreadyConverted: boolean }> => {
      const bizId = workspaceId;
      const actorUid = user?.uid || 'local';
      const actorName = user?.displayName || activeMembership?.displayName || 'Business';

      const targetOrder = (await localDb.getOrder(orderId)) || orders.find((o) => o.id === orderId);
      if (!targetOrder) throw new Error('Order not found.');

      const existingSale = targetOrder.saleId
        ? (await localDb.getSale(targetOrder.saleId)) || sales.find((s) => s.id === targetOrder.saleId) || null
        : null;
      const linkedDelivery =
        options?.delivery ||
        (targetOrder.deliveryId
          ? (await localDb.getDelivery(targetOrder.deliveryId)) ||
            deliveries.find((d) => d.id === targetOrder.deliveryId) ||
            null
          : null);

      const conversion = buildConvertedSaleFromOrder({
        order: targetOrder,
        existingSale,
        delivery: linkedDelivery,
        actorUid,
        actorName,
        products,
        existingMovements: inventoryMovements,
        deductInventory: options?.deductInventory,
        markFulfilledNow: options?.markFulfilledNow ?? true,
      });

      if (conversion.alreadyConverted) {
        return { order: conversion.order, sale: conversion.sale, alreadyConverted: true };
      }

      const updatedDelivery: Delivery | null = linkedDelivery
        ? {
            ...linkedDelivery,
            orderNumber: conversion.order.orderNumber,
            orderTotalMinor: conversion.order.totalMinor,
            orderAmountPaidMinor: conversion.sale.amountPaidMinor,
            amountToCollectMinor: Math.max(0, conversion.order.totalMinor - conversion.sale.amountPaidMinor),
            collectionPendingReconciliation: false,
            reconciledAt: Date.now(),
            reconciledSaleId: conversion.sale.id,
            updatedAt: Date.now(),
            version: (linkedDelivery.version || 1) + 1,
          }
        : null;

      await localDb.convertOrderToSaleLocalAtomic({
        order: conversion.order,
        sale: conversion.sale,
        delivery: updatedDelivery,
        movements: conversion.inventoryMovements,
        updatedProducts: conversion.updatedProducts,
      });

      setOrders((prev) =>
        [conversion.order, ...prev.filter((o) => o.id !== conversion.order.id)].sort((a, b) => b.createdAt - a.createdAt)
      );
      setSales((prev) =>
        [conversion.sale, ...prev.filter((s) => s.id !== conversion.sale.id)].sort((a, b) => b.createdAt - a.createdAt)
      );
      if (updatedDelivery) {
        setDeliveries((prev) =>
          [updatedDelivery, ...prev.filter((d) => d.id !== updatedDelivery.id)].sort((a, b) => b.createdAt - a.createdAt)
        );
      }
      if (conversion.inventoryMovements.length > 0) {
        const mvIds = new Set(conversion.inventoryMovements.map((m) => m.id));
        setInventoryMovements((prev) =>
          [...conversion.inventoryMovements, ...prev.filter((m) => !mvIds.has(m.id))].sort((a, b) => b.timestamp - a.timestamp)
        );
      }
      if (conversion.updatedProducts.length > 0) {
        const pMap = new Map(conversion.updatedProducts.map((p) => [p.id, p]));
        setProducts((prev) =>
          prev.map((p) => pMap.get(p.id) || p).sort((a, b) => a.name.localeCompare(b.name))
        );
      }

      if (bizId !== 'local') {
        await enqueueBusinessSync(bizId, 'orders', conversion.order.id, conversion.order);
        await enqueueBusinessSync(bizId, 'sales', conversion.sale.id, conversion.sale);
        if (updatedDelivery) {
          await enqueueBusinessSync(bizId, 'deliveries', updatedDelivery.id, updatedDelivery);
        }
        for (const p of conversion.updatedProducts) {
          await enqueueBusinessSync(bizId, 'products', p.id, p);
        }
        for (const mv of conversion.inventoryMovements) {
          await enqueueBusinessSync(bizId, 'inventoryMovements', mv.id, mv);
        }
      }

      return { order: conversion.order, sale: conversion.sale, alreadyConverted: false };
    },
    [workspaceId, user?.uid, user?.displayName, activeMembership?.displayName, orders, sales, deliveries, products, inventoryMovements]
  );

  const recordOrderPayment = useCallback(
    async (
      orderId: string,
      record: PaymentRecord
    ): Promise<{ order: Order; applied: boolean; alreadyApplied: boolean; overpaymentMinor: number }> => {
      const bizId = workspaceId;
      const targetOrder = (await localDb.getOrder(orderId)) || orders.find((o) => o.id === orderId);
      if (!targetOrder) throw new Error('Order not found.');
      if (targetOrder.status === 'cancelled') {
        throw new Error('Cannot record payments on a cancelled order.');
      }
      if (targetOrder.saleId) {
        throw new Error('This order has already been converted to a sale. Record payment on its linked sale instead.');
      }

      const applied = applyPaymentRecordIdempotent({
        totalMinor: targetOrder.totalMinor,
        existingPayments: targetOrder.paymentHistory || [],
        existingAmountPaidMinor: targetOrder.amountPaidMinor || 0,
        record: { ...record, businessId: bizId, orderId, source: record.source || 'order' },
      });

      if (applied.alreadyApplied) {
        return { order: targetOrder, applied: false, alreadyApplied: true, overpaymentMinor: 0 };
      }

      const now = Date.now();
      const { evaluateOrderPaymentTrust } = await import('./deliveryWorkflow');
      const nextTrust = evaluateOrderPaymentTrust({
        ...targetOrder,
        paymentHistory: applied.paymentHistory,
        amountPaidMinor: applied.amountPaidMinor,
      });
      const updatedOrder: Order = {
        ...targetOrder,
        paymentHistory: applied.paymentHistory,
        amountPaidMinor: applied.amountPaidMinor,
        paymentStatus: applied.paymentStatus,
        paymentVerificationStatus: nextTrust.verificationStatus,
        updatedAt: now,
        version: (targetOrder.version || 1) + 1,
      };

      const updatedCust = await localDb.putOrderWithBalanceAtomic(
        updatedOrder,
        applied.customerBalanceDeltaMinor
      );

      setOrders((prev) =>
        [updatedOrder, ...prev.filter((o) => o.id !== updatedOrder.id)].sort((a, b) => b.createdAt - a.createdAt)
      );
      if (updatedCust) {
        setCustomers((prev) => prev.map((c) => (c.id === updatedCust.id ? updatedCust : c)));
      }

      // Sync linked open delivery's amountToCollectMinor & verification gate
      const rawLinkedDel = targetOrder.deliveryId
        ? (await localDb.getDelivery(targetOrder.deliveryId)) ||
          deliveries.find((d) => d.id === targetOrder.deliveryId)
        : undefined;
      const linkedDel =
        rawLinkedDel && !['completed', 'cancelled'].includes(rawLinkedDel.status)
          ? rawLinkedDel
          : undefined;
      let updatedDelivery: Delivery | null = null;
      if (linkedDel) {
        updatedDelivery = {
          ...linkedDel,
          orderNumber: updatedOrder.orderNumber,
          orderTotalMinor: updatedOrder.totalMinor,
          orderAmountPaidMinor: updatedOrder.amountPaidMinor,
          amountToCollectMinor: Math.max(0, updatedOrder.totalMinor - applied.amountPaidMinor),
          advancePaymentVerified: nextTrust.advanceFullyVerified,
          paymentVerificationStatus: nextTrust.verificationStatus,
          dispatchBlockedReason:
            linkedDel.riderRelation === 'external_rider' && !nextTrust.advanceFullyVerified
              ? 'Advance payment directly to the business M-Pesa Till/Paybill must be verified before dispatch.'
              : null,
          updatedAt: now,
          version: (linkedDel.version || 1) + 1,
        };
        await localDb.putDelivery(updatedDelivery);
        setDeliveries((prev) =>
          [updatedDelivery!, ...prev.filter((d) => d.id !== updatedDelivery!.id)].sort((a, b) => b.createdAt - a.createdAt)
        );
      }

      if (bizId !== 'local') {
        await enqueueBusinessSync(bizId, 'orders', updatedOrder.id, updatedOrder);
        if (updatedCust) await enqueueBusinessSync(bizId, 'customers', updatedCust.id, updatedCust);
        if (updatedDelivery) await enqueueBusinessSync(bizId, 'deliveries', updatedDelivery.id, updatedDelivery);
        if (user?.uid && navigator.onLine && applied.applied) {
          const isAwaiting = record.verificationStatus === 'awaiting_verification';
          void emitBusinessNotificationEvent({
            businessId: bizId,
            actorUid: user.uid,
            type:
              record.type === 'refund'
                ? 'order_refunded'
                : isAwaiting
                  ? 'payment_submitted'
                  : 'payment_recorded',
            dedupeKey: `${record.type === 'refund' ? 'refund' : 'payment'}_${record.id}`,
            orderId: updatedOrder.id,
            deliveryId: updatedDelivery?.id,
            entityRef: updatedOrder.orderNumber,
            targetScreen: updatedDelivery ? 'delivery_detail' : 'sales_orders',
            title:
              record.type === 'refund'
                ? `Refund Recorded (${updatedOrder.orderNumber})`
                : isAwaiting
                  ? `Payment Awaiting Verification (${updatedOrder.orderNumber})`
                  : `Payment Recorded (${updatedOrder.orderNumber})`,
            body: isAwaiting
              ? 'A payment reference was submitted and needs business verification.'
              : 'Open DeliverPin to review updated payment status.',
          });
        }
      }

      return {
        order: updatedOrder,
        applied: applied.applied,
        alreadyApplied: false,
        overpaymentMinor: applied.overpaymentMinor,
      };
    },
    [workspaceId, orders, deliveries]
  );

  const recordSalePayment = useCallback(
    async (
      saleId: string,
      record: PaymentRecord
    ): Promise<{ sale: Sale; applied: boolean; alreadyApplied: boolean; overpaymentMinor: number }> => {
      const bizId = workspaceId;
      const targetSale = sales.find((s) => s.id === saleId);
      if (!targetSale) throw new Error('Sale not found.');

      const mergedExisting = (() => {
        const seen = new Set<string>();
        const out: PaymentRecord[] = [];
        for (const p of [...(targetSale.splitPayments || []), ...(targetSale.paymentHistory || [])]) {
          if (!p || !p.id || seen.has(p.id)) continue;
          seen.add(p.id);
          out.push(p);
        }
        return out;
      })();

      const applied = applyPaymentRecordIdempotent({
        totalMinor: targetSale.totalMinor,
        existingPayments: mergedExisting,
        existingAmountPaidMinor: targetSale.amountPaidMinor || 0,
        record: { ...record, businessId: bizId, saleId, orderId: targetSale.orderId || null, source: record.source || 'sale' },
      });

      if (applied.alreadyApplied) {
        return { sale: targetSale, applied: false, alreadyApplied: true, overpaymentMinor: 0 };
      }

      const now = Date.now();
      const updatedSale: Sale = {
        ...targetSale,
        paymentHistory: applied.paymentHistory,
        amountPaidMinor: applied.amountPaidMinor,
        paymentStatus: applied.paymentStatus,
        updatedAt: now,
        version: (targetSale.version || 1) + 1,
      };

      const updatedCust = await localDb.putSaleWithBalanceAtomic(
        updatedSale,
        applied.customerBalanceDeltaMinor
      );
      setSales((prev) =>
        [updatedSale, ...prev.filter((s) => s.id !== updatedSale.id)].sort((a, b) => b.createdAt - a.createdAt)
      );
      if (updatedCust) {
        setCustomers((prev) => prev.map((c) => (c.id === updatedCust.id ? updatedCust : c)));
      }

      // Mirror payment status onto originating order if linked
      let updatedOrder: Order | null = null;
      if (targetSale.orderId) {
        const origOrder = orders.find((o) => o.id === targetSale.orderId);
        if (origOrder) {
          updatedOrder = {
            ...origOrder,
            paymentHistory: applied.paymentHistory,
            amountPaidMinor: applied.amountPaidMinor,
            paymentStatus: applied.paymentStatus,
            updatedAt: now,
            version: (origOrder.version || 1) + 1,
          };
          await localDb.putOrder(updatedOrder);
          setOrders((prev) =>
            [updatedOrder!, ...prev.filter((o) => o.id !== updatedOrder!.id)].sort((a, b) => b.createdAt - a.createdAt)
          );
        }
      }

      if (bizId !== 'local') {
        await enqueueBusinessSync(bizId, 'sales', updatedSale.id, updatedSale);
        if (updatedCust) await enqueueBusinessSync(bizId, 'customers', updatedCust.id, updatedCust);
        if (updatedOrder) await enqueueBusinessSync(bizId, 'orders', updatedOrder.id, updatedOrder);
      }

      return {
        sale: updatedSale,
        applied: applied.applied,
        alreadyApplied: false,
        overpaymentMinor: applied.overpaymentMinor,
      };
    },
    [workspaceId, sales, orders]
  );

  const adjustSaleHistoricalCost = useCallback(
    async (
      saleId: string,
      lineItemId: string,
      newUnitCostMinor: number,
      reason: string
    ): Promise<Sale> => {
      const bizId = workspaceId;
      // Enforce role & permission restriction: riders can never adjust financial costs
      if (isRider || (!isOwner && !permissions.canManageSales && !permissions.canViewFinancialReports)) {
        throw new Error('You do not have permission to adjust historical sale costs.');
      }
      const targetSale = sales.find((s) => s.id === saleId);
      if (!targetSale) throw new Error('Sale not found.');
      if (targetSale.deletedAt) throw new Error('Cannot adjust cost on a deleted sale.');

      const actorUid = user?.uid || 'local';
      const actorName =
        activeMembership?.displayName || user?.displayName || user?.email || (bizId === 'local' ? 'Local User' : 'Authorized User');

      const { updatedSale } = applyHistoricalCostAdjustment(
        targetSale,
        { lineItemId, newUnitCostMinor, reason },
        { uid: actorUid, name: actorName }
      );

      // Accounting correction ONLY: persists strictly to sales store (never products, inventoryMovements, or customers)
      await localDb.putSale(updatedSale);
      setSales((prev) =>
        [updatedSale, ...prev.filter((s) => s.id !== updatedSale.id)].sort((a, b) => b.createdAt - a.createdAt)
      );

      if (bizId !== 'local') {
        await enqueueBusinessSync(bizId, 'sales', updatedSale.id, updatedSale);
      }

      return updatedSale;
    },
    [workspaceId, sales, isOwner, isRider, permissions.canManageSales, permissions.canViewFinancialReports, activeMembership?.displayName, user?.uid, user?.displayName, user?.email]
  );

  const cancelOrder = useCallback(
    async (orderId: string, reason?: string): Promise<Order> => {
      const bizId = workspaceId;
      const targetOrder = orders.find((o) => o.id === orderId);
      if (!targetOrder) throw new Error('Order not found.');
      if (targetOrder.saleId) {
        throw new Error('Cannot cancel an order that has already been converted to a sale. Record a refund on the sale instead.');
      }
      if (targetOrder.status === 'cancelled') return targetOrder;

      const delta = computeCustomerBalanceDeltaForOrderCancel(targetOrder);
      const now = Date.now();
      const updatedOrder: Order = {
        ...targetOrder,
        status: 'cancelled',
        cancelledAt: now,
        cancelledBy: user?.uid || 'local',
        cancelReason: reason?.trim() || 'Cancelled',
        updatedAt: now,
        version: (targetOrder.version || 1) + 1,
      };

      const updatedCust = await localDb.putOrderWithBalanceAtomic(updatedOrder, delta);
      setOrders((prev) =>
        [updatedOrder, ...prev.filter((o) => o.id !== updatedOrder.id)].sort((a, b) => b.createdAt - a.createdAt)
      );
      if (updatedCust) {
        setCustomers((prev) => prev.map((c) => (c.id === updatedCust.id ? updatedCust : c)));
      }

      if (bizId !== 'local') {
        await enqueueBusinessSync(bizId, 'orders', updatedOrder.id, updatedOrder);
        if (user?.uid && navigator.onLine) {
          void emitBusinessNotificationEvent({
            businessId: bizId,
            actorUid: user.uid,
            type: 'order_cancelled',
            dedupeKey: `order_cancelled_${updatedOrder.id}_${updatedOrder.version}`,
            orderId: updatedOrder.id,
            entityRef: updatedOrder.orderNumber,
            targetScreen: 'sales_orders',
            title: `Order Cancelled (${updatedOrder.orderNumber})`,
            body: `An order was cancelled. Open DeliverPin for details.`,
          });
        }
        if (updatedCust) await enqueueBusinessSync(bizId, 'customers', updatedCust.id, updatedCust);
      }

      return updatedOrder;
    },
    [workspaceId, orders, user?.uid]
  );

  const submitRiderDeliveryHandover = useCallback(
    async (input: {
      delivery: Delivery;
      deliveryOutcome: DeliveryOutcome;
      collectionOutcome: DeliveryCollectionOutcome;
      collections: DeliveryCollectionRecord[];
      recipientConfirmationName: string;
      completionNotes: string;
      handoverConfirmedAt: number;
    }): Promise<{ updatedDelivery: Delivery; synced: boolean }> => {
      const actor = {
        uid: user?.uid || 'local',
        name: user?.displayName || activeMembership?.displayName || 'Rider',
      };
      if (input.delivery.assignedToUid && input.delivery.assignedToUid !== actor.uid && input.delivery.externalRiderUid !== actor.uid) {
        throw new Error('Only the assigned delivery person can record handover and payment for this delivery.');
      }
      const isExternal =
        input.delivery.riderRelation === 'external_rider' ||
        input.delivery.assignmentMode === 'external_rider';
      if (isExternal && input.collections.some((c) => c.method === 'cash' && c.amountMinor > 0)) {
        throw new Error('External riders cannot collect business cash. Customer must pay directly to your business M-Pesa Till or Paybill.');
      }
      const isCompleted = input.deliveryOutcome === 'completed';
      const collectedTotalMinor = input.collections.reduce(
        (sum, c) => sum + (Number.isFinite(c.amountMinor) && c.amountMinor > 0 ? Math.round(c.amountMinor) : 0),
        0
      );
      const hasAwaitingVerification =
        input.collectionOutcome === 'awaiting_verification' ||
        input.collections.some(
          (c) =>
            c.verificationStatus === 'awaiting_verification' ||
            (c.method === 'mpesa' && c.amountMinor > 0 && c.verificationType !== 'trusted_api')
        );
      const isOwnerSelf =
        input.delivery.riderRelation === 'owner_self' ||
        input.delivery.assignmentMode === 'owner_self';
      const nextStatus: Delivery['status'] = !isCompleted
        ? 'failed'
        : hasAwaitingVerification ||
            (!isOwnerSelf && collectedTotalMinor > 0 && input.collectionOutcome !== 'already_paid')
          ? 'payment_pending_verification'
          : 'completed';
      const now = Date.now();

      const localDelivery: Delivery = {
        ...input.delivery,
        status: nextStatus,
        ...(nextStatus === 'completed' ? { completedAt: now } : {}),
        handoverConfirmedAt: input.handoverConfirmedAt,
        deliveryOutcome: input.deliveryOutcome,
        collectionOutcome: input.collectionOutcome,
        collectedTotalMinor,
        paymentVerificationStatus: hasAwaitingVerification
          ? 'awaiting_verification'
          : input.delivery.paymentVerificationStatus,
        collectionPendingReconciliation: Boolean(input.delivery.orderId) && (isCompleted || collectedTotalMinor > 0),
        recipientConfirmationName: input.recipientConfirmationName.trim(),
        completionNotes: input.completionNotes.trim(),
        updatedAt: now,
        version: (input.delivery.version || 1) + 1,
      };

      // Always persist locally first so offline submissions are NEVER lost
      await localDb.putDeliveryWithCollectionsAtomic(localDelivery, input.collections);
      setDeliveries((prev) =>
        [localDelivery, ...prev.filter((d) => d.id !== localDelivery.id)].sort((a, b) => b.createdAt - a.createdAt)
      );
      if (input.collections.length > 0) {
        const colIds = new Set(input.collections.map((c) => c.id));
        setDeliveryCollections((prev) =>
          [...input.collections, ...prev.filter((c) => !colIds.has(c.id))].sort((a, b) => b.recordedAt - a.recordedAt)
        );
      }

      if (workspaceId === 'local') {
        return { updatedDelivery: localDelivery, synced: true };
      }

      const result = await submitRiderDeliveryCompletionWithCollection({
        ...input,
        actor,
      });

      // Keep local IndexedDB & React state strictly aligned with the committed server status
      if (result.synced && result.updatedDelivery) {
        await localDb.putDelivery(result.updatedDelivery);
        setDeliveries((prev) =>
          [result.updatedDelivery, ...prev.filter((d) => d.id !== result.updatedDelivery.id)].sort((a, b) => b.createdAt - a.createdAt)
        );
      }

      if (navigator.onLine && user?.uid && activeBusiness?.id) {
        void emitBusinessNotificationEvent({
          businessId: activeBusiness.id,
          actorUid: user.uid,
          type: isCompleted ? 'handover_completed' : 'handover_failed',
          dedupeKey: `${isCompleted ? 'handover_ok' : 'handover_fail'}_${localDelivery.id}_${localDelivery.version}`,
          deliveryId: localDelivery.id,
          orderId: localDelivery.orderId || undefined,
          assignedToUid: localDelivery.assignedToUid,
          entityRef: localDelivery.deliveryNumber,
          targetScreen: 'delivery_detail',
          title: isCompleted
            ? `Delivery Handed Over (${localDelivery.deliveryNumber})`
            : `Delivery Issue (${localDelivery.deliveryNumber})`,
          body: isCompleted
            ? `Handover confirmed. Open DeliverPin to review and record sale.`
            : `A delivery could not be completed. Open DeliverPin for details.`,
        });
      }

      if (!result.synced) {
        await enqueueBusinessSync(workspaceId, 'deliveries', result.updatedDelivery.id, result.updatedDelivery);
        for (const col of input.collections) {
          await enqueueBusinessSync(workspaceId, 'deliveryCollections', col.id, col);
        }
      }
      return result;
    },
    [workspaceId, user?.uid, user?.displayName, activeMembership?.displayName, activeBusiness?.id]
  );

  const reconcileDeliveryToOrderAndSale = useCallback(
    async (
      deliveryId: string,
      options?: { deductInventory?: boolean; deliveryOverride?: Delivery | null }
    ): Promise<{
      order: Order;
      sale: Sale;
      delivery: Delivery;
      alreadyConverted: boolean;
      orderRecoveredFromLocal?: boolean;
    }> => {
      const bizId = workspaceId;
      const actor = {
        uid: user?.uid || 'local',
        name: user?.displayName || activeMembership?.displayName || 'Business',
      };
      const storedDel =
        (await localDb.getDelivery(deliveryId)) || deliveries.find((d) => d.id === deliveryId) || null;
      const targetDel = mergeDeliveryStateForReconciliation(storedDel, options?.deliveryOverride ?? null);
      if (!targetDel) throw new Error('Delivery not found.');
      if (!targetDel.orderId) throw new Error('This delivery is not linked to an order.');

      // Merge fresh IndexedDB collections with in-memory React state (deduplicated by ID)
      const storedCols = await localDb.listDeliveryCollectionsByDelivery(deliveryId).catch(() => []);
      const colMap = new Map<string, DeliveryCollectionRecord>();
      for (const c of storedCols) colMap.set(c.id, c);
      for (const c of deliveryCollections.filter((r) => r.deliveryId === deliveryId)) {
        if (!colMap.has(c.id)) colMap.set(c.id, c);
      }
      const cols = [...colMap.values()];
      const localOrderCandidate =
        (await localDb.getOrder(targetDel.orderId)) ||
        orders.find((o) => o.id === targetDel.orderId) ||
        null;

      const persistReconciliationError = async (errMsg: string) => {
        const preserved: Delivery = {
          ...targetDel,
          reconciliationError: errMsg.slice(0, 400),
          updatedAt: Date.now(),
        };
        await localDb.putDelivery(preserved).catch(() => {});
        setDeliveries((prev) =>
          [preserved, ...prev.filter((d) => d.id !== preserved.id)].sort((a, b) => b.createdAt - a.createdAt)
        );
      };

      // Prefer atomic Firestore two-phase fulfil+convert when online in a cloud business
      if (bizId !== 'local' && isOnline && user) {
        try {
          const res = await reconcileDeliveryToOrderAndSaleAtomic({
            businessId: bizId,
            delivery: targetDel,
            collections: cols,
            actor,
            localOrderCandidate,
            deductInventory: options?.deductInventory,
            products,
            existingMovements: inventoryMovements,
          });

          const markedCols = cols.map((c) => ({
            ...c,
            reconciledAt: res.delivery.reconciledAt || Date.now(),
            reconciledSaleId: res.sale.id,
          }));
          const updatedCust = await localDb.convertOrderToSaleLocalAtomic({
            order: res.order,
            sale: res.sale,
            delivery: res.delivery,
            collectionsToMarkReconciled: markedCols,
            customerBalanceDeltaMinor: res.customerBalanceDeltaMinor,
            movements: res.inventoryMovements,
            updatedProducts: res.updatedProducts,
          });
          // Clear any superseded queued outbox items for the already-committed order/sale/delivery/customer
          await removePendingSyncForEntity(bizId, 'orders', res.order.id, res.order.version);
          await removePendingSyncForEntity(bizId, 'sales', res.sale.id, res.sale.version);
          await removePendingSyncForEntity(bizId, 'deliveries', res.delivery.id, res.delivery.version);
          if (res.serverCustomerVersion !== null && res.order.customerId) {
            await removePendingSyncForEntity(
              bizId,
              'customers',
              res.order.customerId,
              res.serverCustomerVersion
            );
          }

          setOrders((prev) => [res.order, ...prev.filter((o) => o.id !== res.order.id)].sort((a, b) => b.createdAt - a.createdAt));
          setSales((prev) => [res.sale, ...prev.filter((s) => s.id !== res.sale.id)].sort((a, b) => b.createdAt - a.createdAt));
          setDeliveries((prev) => [res.delivery, ...prev.filter((d) => d.id !== res.delivery.id)].sort((a, b) => b.createdAt - a.createdAt));
          if (markedCols.length > 0) {
            const map = new Map(markedCols.map((c) => [c.id, c]));
            setDeliveryCollections((prev) => prev.map((c) => map.get(c.id) || c));
          }
          if (updatedCust) {
            setCustomers((prev) => prev.map((c) => (c.id === updatedCust.id ? updatedCust : c)));
          }
          if (res.inventoryMovements.length > 0) {
            const mvIds = new Set(res.inventoryMovements.map((m) => m.id));
            setInventoryMovements((prev) =>
              [...res.inventoryMovements, ...prev.filter((m) => !mvIds.has(m.id))].sort((a, b) => b.timestamp - a.timestamp)
            );
          }
          if (res.updatedProducts.length > 0) {
            const pMap = new Map(res.updatedProducts.map((p) => [p.id, p]));
            setProducts((prev) => prev.map((p) => pMap.get(p.id) || p).sort((a, b) => a.name.localeCompare(b.name)));
          }
          return {
            order: res.order,
            sale: res.sale,
            delivery: res.delivery,
            alreadyConverted: res.alreadyConverted,
            orderRecoveredFromLocal: res.orderRecoveredFromLocal,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await persistReconciliationError(msg);
          throw err;
        }
      }

      // Offline / local fallback: strict link check + atomic IndexedDB conversion + dependency-ordered queue sync
      if (!localOrderCandidate) {
        const msg = buildUnrecoverableOrderErrorMessage(targetDel.orderId, targetDel.deliveryNumber);
        await persistReconciliationError(msg);
        throw new Error(msg);
      }
      const localCheck = validateOrderMatchesDelivery({
        order: localOrderCandidate,
        delivery: targetDel,
        businessId: bizId,
      });
      if (!localCheck.ok) {
        await persistReconciliationError(localCheck.message);
        throw new Error(localCheck.message);
      }
      const targetOrder = localOrderCandidate;

      let workingPayments = [...(targetOrder.paymentHistory || [])];
      let workingPaid = targetOrder.amountPaidMinor || 0;
      let totalCustomerBalanceDelta = 0;

      for (const col of cols) {
        if (col.amountMinor <= 0) continue;
        const payRec = deliveryCollectionToPaymentRecord(col, targetOrder.saleId);
        const applied = applyPaymentRecordIdempotent({
          totalMinor: targetOrder.totalMinor,
          existingPayments: workingPayments,
          existingAmountPaidMinor: workingPaid,
          record: payRec,
        });
        workingPayments = applied.paymentHistory;
        workingPaid = applied.amountPaidMinor;
        totalCustomerBalanceDelta += applied.customerBalanceDeltaMinor;
      }

      const deterministicSaleId = getDeterministicSaleIdForOrder(targetOrder.id);
      const rawExistingSale = targetOrder.saleId
        ? (await localDb.getSale(targetOrder.saleId)) || sales.find((s) => s.id === targetOrder.saleId) || null
        : (await localDb.getSale(deterministicSaleId)) ||
          sales.find((s) => s.orderId === targetOrder.id && s.businessId === bizId) ||
          null;
      const existingSale =
        rawExistingSale &&
        rawExistingSale.businessId === bizId &&
        rawExistingSale.orderId === targetOrder.id
          ? rawExistingSale
          : null;

      let orderForConversion: Order = {
        ...targetOrder,
        deliveryRequired: true,
        deliveryId: targetOrder.deliveryId || targetDel.id,
        saleId: targetOrder.saleId || existingSale?.id || null,
        saleNumber: targetOrder.saleNumber || existingSale?.saleNumber || null,
        paymentHistory: workingPayments,
        amountPaidMinor: workingPaid,
        deliveryCompletedAt: targetDel.completedAt || targetDel.handoverConfirmedAt || Date.now(),
      };

      // Explicit Step 2–4: Verify successful handover, persist order as fulfilled, and confirm commitment
      // before converting to a sale (unless already converted to `existingSale`).
      if (!existingSale) {
        try {
          const { order: fulfilledOrder, changed } = fulfilOrderBeforeSaleConversion({
            order: orderForConversion,
            delivery: targetDel,
            actorUid: actor.uid,
            actorName: actor.name,
          });
          if (changed || totalCustomerBalanceDelta !== 0) {
            await localDb.putOrder(fulfilledOrder);
          }
          const verifiedOrder = await localDb.getOrder(fulfilledOrder.id);
          if (!verifiedOrder || verifiedOrder.status !== 'fulfilled') {
            throw new Error(
              `Order ${targetOrder.orderNumber} could not be persisted as fulfilled before sale conversion.`
            );
          }
          orderForConversion = verifiedOrder;
        } catch (fulfilErr) {
          const msg = fulfilErr instanceof Error ? fulfilErr.message : String(fulfilErr);
          await persistReconciliationError(msg);
          throw fulfilErr;
        }
      }

      const conversion = buildConvertedSaleFromOrder({
        order: orderForConversion,
        existingSale,
        delivery: targetDel,
        actorUid: actor.uid,
        actorName: actor.name,
        products,
        existingMovements: inventoryMovements,
        deductInventory: options?.deductInventory,
        markFulfilledNow: false,
      });

      const finalDelivery: Delivery = {
        ...targetDel,
        orderNumber: conversion.order.orderNumber,
        orderTotalMinor: conversion.order.totalMinor,
        orderAmountPaidMinor: workingPaid,
        amountToCollectMinor: Math.max(0, conversion.order.totalMinor - workingPaid),
        collectionPendingReconciliation: false,
        reconciledAt: Date.now(),
        reconciledSaleId: conversion.sale.id,
        reconciliationError: null,
        updatedAt: Date.now(),
        version: (targetDel.version || 1) + 1,
      };
      const markedCols = cols.map((c) => ({
        ...c,
        reconciledAt: finalDelivery.reconciledAt,
        reconciledSaleId: conversion.sale.id,
      }));
      const updatedCust = await localDb.convertOrderToSaleLocalAtomic({
        order: conversion.order,
        sale: conversion.sale,
        delivery: finalDelivery,
        collectionsToMarkReconciled: markedCols,
        customerBalanceDeltaMinor: totalCustomerBalanceDelta,
        movements: conversion.inventoryMovements,
        updatedProducts: conversion.updatedProducts,
      });

      setOrders((prev) => [conversion.order, ...prev.filter((o) => o.id !== conversion.order.id)].sort((a, b) => b.createdAt - a.createdAt));
      setSales((prev) => [conversion.sale, ...prev.filter((s) => s.id !== conversion.sale.id)].sort((a, b) => b.createdAt - a.createdAt));
      setDeliveries((prev) => [finalDelivery, ...prev.filter((d) => d.id !== finalDelivery.id)].sort((a, b) => b.createdAt - a.createdAt));
      if (markedCols.length > 0) {
        const map = new Map(markedCols.map((c) => [c.id, c]));
        setDeliveryCollections((prev) => prev.map((c) => map.get(c.id) || c));
      }
      if (updatedCust) {
        setCustomers((prev) => prev.map((c) => (c.id === updatedCust.id ? updatedCust : c)));
      }
      if (conversion.inventoryMovements.length > 0) {
        const mvIds = new Set(conversion.inventoryMovements.map((m) => m.id));
        setInventoryMovements((prev) =>
          [...conversion.inventoryMovements, ...prev.filter((m) => !mvIds.has(m.id))].sort((a, b) => b.timestamp - a.timestamp)
        );
      }
      if (conversion.updatedProducts.length > 0) {
        const pMap = new Map(conversion.updatedProducts.map((p) => [p.id, p]));
        setProducts((prev) => prev.map((p) => pMap.get(p.id) || p).sort((a, b) => a.name.localeCompare(b.name)));
      }
      if (bizId !== 'local') {
        await enqueueOrderAndLinkedDeliverySync(
          bizId,
          conversion.order as unknown as { id: string } & Record<string, unknown>,
          finalDelivery as unknown as { id: string } & Record<string, unknown>,
          updatedCust
            ? (updatedCust as unknown as { id: string } & Record<string, unknown>)
            : null
        );
        await enqueueBusinessSync(bizId, 'sales', conversion.sale.id, conversion.sale);
        for (const p of conversion.updatedProducts) {
          await enqueueBusinessSync(bizId, 'products', p.id, p);
        }
        for (const mv of conversion.inventoryMovements) {
          await enqueueBusinessSync(bizId, 'inventoryMovements', mv.id, mv);
        }
        if (user?.uid && navigator.onLine && !conversion.alreadyConverted) {
          void emitBusinessNotificationEvent({
            businessId: bizId,
            actorUid: user.uid,
            type: 'reconciliation_completed',
            dedupeKey: `reconciled_${finalDelivery.id}_${conversion.sale.id}`,
            deliveryId: finalDelivery.id,
            orderId: conversion.order.id,
            saleId: conversion.sale.id,
            entityRef: conversion.sale.saleNumber,
            targetScreen: 'sales_sales',
            title: `Sale Recorded (${conversion.sale.saleNumber})`,
            body: `Delivery ${finalDelivery.deliveryNumber} was reconciled to a sale.`,
          });
        }
      }

      return {
        order: conversion.order,
        sale: conversion.sale,
        delivery: finalDelivery,
        alreadyConverted: conversion.alreadyConverted,
        orderRecoveredFromLocal: false,
      };
    },
    [workspaceId, user, isOnline, activeMembership?.displayName, deliveries, deliveryCollections, orders, sales, products, inventoryMovements]
  );

  const saveDelivery = useCallback(
    async (delivery: Delivery) => {
      const bizId = workspaceId;
      const record: Delivery = {
        ...delivery,
        businessId: bizId,
        createdBy: delivery.createdBy || user?.uid || 'local',
        updatedAt: Date.now(),
        version: (delivery.version || 0) + 1,
      };
      await localDb.putDelivery(record);
      setDeliveries((prev) =>
        [record, ...prev.filter((d) => d.id !== record.id)].sort((a, b) => b.createdAt - a.createdAt)
      );
      if (bizId !== 'local') {
        await enqueueBusinessSync(bizId, 'deliveries', record.id, record);
      }
    },
    [workspaceId, user?.uid]
  );

  const persistDeliveryLocally = useCallback(async (delivery: Delivery) => {
    await localDb.putDelivery(delivery);
    setDeliveries((prev) =>
      [delivery, ...prev.filter((d) => d.id !== delivery.id)].sort((a, b) => b.createdAt - a.createdAt)
    );
  }, []);

  const saveBusinessProfile = useCallback(
    async (profile: BusinessProfile) => {
      const bizId = workspaceId;
      const record: BusinessProfile = {
        ...profile,
        businessId: bizId,
        updatedAt: Date.now(),
        updatedBy: user?.uid || 'local',
      };
      await localDb.putBusinessProfile(record);
      setBusinessProfile(record);
      if (bizId !== 'local') {
        await enqueueBusinessSync(bizId, 'businessProfile', 'profile', record);
      }
    },
    [workspaceId, user?.uid]
  );

  const saveDepotLocation = useCallback(
    async (depot: DepotLocation) => {
      const bizId = workspaceId;
      const record: DepotLocation = {
        ...depot,
        businessId: bizId,
        updatedAt: Date.now(),
        updatedBy: user?.uid || 'local',
      };
      await localDb.putDepotLocation(record);
      setDepotLocation(record);
      if (bizId !== 'local') {
        await enqueueBusinessSync(bizId, 'depotLocation', 'depot', record);
      }
    },
    [workspaceId, user?.uid]
  );

  // Register/refresh native Android FCM device token for the verified signed-in user
  useEffect(() => {
    if (!isOnline) return;
    const pendingCleanup = getPendingLogoutDeviceCleanup();
    if (pendingCleanup && (!user?.uid || pendingCleanup.uid === user.uid)) {
      void deactivateDevicePushToken(pendingCleanup.uid, pendingCleanup.deviceId).then((ok) => {
        if (ok) clearPendingLogoutDeviceCleanup();
      });
    }
    if (!user?.uid || bootState !== 'authenticated') return;

    let cancelled = false;
    const deviceId = getOrCreatePushDeviceId();
    const isAndroidHost = isNativeAndroidNotificationHost();
    const activeBizIds = memberships
      .filter((m) => m.status === 'active' && !m.removedAt)
      .map((m) => m.businessId);

    const syncToken = async () => {
      const token = getNativeFcmToken();
      if (!token) {
        if (isAndroidHost) {
          refreshNativeFcmToken();
        }
        return;
      }
      const res = await registerDevicePushToken(user.uid, {
        deviceId,
        token,
        platform: isAndroidHost ? 'android' : 'web',
        businessIds: activeBizIds,
      });
      if (cancelled) return;
      if (res.ok) {
        setPushRegistrationState({
          active: true,
          lastRegisteredAt: res.registeredAt ?? Date.now(),
          lastError: null,
        });
      } else {
        setPushRegistrationState((prev) => ({
          ...prev,
          active: false,
          lastError: res.error || 'token_registration_failed',
        }));
      }
    };

    void syncToken();
    const onTokenEvent = () => {
      void syncToken();
    };
    const onPermissionEvent = () => {
      void syncToken();
    };
    window.addEventListener('deliverpin:fcm-token', onTokenEvent);
    window.addEventListener('deliverpin:notification-permission', onPermissionEvent);
    return () => {
      cancelled = true;
      window.removeEventListener('deliverpin:fcm-token', onTokenEvent);
      window.removeEventListener('deliverpin:notification-permission', onPermissionEvent);
    };
  }, [user?.uid, isOnline, bootState, memberships]);

  const updateSettings = useCallback(async (partial: Partial<AppSettings>) => {
    if (partial.theme) {
      applyThemeMode(partial.theme);
    }
    if (partial.textSize) {
      applyTextSize(partial.textSize);
    }
    const next = await localDb.saveSettings(partial);
    setSettings(next);
    if (partial.notificationPreferences || typeof partial.soundAlertsEnabled === 'boolean') {
      const normalized = normalizeNotificationPreferences(
        next.notificationPreferences,
        next.soundAlertsEnabled
      );
      syncNotificationPreferencesToHost(normalized);
      if (user?.uid && navigator.onLine) {
        void saveUserNotificationPreferences(user.uid, normalized);
      }
    }
  }, [user?.uid]);

  const markNotificationRead = useCallback(
    async (id: string) => {
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
      if (activeBusiness?.id) {
        try {
          await updateDoc(doc(db, `businesses/${activeBusiness.id}/notifications`, id), { read: true });
        } catch {
          // Non-fatal
        }
      }
    },
    [activeBusiness?.id]
  );

  const setBusinessDispatchExpiryLocal = useCallback((seconds: number) => {
    setActiveBusiness((prev) => (prev ? { ...prev, dispatchExpirySeconds: seconds } : prev));
  }, []);

  const refreshOfflineDbStatus = useCallback(async () => {
    if (!activeBusiness?.id) {
      setOfflineDbStatus(null);
      return;
    }
    const status = await buildOfflineDatabaseStatus(activeBusiness.id);
    setOfflineDbStatus(status);
    const cf = await localDb.listConflicts(activeBusiness.id, false);
    setConflicts(cf);
  }, [activeBusiness?.id]);

  const resolveConflict = useCallback(
    async (conflictId: string, choice: 'local' | 'remote') => {
      if (!activeBusiness?.id) return;
      await resolveConflictAndApply(conflictId, activeBusiness.id, choice);
      await refreshLocalRecords(activeBusiness.id);
    },
    [activeBusiness?.id, refreshLocalRecords]
  );

  const recordCommunicationLog = useCallback(
    async (entry: Omit<DeliveryCommunicationLog, 'id' | 'businessId' | 'timestamp'>) => {
      const record: DeliveryCommunicationLog = {
        ...entry,
        id: generateId('comm'),
        businessId: workspaceId,
        timestamp: Date.now(),
      };
      await localDb.putCommunicationLog(record);
      return record;
    },
    [workspaceId]
  );

  const getDeliveryCommunications = useCallback(async (deliveryId: string) => {
    return localDb.listCommunicationLogsByDelivery(deliveryId);
  }, []);

  return (
    <AppContext.Provider
      value={{
        bootState,
        bootError,
        isOnline,
        user,
        activeBusiness,
        activeMembership,
        memberships,
        pendingInvitations,
        permissions,
        isOwner,
        isRider,
        isStaff,
        activeTab,
        setActiveTab,
        navSnapshot,
        workspaceId,
        customers,
        products,
        inventoryMovements,
        sales,
        orders,
        expenses,
        csvImports,
        deliveries,
        deliveryCollections,
        businessProfile,
        depotLocation,
        teamMembers,
        teamInvitations,
        riderAvailabilities,
        openDispatches,
        notifications,
        settings,
        syncHealth,
        offlineDbStatus,
        conflicts,
        isOfflineSessionRestored,
        cachedUserDisplay,
        authLoading,
        authError,
        clearAuthError: () => setAuthError(null),
        signInWithGoogle,
        signOutUser,
        createBusiness,
        acceptInvitation,
        declineInvitation,
        selectBusiness,
        finishRiderOnboarding,
        setMyRiderAvailability,
        authInviteOpen,
        authInviteCustomerName,
        dismissAuthInvite,
        pendingMigrationCount,
        confirmLocalMigrationToActiveBusiness,
        skipLocalMigrationKeepLocal,
        saveCustomer,
        removeCustomer,
        getCustomerHistory,
        saveProduct,
        recordInventoryMovement,
        saveSale,
        recordPosSale,
        saveOrder,
        saveOrderWithDelivery,
        verifyOrRejectOrderPayment,
        recordExternalRiderFeeExpense,
        convertOrderToSale,
        recordOrderPayment,
        recordSalePayment,
        adjustSaleHistoricalCost,
        cancelOrder,
        reconcileDeliveryToOrderAndSale,
        submitRiderDeliveryHandover,
        saveExpense,
        saveCsvImportRecord,
        saveSupportReport,
        saveDelivery,
        persistDeliveryLocally,
        saveBusinessProfile,
        saveDepotLocation,
        updateSettings,
        markNotificationRead,
        refreshLocalRecords,
        triggerOpenAuthInvite,
        setBusinessDispatchExpiryLocal,
        resolveConflict,
        refreshOfflineDbStatus,
        recordCommunicationLog,
        getDeliveryCommunications,
        posLockActive,
        setPosLockActive,
        posRecoveryState,
        posRecoveryBusy,
        posRecoveryError,
        posReverifyRequiredBusinessId,
        clearPosReverifyRequired,
        hasLinkedGoogleAccount,
        triggerPosSecurityEscalation,
        completeGoogleRecovery,
        linkGoogleAccountForPosSecurity,
        pushRegistrationState,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};
