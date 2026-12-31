/**
 * DeliverPin Centralized WhatsApp-Style Hierarchical Navigation Manager
 *
 * Core Rules:
 * - Global authenticated root: 'home' (Pin Here). (Riders use 'deliveries' as their allowed root.)
 * - Every major section owns an INDEPENDENT internal navigation stack, isolated per workspaceId.
 * - Switching between major sections NEVER pushes the previous section onto the destination stack.
 * - Pressing Back follows this exact single-step priority:
 *     0. Mandatory security recovery / POS lock guard
 *     1. Close the actual topmost active overlay (LIFO: e.g., a GlassSelect opened inside a ModalSheet closes before the modal)
 *     2. Handle an active nested navigation context (e.g., POS lock / unsaved cart guard)
 *     3. Pop internal history of the active section
 *     4. Return directly from any non-root section's root to Pin Here ('home')
 *     5. At Pin Here root, signal 'exit_app' (Android moves task to background cleanly; desktop keeps normal behavior)
 */

export type SectionId = 'home' | 'customers' | 'deliveries' | 'sales' | 'account';

export type RouteId =
  | 'home:root'
  | 'customers:root'
  | 'customers:detail'
  | 'customers:edit'
  | 'deliveries:root'
  | 'deliveries:route'
  | 'deliveries:detail'
  | 'deliveries:edit'
  | 'sales:root'
  | 'sales:orders'
  | 'sales:order_detail'
  | 'sales:products'
  | 'sales:product_detail'
  | 'sales:sales'
  | 'sales:sale_detail'
  | 'sales:inventory'
  | 'sales:expenses'
  | 'sales:expense_detail'
  | 'sales:ledger'
  | 'sales:reports'
  | 'sales:pos'
  | 'account:root'
  | 'account:profile'
  | 'account:team'
  | 'account:about'
  | 'account:settings'
  | 'account:settings:general'
  | 'account:settings:notifications'
  | 'account:settings:location'
  | 'account:settings:maps'
  | 'account:settings:whatsapp'
  | 'account:settings:privacy'
  | 'account:settings:uploads'
  | 'account:settings:pos'
  | 'account:settings:account';

export type SettingsNavCategory =
  | 'general'
  | 'notifications'
  | 'location'
  | 'maps'
  | 'whatsapp'
  | 'privacy'
  | 'uploads'
  | 'pos'
  | 'account';

export type OverlayKind = 'modal' | 'drawer' | 'menu';

export interface RouteDefinition {
  id: RouteId;
  title: string;
  section: SectionId;
  parentRouteId: RouteId | null;
  isRoot: boolean;
  /** Strictly true ONLY for main section root screens. Nested screens occupy the full viewport. */
  showBottomNav: boolean;
  hashPath: string;
  acceptsEntityId?: boolean;
}

export interface NavEntry {
  routeId: RouteId;
  entityId?: string;
}

export interface WorkspaceNavigationState {
  activeSection: SectionId;
  sectionStacks: Record<SectionId, NavEntry[]>;
}

export interface NavigationSnapshot {
  workspaceId: string;
  rootSection: SectionId;
  allowedSections: SectionId[];
  activeSection: SectionId;
  currentEntry: NavEntry;
  currentStack: NavEntry[];
  sectionStacks: Record<SectionId, NavEntry[]>;
}

export type BackActionOutcome =
  | { outcome: 'blocked'; reason: 'security_recovery' }
  | { outcome: 'closed_modal'; overlayId: string }
  | { outcome: 'closed_drawer'; overlayId: string }
  | { outcome: 'closed_menu'; overlayId: string }
  | { outcome: 'handled_nested'; section: SectionId }
  | { outcome: 'popped_internal'; section: SectionId; from: NavEntry; to: NavEntry }
  | { outcome: 'returned_to_root'; fromSection: SectionId; toSection: SectionId }
  | { outcome: 'exit_app'; section: SectionId };

export const GLOBAL_ROOT_SECTION: SectionId = 'home';

export const ALL_SECTIONS: readonly SectionId[] = [
  'home',
  'customers',
  'deliveries',
  'sales',
  'account',
] as const;

export const SECTION_ROOT_ROUTES: Record<SectionId, RouteId> = {
  home: 'home:root',
  customers: 'customers:root',
  deliveries: 'deliveries:root',
  sales: 'sales:root',
  account: 'account:root',
};

/**
 * Explicit route-to-section mapping derived strictly from actual DeliverPin modules.
 * Parent-child relationships are declared explicitly rather than inferred from URL strings.
 */
export const ROUTE_REGISTRY: Record<RouteId, RouteDefinition> = {
  'home:root': {
    id: 'home:root',
    title: 'Pin Here',
    section: 'home',
    parentRouteId: null,
    isRoot: true,
    showBottomNav: true,
    hashPath: '/home',
  },
  'customers:root': {
    id: 'customers:root',
    title: 'Customers',
    section: 'customers',
    parentRouteId: null,
    isRoot: true,
    showBottomNav: true,
    hashPath: '/customers',
  },
  'customers:detail': {
    id: 'customers:detail',
    title: 'Customer Details',
    section: 'customers',
    parentRouteId: 'customers:root',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/customers/detail',
    acceptsEntityId: true,
  },
  'customers:edit': {
    id: 'customers:edit',
    title: 'Edit Customer',
    section: 'customers',
    parentRouteId: 'customers:detail',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/customers/edit',
    acceptsEntityId: true,
  },
  'deliveries:root': {
    id: 'deliveries:root',
    title: 'Deliveries',
    section: 'deliveries',
    parentRouteId: null,
    isRoot: true,
    showBottomNav: true,
    hashPath: '/deliveries',
  },
  'deliveries:route': {
    id: 'deliveries:route',
    title: 'My Route',
    section: 'deliveries',
    parentRouteId: 'deliveries:root',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/deliveries/route',
  },
  'deliveries:detail': {
    id: 'deliveries:detail',
    title: 'Delivery Details',
    section: 'deliveries',
    parentRouteId: 'deliveries:root',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/deliveries/detail',
    acceptsEntityId: true,
  },
  'deliveries:edit': {
    id: 'deliveries:edit',
    title: 'Edit Delivery',
    section: 'deliveries',
    parentRouteId: 'deliveries:detail',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/deliveries/edit',
    acceptsEntityId: true,
  },
  'sales:root': {
    id: 'sales:root',
    title: 'Sales',
    section: 'sales',
    parentRouteId: null,
    isRoot: true,
    showBottomNav: true,
    hashPath: '/sales',
  },
  'sales:orders': {
    id: 'sales:orders',
    title: 'Orders',
    section: 'sales',
    parentRouteId: 'sales:root',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/sales/orders',
  },
  'sales:order_detail': {
    id: 'sales:order_detail',
    title: 'Order Details',
    section: 'sales',
    parentRouteId: 'sales:orders',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/sales/orders/detail',
    acceptsEntityId: true,
  },
  'sales:products': {
    id: 'sales:products',
    title: 'Products',
    section: 'sales',
    parentRouteId: 'sales:root',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/sales/products',
  },
  'sales:product_detail': {
    id: 'sales:product_detail',
    title: 'Product Details',
    section: 'sales',
    parentRouteId: 'sales:products',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/sales/products/detail',
    acceptsEntityId: true,
  },
  'sales:sales': {
    id: 'sales:sales',
    title: 'Sales Records',
    section: 'sales',
    parentRouteId: 'sales:root',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/sales/records',
  },
  'sales:sale_detail': {
    id: 'sales:sale_detail',
    title: 'Sale Details',
    section: 'sales',
    parentRouteId: 'sales:sales',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/sales/records/detail',
    acceptsEntityId: true,
  },
  'sales:inventory': {
    id: 'sales:inventory',
    title: 'Inventory',
    section: 'sales',
    parentRouteId: 'sales:root',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/sales/inventory',
  },
  'sales:expenses': {
    id: 'sales:expenses',
    title: 'Expenses',
    section: 'sales',
    parentRouteId: 'sales:root',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/sales/expenses',
  },
  'sales:expense_detail': {
    id: 'sales:expense_detail',
    title: 'Expense Details',
    section: 'sales',
    parentRouteId: 'sales:expenses',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/sales/expenses/detail',
    acceptsEntityId: true,
  },
  'sales:ledger': {
    id: 'sales:ledger',
    title: 'Financial Records',
    section: 'sales',
    parentRouteId: 'sales:root',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/sales/ledger',
  },
  'sales:reports': {
    id: 'sales:reports',
    title: 'Financial Reports',
    section: 'sales',
    parentRouteId: 'sales:root',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/sales/reports',
  },
  'sales:pos': {
    id: 'sales:pos',
    title: 'POS Mode',
    section: 'sales',
    parentRouteId: 'sales:root',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/sales/pos',
  },
  'account:root': {
    id: 'account:root',
    title: 'Account',
    section: 'account',
    parentRouteId: null,
    isRoot: true,
    showBottomNav: true,
    hashPath: '/account',
  },
  'account:profile': {
    id: 'account:profile',
    title: 'Business Profile',
    section: 'account',
    parentRouteId: 'account:root',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/account/profile',
  },
  'account:team': {
    id: 'account:team',
    title: 'Team Management',
    section: 'account',
    parentRouteId: 'account:root',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/account/team',
  },
  'account:about': {
    id: 'account:about',
    title: 'About & Help',
    section: 'account',
    parentRouteId: 'account:root',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/account/about',
  },
  'account:settings': {
    id: 'account:settings',
    title: 'Settings',
    section: 'account',
    parentRouteId: 'account:root',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/account/settings',
  },
  'account:settings:general': {
    id: 'account:settings:general',
    title: 'General',
    section: 'account',
    parentRouteId: 'account:settings',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/account/settings/general',
  },
  'account:settings:notifications': {
    id: 'account:settings:notifications',
    title: 'Notifications',
    section: 'account',
    parentRouteId: 'account:settings',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/account/settings/notifications',
  },
  'account:settings:location': {
    id: 'account:settings:location',
    title: 'Location and Navigation',
    section: 'account',
    parentRouteId: 'account:settings',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/account/settings/location',
  },
  'account:settings:maps': {
    id: 'account:settings:maps',
    title: 'Download Maps',
    section: 'account',
    parentRouteId: 'account:settings',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/account/settings/maps',
  },
  'account:settings:whatsapp': {
    id: 'account:settings:whatsapp',
    title: 'WhatsApp Integration',
    section: 'account',
    parentRouteId: 'account:settings',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/account/settings/whatsapp',
  },
  'account:settings:privacy': {
    id: 'account:settings:privacy',
    title: 'Privacy and Security',
    section: 'account',
    parentRouteId: 'account:settings',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/account/settings/privacy',
  },
  'account:settings:uploads': {
    id: 'account:settings:uploads',
    title: 'Backup and Uploads',
    section: 'account',
    parentRouteId: 'account:settings',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/account/settings/uploads',
  },
  'account:settings:pos': {
    id: 'account:settings:pos',
    title: 'POS Mode Settings',
    section: 'account',
    parentRouteId: 'account:settings',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/account/settings/pos',
  },
  'account:settings:account': {
    id: 'account:settings:account',
    title: 'Account',
    section: 'account',
    parentRouteId: 'account:settings',
    isRoot: false,
    showBottomNav: false,
    hashPath: '/account/settings/account',
  },
};

export function getRouteDefinition(routeId: RouteId): RouteDefinition {
  return ROUTE_REGISTRY[routeId];
}

export function getRouteParent(routeId: RouteId): RouteId | null {
  return ROUTE_REGISTRY[routeId]?.parentRouteId ?? null;
}

/**
 * Single authoritative bottom-navigation visibility selector derived strictly
 * from the central ROUTE_REGISTRY. Bottom navigation is visible ONLY at main section roots.
 */
export function shouldShowBottomNav(input: RouteId | NavigationSnapshot): boolean {
  const routeId = typeof input === 'string' ? input : input.currentEntry.routeId;
  return ROUTE_REGISTRY[routeId]?.showBottomNav === true;
}

const HASH_PATH_TO_ROUTE = new Map<string, RouteDefinition>();
for (const def of Object.values(ROUTE_REGISTRY)) {
  HASH_PATH_TO_ROUTE.set(def.hashPath, def);
}

const SAFE_ENTITY_ID_REGEX = /^[A-Za-z0-9_-]{1,80}$/;
const SAFE_WORKSPACE_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const STORAGE_KEY = 'dp_nav_state_v1';
const STORAGE_VERSION = 1;
const MAX_STACK_DEPTH = 32;

const OVERLAY_PRIORITY: Record<OverlayKind, number> = {
  modal: 1,
  drawer: 2,
  menu: 3,
};

export interface NavStorageAdapter {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

interface OverlayRegistration {
  id: string;
  kind: OverlayKind;
  close: () => boolean | void;
  seq: number;
}

interface BrowserHistoryState {
  __dpNav: true;
  workspaceId: string;
  section: SectionId;
  routeId: RouteId;
  entityId?: string;
  depth: number;
  historyIndex: number;
  stack?: NavEntry[];
}

function sanitizeHistoryStack(raw: unknown, section: SectionId): NavEntry[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const rootRoute = SECTION_ROOT_ROUTES[section];
  const valid: NavEntry[] = [];
  for (const item of raw.slice(0, MAX_STACK_DEPTH)) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as { routeId?: unknown; entityId?: unknown };
    if (!isValidRouteId(candidate.routeId)) continue;
    const def = ROUTE_REGISTRY[candidate.routeId];
    if (def.section !== section) continue;
    const safeEntity = def.acceptsEntityId ? sanitizeEntityId(candidate.entityId) : undefined;
    valid.push(safeEntity ? { routeId: def.id, entityId: safeEntity } : { routeId: def.id });
  }
  if (valid.length === 0) return null;
  if (valid[0].routeId !== rootRoute) {
    valid.unshift({ routeId: rootRoute });
  }
  return valid.slice(0, MAX_STACK_DEPTH);
}

function detectNativeAndroidHost(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as unknown as { DeliverPinHost?: unknown }).DeliverPinHost);
}

function isValidSection(value: unknown): value is SectionId {
  return typeof value === 'string' && (ALL_SECTIONS as readonly string[]).includes(value);
}

function isValidRouteId(value: unknown): value is RouteId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ROUTE_REGISTRY, value);
}

function sanitizeEntityId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!SAFE_ENTITY_ID_REGEX.test(trimmed)) return undefined;
  return trimmed;
}

function sanitizeWorkspaceId(raw: string | null | undefined): string {
  const trimmed = (raw || 'local').trim();
  if (FORBIDDEN_KEYS.has(trimmed) || !SAFE_WORKSPACE_ID_REGEX.test(trimmed)) {
    return 'local';
  }
  return trimmed;
}

function createEmptySectionStacks(): Record<SectionId, NavEntry[]> {
  return {
    home: [{ routeId: 'home:root' }],
    customers: [{ routeId: 'customers:root' }],
    deliveries: [{ routeId: 'deliveries:root' }],
    sales: [{ routeId: 'sales:root' }],
    account: [{ routeId: 'account:root' }],
  };
}

function createDefaultWorkspaceState(rootSection: SectionId = GLOBAL_ROOT_SECTION): WorkspaceNavigationState {
  return {
    activeSection: rootSection,
    sectionStacks: createEmptySectionStacks(),
  };
}

function cloneEntry(entry: NavEntry): NavEntry {
  return entry.entityId ? { routeId: entry.routeId, entityId: entry.entityId } : { routeId: entry.routeId };
}

function entriesEqual(a: NavEntry, b: NavEntry): boolean {
  return a.routeId === b.routeId && (a.entityId || undefined) === (b.entityId || undefined);
}

/**
 * Walks explicit parentRouteId pointers to build a safe stack from the section root
 * down to the target route (used by deep links and direct nested entry).
 */
export function buildParentChainStack(routeId: RouteId, entityId?: string): NavEntry[] {
  const def = ROUTE_REGISTRY[routeId];
  if (!def) return [{ routeId: 'home:root' }];

  const safeEntity = def.acceptsEntityId ? sanitizeEntityId(entityId) : undefined;
  const chain: NavEntry[] = [];
  const visited = new Set<RouteId>();
  let cursor: RouteDefinition | undefined = def;

  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    chain.unshift({
      routeId: cursor.id,
      ...(cursor.acceptsEntityId && safeEntity ? { entityId: safeEntity } : {}),
    });
    cursor = cursor.parentRouteId ? ROUTE_REGISTRY[cursor.parentRouteId] : undefined;
  }

  const rootRoute = SECTION_ROOT_ROUTES[def.section];
  if (chain.length === 0 || chain[0].routeId !== rootRoute) {
    chain.unshift({ routeId: rootRoute });
  }
  return chain;
}

/**
 * Parses a URL hash (e.g. `#/account/settings/privacy` or `#/customers/detail/cust_123`)
 * into a validated NavEntry. Never accepts arbitrary paths, scripts, or sensitive tokens.
 */
export function parseHashToDeepLink(rawHash: string | null | undefined): NavEntry | null {
  if (!rawHash || typeof rawHash !== 'string') return null;
  const cleaned = rawHash.replace(/^#/, '').split('?')[0].trim();
  if (!cleaned || cleaned === '/') return null;
  const normalized = cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
  const trimmed = normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;

  const exact = HASH_PATH_TO_ROUTE.get(trimmed);
  if (exact) {
    return { routeId: exact.id };
  }

  // Check entity-parameterized nested routes (e.g., /customers/detail/<id> or /customers/edit/<id>)
  const lastSlash = trimmed.lastIndexOf('/');
  if (lastSlash > 0) {
    const basePath = trimmed.slice(0, lastSlash);
    const maybeEntity = trimmed.slice(lastSlash + 1);
    const baseDef = HASH_PATH_TO_ROUTE.get(basePath);
    if (baseDef?.acceptsEntityId) {
      const entityId = sanitizeEntityId(maybeEntity);
      if (entityId) {
        return { routeId: baseDef.id, entityId };
      }
      return { routeId: SECTION_ROOT_ROUTES[baseDef.section] };
    }
  }

  return null;
}

export function formatRouteToHash(entry: NavEntry): string {
  const def = ROUTE_REGISTRY[entry.routeId] || ROUTE_REGISTRY['home:root'];
  const entity = def.acceptsEntityId ? sanitizeEntityId(entry.entityId) : undefined;
  return entity ? `#${def.hashPath}/${entity}` : `#${def.hashPath}`;
}

export function isSettingsRoute(routeId: RouteId): SettingsNavCategory | null {
  const prefix = 'account:settings:';
  if (!routeId.startsWith(prefix)) return null;
  return routeId.slice(prefix.length) as SettingsNavCategory;
}

export class HierarchicalNavigationManager {
  private workspaces = new Map<string, WorkspaceNavigationState>();
  private currentWorkspaceId = 'local';
  private rootSection: SectionId = GLOBAL_ROOT_SECTION;
  private allowedSections: SectionId[] = [...ALL_SECTIONS];
  private overlays = new Map<string, OverlayRegistration>();
  private nestedHandlers = new Map<SectionId, () => boolean>();
  private blockedGuard: (() => boolean) | null = null;
  private listeners = new Set<() => void>();
  private overlaySeq = 0;
  private storage: NavStorageAdapter | null;
  private handlingPopState = false;
  private detachHistoryFn: (() => void) | null = null;
  private syncHistoryMode: 'none' | 'replace' | 'push' = 'none';
  private historyModePolicy: 'browser' | 'native_webview' = 'browser';
  private currentHistoryIndex = 0;

  constructor(options?: { storage?: NavStorageAdapter | null; initialWorkspaceId?: string }) {
    this.storage = options?.storage ?? null;
    this.currentWorkspaceId = sanitizeWorkspaceId(options?.initialWorkspaceId);
    if (this.storage) {
      this.hydrateFromStorage();
    }
    this.ensureWorkspace(this.currentWorkspaceId);
  }

  private ensureWorkspace(workspaceId: string): WorkspaceNavigationState {
    const id = sanitizeWorkspaceId(workspaceId);
    let state = this.workspaces.get(id);
    if (!state) {
      state = createDefaultWorkspaceState(this.rootSection);
      this.workspaces.set(id, state);
    }
    return state;
  }

  private emit(historyMode: 'none' | 'replace' | 'push' = 'none'): void {
    this.syncHistoryMode = historyMode;
    this.persistToStorage();
    if (typeof window !== 'undefined' && this.detachHistoryFn && historyMode !== 'none') {
      this.syncBrowserHistory(historyMode);
    }
    for (const listener of this.listeners) {
      listener();
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): NavigationSnapshot {
    const ws = this.ensureWorkspace(this.currentWorkspaceId);
    const activeSection = this.allowedSections.includes(ws.activeSection)
      ? ws.activeSection
      : this.rootSection;
    const rawStack = ws.sectionStacks[activeSection];
    const safeStack =
      rawStack && rawStack.length > 0
        ? rawStack.map(cloneEntry)
        : [{ routeId: SECTION_ROOT_ROUTES[activeSection] }];

    const stacksCopy: Record<SectionId, NavEntry[]> = {
      home: ws.sectionStacks.home.map(cloneEntry),
      customers: ws.sectionStacks.customers.map(cloneEntry),
      deliveries: ws.sectionStacks.deliveries.map(cloneEntry),
      sales: ws.sectionStacks.sales.map(cloneEntry),
      account: ws.sectionStacks.account.map(cloneEntry),
    };

    return {
      workspaceId: this.currentWorkspaceId,
      rootSection: this.rootSection,
      allowedSections: [...this.allowedSections],
      activeSection,
      currentEntry: cloneEntry(safeStack[safeStack.length - 1]),
      currentStack: safeStack,
      sectionStacks: stacksCopy,
    };
  }

  getActiveSection(): SectionId {
    return this.getSnapshot().activeSection;
  }

  getSectionStack(section: SectionId): NavEntry[] {
    const ws = this.ensureWorkspace(this.currentWorkspaceId);
    return ws.sectionStacks[section].map(cloneEntry);
  }

  getLastSyncHistoryMode(): 'none' | 'replace' | 'push' {
    return this.syncHistoryMode;
  }

  /**
   * Switches workspace namespace completely so business A's nested pages/customer IDs
   * are never visible under business B.
   */
  setWorkspace(
    workspaceId: string | null | undefined,
    options?: { allowedSections?: SectionId[]; rootSection?: SectionId; resetToRoot?: boolean }
  ): void {
    const nextId = sanitizeWorkspaceId(workspaceId);
    const nextAllowed =
      options?.allowedSections && options.allowedSections.length > 0
        ? [...options.allowedSections]
        : [...ALL_SECTIONS];
    const nextRoot =
      options?.rootSection && nextAllowed.includes(options.rootSection)
        ? options.rootSection
        : nextAllowed.includes(GLOBAL_ROOT_SECTION)
          ? GLOBAL_ROOT_SECTION
          : nextAllowed[0];

    const workspaceChanged = nextId !== this.currentWorkspaceId;
    this.allowedSections = nextAllowed;
    this.rootSection = nextRoot;
    this.currentWorkspaceId = nextId;

    const ws = this.ensureWorkspace(nextId);
    if (options?.resetToRoot || !this.allowedSections.includes(ws.activeSection)) {
      ws.activeSection = nextRoot;
      if (options?.resetToRoot) {
        ws.sectionStacks = createEmptySectionStacks();
      }
    }

    if (workspaceChanged || options?.resetToRoot) {
      // Never push history across workspaces — replace state cleanly
      this.emit('replace');
    } else {
      this.emit('none');
    }
  }

  setAllowedSections(sections: SectionId[], rootSection?: SectionId): void {
    const nextAllowed = sections.length > 0 ? [...sections] : [GLOBAL_ROOT_SECTION];
    const nextRoot =
      rootSection && nextAllowed.includes(rootSection)
        ? rootSection
        : nextAllowed.includes(GLOBAL_ROOT_SECTION)
          ? GLOBAL_ROOT_SECTION
          : nextAllowed[0];
    this.allowedSections = nextAllowed;
    this.rootSection = nextRoot;
    const ws = this.ensureWorkspace(this.currentWorkspaceId);
    if (!this.allowedSections.includes(ws.activeSection)) {
      ws.activeSection = nextRoot;
      this.emit('replace');
    }
  }

  /**
   * Switches between major sections WITHOUT pushing the previous section onto the
   * destination section's internal history stack. Preserves the destination section's
   * existing internal stack!
   */
  switchSection(target: SectionId, options?: { resetTargetToRoot?: boolean }): void {
    if (!isValidSection(target)) return;
    if (!this.allowedSections.includes(target)) return;

    const ws = this.ensureWorkspace(this.currentWorkspaceId);
    if (options?.resetTargetToRoot) {
      ws.sectionStacks[target] = [{ routeId: SECTION_ROOT_ROUTES[target] }];
    }
    const alreadyActive = ws.activeSection === target;
    ws.activeSection = target;

    if (!alreadyActive || options?.resetTargetToRoot) {
      // CRITICAL: replaceState (never pushState) so switching sections creates ZERO cross-section Back history
      this.emit('replace');
    }
  }

  /**
   * Navigates to a route inside its owning section's internal stack.
   *
   * Same-level replacement rules:
   * - Opening the same entity route with a different entityId (e.g. Customer A -> Customer B -> Customer C,
   *   Delivery A -> Delivery B, Sale A -> Sale B) ALWAYS replaces the current top entry so Back returns
   *   directly to the parent list instead of replaying previously viewed items.
   * - When `replaceSameLevel` is true and the current top entry shares the exact same `parentRouteId`
   *   (sibling screens like Sales tabs or Settings categories), it replaces the top entry in place so
   *   Back always steps cleanly upward to the fixed parent screen.
   */
  pushRoute(
    routeId: RouteId,
    options?: { entityId?: string; switchToOwnerSection?: boolean; replaceSameLevel?: boolean }
  ): boolean {
    if (!isValidRouteId(routeId)) return false;
    const def = ROUTE_REGISTRY[routeId];
    if (!this.allowedSections.includes(def.section)) return false;

    const ws = this.ensureWorkspace(this.currentWorkspaceId);
    if (def.section !== ws.activeSection) {
      if (!options?.switchToOwnerSection) return false;
      ws.activeSection = def.section;
    }

    const safeEntity = def.acceptsEntityId ? sanitizeEntityId(options?.entityId) : undefined;
    const nextEntry: NavEntry = safeEntity ? { routeId, entityId: safeEntity } : { routeId };
    const stack = ws.sectionStacks[def.section];
    const top = stack[stack.length - 1];

    if (def.isRoot) {
      if (stack.length === 1 && entriesEqual(top, nextEntry)) return false;
      ws.sectionStacks[def.section] = [nextEntry];
      this.emit('replace');
      return true;
    }

    if (top && entriesEqual(top, nextEntry)) {
      return false; // Deduplicate rapid double-navigation
    }

    // ALWAYS replace when moving between same-level entity details (e.g. Customer A -> B -> C)
    if (top && top.routeId === nextEntry.routeId && def.acceptsEntityId) {
      stack[stack.length - 1] = nextEntry;
      this.emit('replace');
      return true;
    }

    // Replace sibling routes that share the same fixed parent when requested
    if (top && options?.replaceSameLevel) {
      const topDef = ROUTE_REGISTRY[top.routeId];
      if (topDef && !topDef.isRoot && topDef.parentRouteId === def.parentRouteId) {
        stack[stack.length - 1] = nextEntry;
        this.emit('replace');
        return true;
      }
    }

    if (stack.length >= MAX_STACK_DEPTH) {
      // Keep root pinned and trim oldest intermediate entry
      ws.sectionStacks[def.section] = [stack[0], ...stack.slice(2), nextEntry];
    } else {
      stack.push(nextEntry);
    }
    this.emit('push');
    return true;
  }

  replaceCurrentRoute(routeId: RouteId, options?: { entityId?: string }): boolean {
    if (!isValidRouteId(routeId)) return false;
    const def = ROUTE_REGISTRY[routeId];
    const ws = this.ensureWorkspace(this.currentWorkspaceId);
    if (def.section !== ws.activeSection) return false;

    const safeEntity = def.acceptsEntityId ? sanitizeEntityId(options?.entityId) : undefined;
    const nextEntry: NavEntry = safeEntity ? { routeId, entityId: safeEntity } : { routeId };
    const stack = ws.sectionStacks[def.section];
    if (stack.length === 0) {
      ws.sectionStacks[def.section] = [{ routeId: SECTION_ROOT_ROUTES[def.section] }];
      if (!def.isRoot) stack.push(nextEntry);
    } else {
      stack[stack.length - 1] = nextEntry;
    }
    this.emit('replace');
    return true;
  }

  /**
   * Synchronizes the internal stack for a section directly (used by UI modules that
   * already own sub-navigation state transitions without duplicating route pages).
   */
  setSectionStack(section: SectionId, entries: NavEntry[], historyMode: 'none' | 'replace' | 'push' = 'replace'): void {
    if (!isValidSection(section)) return;
    const rootRoute = SECTION_ROOT_ROUTES[section];
    const validated: NavEntry[] = [];
    for (const raw of entries) {
      if (!raw || !isValidRouteId(raw.routeId)) continue;
      const def = ROUTE_REGISTRY[raw.routeId];
      if (def.section !== section) continue;
      const safeEntity = def.acceptsEntityId ? sanitizeEntityId(raw.entityId) : undefined;
      validated.push(safeEntity ? { routeId: def.id, entityId: safeEntity } : { routeId: def.id });
    }
    if (validated.length === 0 || validated[0].routeId !== rootRoute) {
      validated.unshift({ routeId: rootRoute });
    }
    const ws = this.ensureWorkspace(this.currentWorkspaceId);
    ws.sectionStacks[section] = validated.slice(0, MAX_STACK_DEPTH);
    this.emit(historyMode);
  }

  resetSectionToRoot(section?: SectionId): void {
    const target = section ?? this.getActiveSection();
    if (!isValidSection(target)) return;
    const ws = this.ensureWorkspace(this.currentWorkspaceId);
    ws.sectionStacks[target] = [{ routeId: SECTION_ROOT_ROUTES[target] }];
    this.emit('replace');
  }

  /**
   * Applies a deep link hash/path safely by constructing the full parent chain back
   * to the section root (and then Pin Here).
   */
  applyDeepLink(rawHash: string | null | undefined): boolean {
    const parsed = parseHashToDeepLink(rawHash);
    if (!parsed) return false;
    const def = ROUTE_REGISTRY[parsed.routeId];
    if (!def || !this.allowedSections.includes(def.section)) return false;

    const ws = this.ensureWorkspace(this.currentWorkspaceId);
    ws.activeSection = def.section;
    ws.sectionStacks[def.section] = buildParentChainStack(parsed.routeId, parsed.entityId);
    this.emit('replace');
    return true;
  }

  registerOverlay(kind: OverlayKind, close: () => boolean | void): () => void {
    const id = `dp_ov_${++this.overlaySeq}`;
    this.overlays.set(id, { id, kind, close, seq: this.overlaySeq });
    return () => {
      this.overlays.delete(id);
    };
  }

  getActiveOverlayCount(): number {
    return this.overlays.size;
  }

  setNestedBackHandler(section: SectionId, handler: (() => boolean) | null): void {
    if (handler) {
      this.nestedHandlers.set(section, handler);
    } else {
      this.nestedHandlers.delete(section);
    }
  }

  setBlockedGuard(guard: (() => boolean) | null): void {
    this.blockedGuard = guard;
  }

  /**
   * Centralized single-step Back resolver enforcing the EXACT priority order:
   *  0. Mandatory security recovery guard (cannot bypass)
   *  1. Open modal / dialog
   *  2. Open drawer / side panel
   *  3. Expanded menu / dropdown
   *  4. Active nested navigation context (e.g., POS lock / unsaved cart prompt)
   *  5. Internal section history stack
   *  6. Section root -> return directly to Pin Here ('home')
   *  7. Already at Pin Here root -> exit Android app
   */
  resolveBack(): BackActionOutcome {
    if (this.blockedGuard?.()) {
      return { outcome: 'blocked', reason: 'security_recovery' };
    }

    // Priorities 1–3: Close the actual topmost active overlay first (strict LIFO by registration seq).
    // A GlassSelect opened inside a ModalSheet has a higher seq and closes before the underlying modal.
    // Falls through to the next overlay if one returns false, never crashing on a throwing close handler.
    if (this.overlays.size > 0) {
      const sorted = Array.from(this.overlays.values()).sort((a, b) => {
        if (b.seq !== a.seq) return b.seq - a.seq;
        return OVERLAY_PRIORITY[a.kind] - OVERLAY_PRIORITY[b.kind];
      });
      for (const top of sorted) {
        this.overlays.delete(top.id);
        let handled: boolean | void = true;
        try {
          handled = top.close();
        } catch {
          handled = true;
        }
        if (handled !== false) {
          if (top.kind === 'modal') return { outcome: 'closed_modal', overlayId: top.id };
          if (top.kind === 'drawer') return { outcome: 'closed_drawer', overlayId: top.id };
          return { outcome: 'closed_menu', overlayId: top.id };
        }
      }
    }

    const ws = this.ensureWorkspace(this.currentWorkspaceId);
    const activeSection = this.allowedSections.includes(ws.activeSection)
      ? ws.activeSection
      : this.rootSection;

    // Priority 4: Active nested navigation context (e.g. POS lock screen, unsaved confirmation)
    const nestedHandler = this.nestedHandlers.get(activeSection);
    if (nestedHandler) {
      try {
        if (nestedHandler()) {
          return { outcome: 'handled_nested', section: activeSection };
        }
      } catch {
        // Recover safely if nested handler throws
      }
    }

    // Priority 5: Pop active section's internal history stack
    const stack = ws.sectionStacks[activeSection];
    if (stack && stack.length > 1) {
      const from = stack.pop()!;
      const to = stack[stack.length - 1];
      this.emit('replace');
      return { outcome: 'popped_internal', section: activeSection, from: cloneEntry(from), to: cloneEntry(to) };
    }

    // Priority 6: Section root (not Pin Here) -> return directly to Pin Here
    if (activeSection !== this.rootSection) {
      const fromSection = activeSection;
      ws.activeSection = this.rootSection;
      this.emit('replace');
      return { outcome: 'returned_to_root', fromSection, toSection: this.rootSection };
    }

    // Priority 7: Already at Pin Here -> exit Android application
    return { outcome: 'exit_app', section: activeSection };
  }

  private writeHistoryState(
    mode: 'replace' | 'push',
    targetIndex: number = this.currentHistoryIndex
  ): void {
    if (typeof window === 'undefined' || !window.history) return;
    const snap = this.getSnapshot();
    const state: BrowserHistoryState = {
      __dpNav: true,
      workspaceId: snap.workspaceId,
      section: snap.activeSection,
      routeId: snap.currentEntry.routeId,
      ...(snap.currentEntry.entityId ? { entityId: snap.currentEntry.entityId } : {}),
      depth: snap.currentStack.length,
      historyIndex: targetIndex,
      ...(this.historyModePolicy === 'browser'
        ? { stack: snap.currentStack.map(cloneEntry) }
        : {}),
    };
    const hash = formatRouteToHash(snap.currentEntry);
    const nextUrl = `${window.location.pathname}${window.location.search}${hash}`;

    try {
      if (mode === 'push') {
        window.history.pushState(state, '', nextUrl);
      } else {
        window.history.replaceState(state, '', nextUrl);
      }
    } catch {
      // Ignore restricted history API errors (e.g. sandboxed iframes)
    }
  }

  private syncBrowserHistory(mode: 'replace' | 'push'): void {
    if (typeof window === 'undefined' || !window.history) return;
    if (this.handlingPopState) return;
    // Never overwrite /invite/<token> onboarding URLs while invite acceptance is active
    if (
      window.location.pathname.startsWith('/invite/') ||
      window.location.search.includes('invite_token=')
    ) {
      return;
    }

    // On native Android WebView, Back is resolved centrally via __deliverPinHandleBack,
    // so never accumulate redundant pushState entries in WebView's BackForwardList.
    const effectiveMode: 'replace' | 'push' =
      this.historyModePolicy === 'native_webview' ? 'replace' : mode;
    if (effectiveMode === 'push') {
      this.currentHistoryIndex += 1;
    }

    this.writeHistoryState(effectiveMode, this.currentHistoryIndex);
  }

  /**
   * Removes only `/invite/<token>` path segments or `invite_token` query parameters
   * while preserving all unrelated query params, the active route hash, and History API state.
   */
  clearInviteUrl(): void {
    if (typeof window === 'undefined' || !window.history) return;
    try {
      const url = new URL(window.location.href);
      let changed = false;
      if (url.pathname.startsWith('/invite/')) {
        url.pathname = '/';
        changed = true;
      }
      if (url.searchParams.has('invite_token')) {
        url.searchParams.delete('invite_token');
        changed = true;
      }
      if (!changed) return;

      const snap = this.getSnapshot();
      const targetHash = url.hash && url.hash.length > 1 ? url.hash : formatRouteToHash(snap.currentEntry);
      const cleanUrl = `${url.pathname}${url.search}${targetHash}`;
      const state: BrowserHistoryState = {
        __dpNav: true,
        workspaceId: snap.workspaceId,
        section: snap.activeSection,
        routeId: snap.currentEntry.routeId,
        ...(snap.currentEntry.entityId ? { entityId: snap.currentEntry.entityId } : {}),
        depth: snap.currentStack.length,
        historyIndex: this.currentHistoryIndex,
        ...(this.historyModePolicy === 'browser'
          ? { stack: snap.currentStack.map(cloneEntry) }
          : {}),
      };
      window.history.replaceState(state, '', cleanUrl);
    } catch {
      // Ignore restricted history API errors
    }
  }

  /**
   * Coordinates with the browser's History API consistently across desktop browsers and Android WebView:
   * - Android WebView uses replaceState only (zero stale BackForwardList growth).
   * - Desktop browsers support both Back and Forward via monotonic historyIndex tracking.
   */
  attachBrowserHistory(options?: {
    onExitAtRoot?: () => void;
    historyModePolicy?: 'browser' | 'native_webview';
  }): () => void {
    if (typeof window === 'undefined') return () => {};
    if (this.detachHistoryFn) {
      this.detachHistoryFn();
    }

    this.historyModePolicy =
      options?.historyModePolicy ?? (detectNativeAndroidHost() ? 'native_webview' : 'browser');

    const existingState = window.history?.state as Partial<BrowserHistoryState> | null | undefined;
    if (existingState?.__dpNav && typeof existingState.historyIndex === 'number') {
      this.currentHistoryIndex = existingState.historyIndex;
    } else {
      this.currentHistoryIndex = 0;
    }

    // Initialize current entry cleanly via replaceState (never push duplicate init entries).
    // If sessionStorage already hydrated a richer internal stack whose top matches the current hash,
    // preserve that deeper stack rather than flattening it with buildParentChainStack.
    if (window.location.hash && window.location.hash.length > 1) {
      const parsed = parseHashToDeepLink(window.location.hash);
      const ws = this.ensureWorkspace(this.currentWorkspaceId);
      const parsedDef = parsed ? ROUTE_REGISTRY[parsed.routeId] : undefined;
      const hydratedStack = parsedDef ? ws.sectionStacks[parsedDef.section] : undefined;
      const hydratedTop =
        hydratedStack && hydratedStack.length > 0 ? hydratedStack[hydratedStack.length - 1] : undefined;

      if (
        parsed &&
        parsedDef &&
        this.allowedSections.includes(parsedDef.section) &&
        hydratedStack &&
        hydratedStack.length > 1 &&
        hydratedTop &&
        entriesEqual(hydratedTop, parsed)
      ) {
        ws.activeSection = parsedDef.section;
        this.syncBrowserHistory('replace');
      } else {
        this.applyDeepLink(window.location.hash);
      }
    } else {
      this.syncBrowserHistory('replace');
    }

    const onPopState = (event: PopStateEvent) => {
      if (this.handlingPopState) return;
      this.handlingPopState = true;
      try {
        const nextState = event.state as Partial<BrowserHistoryState> | null | undefined;
        const prevHistoryIndex = this.currentHistoryIndex;
        // Desktop browser Forward navigation
        if (
          nextState?.__dpNav &&
          typeof nextState.historyIndex === 'number' &&
          nextState.historyIndex > prevHistoryIndex &&
          isValidRouteId(nextState.routeId) &&
          !this.blockedGuard?.()
        ) {
          const def = ROUTE_REGISTRY[nextState.routeId];
          if (def && this.allowedSections.includes(def.section)) {
            this.currentHistoryIndex = nextState.historyIndex;
            const ws = this.ensureWorkspace(this.currentWorkspaceId);
            const expectedTop: NavEntry =
              def.acceptsEntityId && sanitizeEntityId(nextState.entityId)
                ? { routeId: def.id, entityId: sanitizeEntityId(nextState.entityId) }
                : { routeId: def.id };
            const restoredStack = sanitizeHistoryStack(nextState.stack, def.section);
            const restoredTop =
              restoredStack && restoredStack.length > 0
                ? restoredStack[restoredStack.length - 1]
                : undefined;
            ws.activeSection = def.section;
            ws.sectionStacks[def.section] =
              restoredStack && restoredTop && entriesEqual(restoredTop, expectedTop)
                ? restoredStack
                : buildParentChainStack(def.id, nextState.entityId);
            this.persistToStorage();
            for (const listener of this.listeners) {
              listener();
            }
            return;
          }
        }

        // Handle Back navigation via the single centralized resolver
        const res = this.resolveBack();
        if (res.outcome === 'exit_app') {
          if (nextState?.__dpNav && typeof nextState.historyIndex === 'number') {
            this.currentHistoryIndex = nextState.historyIndex;
          }
          // On desktop browsers, respect normal browser behavior (never force-close tab)
          options?.onExitAtRoot?.();
          return;
        }

        const routeStayedPut =
          res.outcome === 'blocked' ||
          res.outcome === 'closed_modal' ||
          res.outcome === 'closed_drawer' ||
          res.outcome === 'closed_menu' ||
          res.outcome === 'handled_nested';

        if (routeStayedPut && this.historyModePolicy === 'browser') {
          // The browser cursor stepped back to slot idx-1, while our resolver consumed Back without
          // changing routes. Push the active route back onto slot idx so slot idx-1 is NEVER overwritten.
          const restoreIndex =
            nextState?.__dpNav && typeof nextState.historyIndex === 'number'
              ? Math.max(prevHistoryIndex, nextState.historyIndex + 1)
              : prevHistoryIndex;
          this.currentHistoryIndex = restoreIndex;
          this.writeHistoryState('push', restoreIndex);
          return;
        }

        if (nextState?.__dpNav && typeof nextState.historyIndex === 'number') {
          this.currentHistoryIndex = nextState.historyIndex;
        }
        // Keep current URL hash & marker aligned with the resolved hierarchical destination
        this.writeHistoryState('replace', this.currentHistoryIndex);
      } finally {
        this.handlingPopState = false;
      }
    };

    window.addEventListener('popstate', onPopState);
    const detach = () => {
      window.removeEventListener('popstate', onPopState);
      if (this.detachHistoryFn === detach) {
        this.detachHistoryFn = null;
      }
    };
    this.detachHistoryFn = detach;
    return detach;
  }

  serialize(): string {
    const workspacesObj: Record<string, WorkspaceNavigationState> = {};
    for (const [wsId, state] of this.workspaces.entries()) {
      if (FORBIDDEN_KEYS.has(wsId)) continue;
      workspacesObj[wsId] = {
        activeSection: state.activeSection,
        sectionStacks: {
          home: state.sectionStacks.home.map(cloneEntry),
          customers: state.sectionStacks.customers.map(cloneEntry),
          deliveries: state.sectionStacks.deliveries.map(cloneEntry),
          sales: state.sectionStacks.sales.map(cloneEntry),
          account: state.sectionStacks.account.map(cloneEntry),
        },
      };
    }
    return JSON.stringify({
      version: STORAGE_VERSION,
      workspaces: workspacesObj,
    });
  }

  hydrateFromString(raw: string | null | undefined): boolean {
    if (!raw || typeof raw !== 'string') return false;
    try {
      const parsed = JSON.parse(raw) as {
        version?: number;
        workspaces?: Record<string, Partial<WorkspaceNavigationState>>;
      };
      if (parsed?.version !== STORAGE_VERSION || typeof parsed.workspaces !== 'object' || !parsed.workspaces) {
        return false;
      }
      const nextMap = new Map<string, WorkspaceNavigationState>();
      for (const wsId of Object.keys(parsed.workspaces)) {
        if (FORBIDDEN_KEYS.has(wsId) || !SAFE_WORKSPACE_ID_REGEX.test(wsId)) continue;
        const rawWs = parsed.workspaces[wsId];
        if (!rawWs || typeof rawWs !== 'object') continue;
        const stacks = createEmptySectionStacks();
        if (rawWs.sectionStacks && typeof rawWs.sectionStacks === 'object') {
          for (const sec of ALL_SECTIONS) {
            const rawArr = rawWs.sectionStacks[sec];
            if (!Array.isArray(rawArr)) continue;
            const validArr: NavEntry[] = [];
            for (const item of rawArr.slice(0, MAX_STACK_DEPTH)) {
              if (!item || typeof item !== 'object') continue;
              if (!isValidRouteId(item.routeId)) continue;
              const def = ROUTE_REGISTRY[item.routeId];
              if (def.section !== sec) continue;
              const entityId = def.acceptsEntityId ? sanitizeEntityId(item.entityId) : undefined;
              validArr.push(entityId ? { routeId: def.id, entityId } : { routeId: def.id });
            }
            const rootRoute = SECTION_ROOT_ROUTES[sec];
            if (validArr.length === 0 || validArr[0].routeId !== rootRoute) {
              validArr.unshift({ routeId: rootRoute });
            }
            stacks[sec] = validArr;
          }
        }
        nextMap.set(wsId, {
          activeSection: isValidSection(rawWs.activeSection) ? rawWs.activeSection : GLOBAL_ROOT_SECTION,
          sectionStacks: stacks,
        });
      }
      this.workspaces = nextMap;
      return true;
    } catch {
      return false;
    }
  }

  private persistToStorage(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(STORAGE_KEY, this.serialize());
    } catch {
      // Ignore quota/storage errors
    }
  }

  private hydrateFromStorage(): void {
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (!this.hydrateFromString(raw)) {
        this.workspaces.clear();
      }
    } catch {
      this.workspaces.clear();
    }
  }

  clearAllForTest(): void {
    this.workspaces.clear();
    this.overlays.clear();
    this.nestedHandlers.clear();
    this.blockedGuard = null;
    this.allowedSections = [...ALL_SECTIONS];
    this.rootSection = GLOBAL_ROOT_SECTION;
    this.currentWorkspaceId = 'local';
    this.currentHistoryIndex = 0;
    this.historyModePolicy = 'browser';
    this.syncHistoryMode = 'none';
    this.handlingPopState = false;
    this.ensureWorkspace('local');
  }
}

export function createBrowserSessionStorageAdapter(): NavStorageAdapter | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Shared singleton instance used across DeliverPin UI components and overlays.
 */
export const appNavigationManager = new HierarchicalNavigationManager({
  storage: createBrowserSessionStorageAdapter(),
  initialWorkspaceId: 'local',
});
