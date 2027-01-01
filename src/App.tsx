import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Bell,
  MapPin,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  ShoppingBag,
  Truck,
  User,
  Users,
} from 'lucide-react';
import { AuthInviteModal } from './components/AuthInviteModal';
import { DeliverPinIcon, DeliverPinWordmark } from './components/BrandMark';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LiquidGlassFilters, useLiquidGlassCapabilities } from './components/LiquidGlassFilters';
import { ModalSheet } from './components/ModalSheet';
import { PosGoogleRecoveryScreen } from './components/PosGoogleRecoveryScreen';
import { SplashScreen } from './components/SplashScreen';
import { WorkspaceSwitcher } from './components/WorkspaceSwitcher';
import { AppProvider, useApp, type PrimaryTab } from './core/AppContext';
import {
  appNavigationManager,
  shouldShowBottomNav,
} from './core/navigation/hierarchicalNavigation';
import type { Customer, InvitationPreview } from './core/types';
import { CustomersView } from './modules/business/CustomersView';
import { DeliveriesAndRouteView } from './modules/business/DeliveriesAndRouteView';
import { HomePinHereView } from './modules/business/HomePinHereView';
import { PinHereModal } from './modules/business/PinHereModal';
import { SalesOrdersView } from './modules/business/SalesOrdersView';
import { extractInviteTokenFromLocation, getPendingInviteToken, isValidInviteTokenFormat, savePendingInviteToken } from './core/invitations';
import {
  consumePendingNotificationPayload,
  getNotificationPermissionState,
  parseNotificationPayload,
  requestNotificationPermission,
  resolveNotificationRoute,
  savePendingNotificationPayload,
} from './core/notifications';
import { findMandatoryActiveDeliveryForUser } from './core/deliveryWorkflow';
import { markStartup } from './core/startupMetrics';
import { MandatoryDeliveryExecutionModal } from './modules/deliveries/MandatoryDeliveryExecutionModal';
import { BusinessOnboardingView } from './modules/onboarding/BusinessOnboardingView';
import { InvitationAcceptView } from './modules/onboarding/InvitationAcceptView';
import { RiderOnboardingView } from './modules/onboarding/RiderOnboardingView';
import { RiderDeliveriesView } from './modules/rider/RiderDeliveriesView';

function lazyWithRetry<T extends React.ComponentType<any>>(
  loader: () => Promise<{ default: T }>
): React.LazyExoticComponent<T> {
  return lazy(async () => {
    try {
      return await loader();
    } catch (firstErr) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      try {
        return await loader();
      } catch {
        throw firstErr;
      }
    }
  });
}

const AccountControlCentre = lazyWithRetry(() =>
  import('./modules/business/AccountControlCentre').then((m) => ({ default: m.AccountControlCentre }))
);

interface SectionChunkErrorBoundaryProps {
  resetKey: string;
  children: React.ReactNode;
}

interface SectionChunkErrorBoundaryState {
  hasError: boolean;
}

class SectionChunkErrorBoundary extends React.Component<
  SectionChunkErrorBoundaryProps,
  SectionChunkErrorBoundaryState
> {
  state: SectionChunkErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): SectionChunkErrorBoundaryState {
    return { hasError: true };
  }

  componentDidUpdate(prevProps: SectionChunkErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  componentDidCatch(error: Error) {
    console.error('DeliverPin section load error:', error);
  }

  render() {
    if (this.state.hasError) {
      const offline = typeof navigator !== 'undefined' && !navigator.onLine;
      return (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-sm w-full dp-glass-prominent rounded-[24px] p-6 text-center space-y-3">
            <AlertTriangle className="w-7 h-7 text-amber-600 dark:text-amber-300 mx-auto" />
            <h2 className="text-base font-bold text-[#0A1C3F] dark:text-slate-100">
              {offline ? 'Section unavailable offline' : 'Could not load this section'}
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              {offline
                ? 'This screen has not been downloaded on this device yet. Connect to the internet once or reload when online.'
                : 'A newer version of DeliverPin may be available. Your saved records remain safe on this device.'}
            </p>
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => this.setState({ hasError: false })}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F] dark:text-slate-100"
              >
                Try again
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-full dp-glass-orange-cta text-xs font-bold"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reload
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const SectionLoadingFallback: React.FC = () => (
  <div
    role="status"
    aria-live="polite"
    className="flex-1 flex flex-col gap-3 p-4 lg:p-6 max-w-5xl w-full mx-auto"
  >
    <div className="h-24 rounded-[22px] bg-white/40 dark:bg-white/5 animate-pulse" />
    <div className="grid grid-cols-2 gap-3">
      <div className="h-20 rounded-[18px] bg-white/35 dark:bg-white/5 animate-pulse" />
      <div className="h-20 rounded-[18px] bg-white/35 dark:bg-white/5 animate-pulse" />
    </div>
    <div className="h-44 rounded-[22px] bg-white/30 dark:bg-white/5 animate-pulse" />
    <span className="sr-only">Loading section…</span>
  </div>
);

const AppShell: React.FC = () => {
  useLiquidGlassCapabilities();
  const {
    bootState,
    user,
    isRider,
    permissions,
    activeTab,
    setActiveTab,
    navSnapshot,
    customers,
    deliveries,
    activeBusiness,
    memberships,
    selectBusiness,
    syncHealth,
    notifications,
    markNotificationRead,
    authInviteOpen,
    authInviteCustomerName,
    dismissAuthInvite,
    signInWithGoogle,
    authLoading,
    pendingMigrationCount,
    confirmLocalMigrationToActiveBusiness,
    skipLocalMigrationKeepLocal,
    posLockActive,
    posRecoveryState,
    posRecoveryBusy,
    posRecoveryError,
    isOnline,
    completeGoogleRecovery,
  } = useApp();

  const [pinHereOpen, setPinHereOpen] = useState(false);
  const [initialNewDeliveryCustomer, setInitialNewDeliveryCustomer] = useState<Customer | null>(null);
  const [notifPromptOpen, setNotifPromptOpen] = useState(false);
  const [notifPromptBusy, setNotifPromptBusy] = useState(false);
  const [customerInitialSearch, setCustomerInitialSearch] = useState('');
  const [deliveriesInitialSubTab, setDeliveriesInitialSubTab] = useState<'deliveries' | 'route' | undefined>(undefined);
  const [depotModalOpen, setDepotModalOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [inviteToken, setInviteToken] = useState<string | null>(
    () => extractInviteTokenFromLocation() || getPendingInviteToken()
  );
  const [inviteCodeState, setInviteCodeState] = useState<{
    rawCode: string;
    preview: InvitationPreview;
  } | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('deliverpin_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [mobileKeyboardOpen, setMobileKeyboardOpen] = useState(false);
  const [notifDeliveryTargetId, setNotifDeliveryTargetId] = useState<string | null>(null);
  const [notifArrivalTargetId, setNotifArrivalTargetId] = useState<string | null>(null);
  const [deliveryToast, setDeliveryToast] = useState<{ text: string; tone: 'info' | 'warning' } | null>(null);
  const mandatoryDeliveryLock = useMemo(
    () => findMandatoryActiveDeliveryForUser(deliveries, user?.uid),
    [deliveries, user?.uid]
  );
  const posRecoveryActiveRef = useRef<boolean>(Boolean(posRecoveryState?.active));
  const mandatoryDeliveryActiveRef = useRef<boolean>(Boolean(mandatoryDeliveryLock));
  const posLockActiveRef = useRef<boolean>(posLockActive);

  // One-time, non-intrusive notification permission prompt when authenticated and not yet decided
  useEffect(() => {
    if (bootState !== 'authenticated') return;
    if (posRecoveryState?.active || mandatoryDeliveryLock) return;
    const NOTIF_DISMISSED_KEY = 'deliverpin_notif_prompt_dismissed_v1';
    try {
      if (window.localStorage.getItem(NOTIF_DISMISSED_KEY) === '1') return;
    } catch {
      return;
    }
    if (getNotificationPermissionState() === 'prompt') {
      const timer = window.setTimeout(() => {
        if (getNotificationPermissionState() === 'prompt') {
          setNotifPromptOpen(true);
        }
      }, 900);
      return () => window.clearTimeout(timer);
    }
  }, [bootState, posRecoveryState?.active, mandatoryDeliveryLock]);
  const bootStateRef = useRef(bootState);
  const membershipsRef = useRef(memberships);
  const activeBusinessIdRef = useRef<string | null>(activeBusiness?.id ?? null);
  const selectBusinessRef = useRef(selectBusiness);
  const processedNotifTapKeysRef = useRef<Set<string>>(new Set());
  posRecoveryActiveRef.current = Boolean(posRecoveryState?.active);
  mandatoryDeliveryActiveRef.current = Boolean(mandatoryDeliveryLock);
  posLockActiveRef.current = posLockActive;
  bootStateRef.current = bootState;
  membershipsRef.current = memberships;
  activeBusinessIdRef.current = activeBusiness?.id ?? null;
  selectBusinessRef.current = selectBusiness;

  // Derive selectedCustomer strictly from the active workspace's isolated 'customers' stack
  const selectedCustomer = useMemo(() => {
    const stack = navSnapshot.sectionStacks.customers;
    for (let i = stack.length - 1; i >= 0; i--) {
      const entry = stack[i];
      if (entry.routeId === 'customers:detail' && entry.entityId) {
        return customers.find((c) => c.id === entry.entityId) || null;
      }
    }
    return null;
  }, [navSnapshot.sectionStacks.customers, customers]);

  const setSelectedCustomer = (customer: Customer | null) => {
    if (!customer) {
      appNavigationManager.resetSectionToRoot('customers');
      return;
    }
    appNavigationManager.pushRoute('customers:detail', { entityId: customer.id });
  };

  // Hide mobile bottom navigation intentionally when soft keyboard opens for text entry
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const isTextEntryElement = (el: EventTarget | null): boolean => {
      if (!(el instanceof HTMLElement)) return false;
      if (el.isContentEditable) return true;
      if (el.tagName === 'TEXTAREA') return true;
      if (el.tagName === 'INPUT') {
        const type = (el as HTMLInputElement).type.toLowerCase();
        return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'hidden'].includes(type);
      }
      return false;
    };

    const handleFocusIn = (e: FocusEvent) => {
      if (window.innerWidth < 1024 && isTextEntryElement(e.target)) {
        setMobileKeyboardOpen(true);
      }
    };
    const handleFocusOut = () => {
      window.setTimeout(() => {
        if (!isTextEntryElement(document.activeElement)) {
          setMobileKeyboardOpen(false);
        }
      }, 60);
    };
    window.addEventListener('focusin', handleFocusIn);
    window.addEventListener('focusout', handleFocusOut);
    return () => {
      window.removeEventListener('focusin', handleFocusIn);
      window.removeEventListener('focusout', handleFocusOut);
    };
  }, []);

  // Attach browser History API coordination once on mount (replaceState on section switches, pushState inside sections)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    return appNavigationManager.attachBrowserHistory();
  }, []);

  // Unified centralized Android / swipe-back handler registered for the lifetime of AppShell.
  // Reads latest security flags via refs so toggling POS flags never tears down the handler.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    appNavigationManager.setBlockedGuard(
      () =>
        posRecoveryActiveRef.current ||
        mandatoryDeliveryActiveRef.current ||
        (posLockActiveRef.current && appNavigationManager.getActiveSection() !== 'sales')
    );

    const w = window as unknown as {
      __deliverPinHandleBack?: () => 'handled' | 'confirm_exit' | 'exit';
      __deliverPinAcceptInvite?: (rawToken: string) => boolean;
      __deliverPinOpenNotification?: (rawJson: string) => boolean;
      DeliverPinHost?: { notifyAppReady?: () => void };
    };

    const routeNotificationPayload = (raw: unknown): boolean => {
      const payload = parseNotificationPayload(raw);
      if (!payload) return false;
      // Deduplicate repeated bridge/intent replay of the same notification tap
      if (payload.dedupeKey) {
        if (processedNotifTapKeysRef.current.has(payload.dedupeKey)) {
          return true;
        }
        processedNotifTapKeysRef.current.add(payload.dedupeKey);
        if (processedNotifTapKeysRef.current.size > 50) {
          const oldest = processedNotifTapKeysRef.current.values().next().value;
          if (oldest) processedNotifTapKeysRef.current.delete(oldest);
        }
      }
      // Never bypass mandatory POS Google recovery or unauthenticated state
      if (
        posRecoveryActiveRef.current ||
        bootStateRef.current === 'initializing' ||
        bootStateRef.current === 'membership_verification' ||
        bootStateRef.current === 'unauthenticated'
      ) {
        savePendingNotificationPayload(payload);
        return true;
      }

      const resolved = resolveNotificationRoute(payload, {
        isAuthenticated: bootStateRef.current === 'authenticated',
        memberships: membershipsRef.current,
        activeBusinessId: activeBusinessIdRef.current,
      });
      if (!resolved.allowed || !resolved.targetBusinessId || !resolved.section) {
        return true; // Acknowledge & safely ignore unauthorized / cross-business payloads
      }

      const navigateNow = () => {
        if (resolved.subRoute === 'delivery_arrival' && resolved.entityId) {
          setNotifArrivalTargetId(resolved.entityId);
          setNotifDeliveryTargetId(resolved.entityId);
        } else if (resolved.subRoute === 'delivery_detail' && resolved.entityId) {
          setNotifDeliveryTargetId(resolved.entityId);
        }
        if (resolved.section) {
          appNavigationManager.switchSection(resolved.section);
        }
        if (resolved.subRoute === 'sales:orders') {
          appNavigationManager.pushRoute('sales:orders', {
            entityId: resolved.entityId,
            replaceSameLevel: true,
          });
        } else if (resolved.subRoute === 'sales:sales') {
          appNavigationManager.pushRoute('sales:sales', {
            entityId: resolved.entityId,
            replaceSameLevel: true,
          });
        } else if (resolved.subRoute === 'sales:inventory') {
          appNavigationManager.pushRoute('sales:inventory', {
            entityId: resolved.entityId,
            replaceSameLevel: true,
          });
        } else if (resolved.subRoute === 'sales:reports') {
          appNavigationManager.pushRoute('sales:reports', { replaceSameLevel: true });
        } else if (resolved.subRoute === 'account:settings:notifications') {
          appNavigationManager.pushRoute('account:settings:notifications', {
            replaceSameLevel: true,
          });
        } else if (resolved.subRoute === 'account:team') {
          appNavigationManager.pushRoute('account:team', { replaceSameLevel: true });
        }
        setNotifOpen(false);
      };

      if (resolved.targetBusinessId !== activeBusinessIdRef.current) {
        void selectBusinessRef.current(resolved.targetBusinessId).then(navigateNow);
      } else {
        navigateNow();
      }
      return true;
    };

    const acceptInviteToken = (rawToken: unknown): boolean => {
      if (typeof rawToken !== 'string' || !isValidInviteTokenFormat(rawToken)) return false;
      const trimmed = rawToken.trim();
      // Never bypass mandatory POS Google recovery screen with an invite deep link
      if (posRecoveryActiveRef.current) {
        savePendingInviteToken(trimmed);
        return true;
      }
      setInviteToken(trimmed);
      return true;
    };

    w.__deliverPinHandleBack = () => {
      // Mandatory Google recovery can NEVER be bypassed via Android Back button
      if (posRecoveryActiveRef.current) {
        return 'handled';
      }
      // Mandatory delivery confirmation can NEVER be bypassed via Android Back button
      if (mandatoryDeliveryActiveRef.current) {
        return 'handled';
      }
      const res = appNavigationManager.resolveBack();
      if (res.outcome === 'exit_app') {
        if (posLockActiveRef.current) {
          return 'handled';
        }
        return 'exit';
      }
      return 'handled';
    };

    w.__deliverPinAcceptInvite = acceptInviteToken;
    w.__deliverPinOpenNotification = routeNotificationPayload;

    const onInviteEvent = (e: Event) => {
      const token = (e as CustomEvent<{ token?: string }>).detail?.token;
      acceptInviteToken(token);
    };
    window.addEventListener('deliverpin:invite', onInviteEvent);

    return () => {
      window.removeEventListener('deliverpin:invite', onInviteEvent);
      appNavigationManager.setBlockedGuard(null);
      delete w.__deliverPinHandleBack;
      delete w.__deliverPinAcceptInvite;
      delete w.__deliverPinOpenNotification;
    };
  }, []);

  // Flush any notification tap queued while signed out or during mandatory POS recovery
  useEffect(() => {
    if (bootState !== 'authenticated' || posRecoveryState?.active) return;
    const queued = consumePendingNotificationPayload();
    if (!queued) return;
    const handler = (window as unknown as {
      __deliverPinOpenNotification?: (raw: string) => boolean;
    }).__deliverPinOpenNotification;
    if (typeof handler === 'function') {
      handler(JSON.stringify(queued));
    }
  }, [bootState, posRecoveryState?.active, memberships.length]);

  // Surface any invite token queued during mandatory POS Google recovery once recovery clears
  const prevRecoveryActiveRef = useRef<boolean>(Boolean(posRecoveryState?.active));
  useEffect(() => {
    const isNowActive = Boolean(posRecoveryState?.active);
    if (prevRecoveryActiveRef.current && !isNowActive) {
      const queued = getPendingInviteToken();
      if (queued && isValidInviteTokenFormat(queued)) {
        setInviteToken(queued);
      }
    }
    prevRecoveryActiveRef.current = isNowActive;
  }, [posRecoveryState?.active]);

  // Dismiss native Android splash screen & flush any queued invite intent once first usable screen is ready
  const appReadyNotifiedRef = useRef(false);
  useEffect(() => {
    if (bootState === 'initializing' || bootState === 'membership_verification') return;
    if (appReadyNotifiedRef.current) return;
    appReadyNotifiedRef.current = true;
    markStartup('first_usable_screen');
    try {
      const host = (window as unknown as { DeliverPinHost?: { notifyAppReady?: () => void } }).DeliverPinHost;
      host?.notifyAppReady?.();
    } catch {
      // Ignore outside native Android host
    }
  }, [bootState]);

  const toggleSidebar = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('deliverpin_sidebar_collapsed', next ? '1' : '0');
      } catch {
        // Ignore storage error
      }
      return next;
    });
  };

  const dismissInviteView = () => {
    setInviteToken(null);
    setInviteCodeState(null);
    appNavigationManager.clearInviteUrl();
  };

  const unreadCount = useMemo(() => notifications.filter((n) => !n.read).length, [notifications]);

  // Role-adapted navigation (no role switching inside the app)
  const navItems = useMemo(() => {
    if (isRider) {
      return [
        { id: 'deliveries' as PrimaryTab, label: 'Deliveries', icon: Truck },
        { id: 'account' as PrimaryTab, label: 'Account', icon: User },
      ];
    }
    const items: { id: PrimaryTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
      { id: 'home', label: 'Pin Here', icon: MapPin },
      { id: 'customers', label: 'Customers', icon: Users },
      { id: 'deliveries', label: 'Deliveries', icon: Truck },
    ];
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
      items.push({ id: 'sales', label: 'Sales', icon: ShoppingBag });
    }
    items.push({ id: 'account', label: 'Account', icon: User });
    return items;
  }, [isRider, permissions]);

  // Explicit single authoritative startup state machine
  if (bootState === 'initializing' || bootState === 'membership_verification') {
    return <SplashScreen />;
  }
  // Mandatory Google recovery screen overrides ALL routes, tabs, invitations, onboarding & login UI
  if (posRecoveryState?.active) {
    return (
      <PosGoogleRecoveryScreen
        recoveryState={posRecoveryState}
        isOnline={isOnline}
        busy={posRecoveryBusy}
        errorMessage={posRecoveryError}
        onContinueWithGoogle={() => {
          void completeGoogleRecovery();
        }}
      />
    );
  }
  if (inviteCodeState) {
    return (
      <InvitationAcceptView
        rawCode={inviteCodeState.rawCode}
        initialPreview={inviteCodeState.preview}
        onDismiss={dismissInviteView}
      />
    );
  }
  if (inviteToken) {
    return <InvitationAcceptView rawToken={inviteToken} onDismiss={dismissInviteView} />;
  }
  if (bootState === 'business_onboarding') {
    return (
      <BusinessOnboardingView
        onInviteCodeValidated={(rawCode, preview) => setInviteCodeState({ rawCode, preview })}
      />
    );
  }
  if (bootState === 'rider_onboarding') {
    return <RiderOnboardingView />;
  }

  const handleOpenCustomer = (customer: Customer) => {
    appNavigationManager.switchSection('customers');
    appNavigationManager.pushRoute('customers:detail', { entityId: customer.id });
  };

  const handleNavClick = (id: PrimaryTab) => {
    // Switching major sections preserves each section's independent internal stack without creating Back entries
    setActiveTab(id);
  };

  // Single authoritative visibility rule derived strictly from the central ROUTE_REGISTRY
  const isAtSectionRoot = shouldShowBottomNav(navSnapshot);
  const showBottomNav = isAtSectionRoot && !mobileKeyboardOpen;

  const renderMain = () => {
    if (activeTab === 'account') {
      return (
        <AccountControlCentre
          depotModalOpen={depotModalOpen}
          onSetDepotModalOpen={setDepotModalOpen}
        />
      );
    }

    if (isRider) {
      return (
        <RiderDeliveriesView
          initialDeliveryId={notifDeliveryTargetId}
          openArrivalForDeliveryId={notifArrivalTargetId}
          onClearNotificationTarget={() => {
            setNotifDeliveryTargetId(null);
            setNotifArrivalTargetId(null);
          }}
        />
      );
    }

    switch (activeTab) {
      case 'home':
        return (
          <HomePinHereView
            onOpenPinHere={() => setPinHereOpen(true)}
            onSelectCustomer={handleOpenCustomer}
            onSearchCustomers={(query) => {
              setSelectedCustomer(null);
              setCustomerInitialSearch(query);
              setActiveTab('customers');
            }}
            onViewRoute={() => {
              setDeliveriesInitialSubTab('route');
              setActiveTab('deliveries');
            }}
            onViewCustomers={() => {
              setSelectedCustomer(null);
              setActiveTab('customers');
            }}
          />
        );
      case 'customers':
        return (
          <CustomersView
            onOpenPinHere={() => setPinHereOpen(true)}
            selectedCustomer={selectedCustomer}
            onSelectCustomer={setSelectedCustomer}
            initialSearch={customerInitialSearch}
            onClearInitialSearch={() => setCustomerInitialSearch('')}
            onCreateOrderForCustomer={(c) => {
              setInitialNewDeliveryCustomer(c);
              setDeliveriesInitialSubTab('deliveries');
              setActiveTab('deliveries');
            }}
          />
        );
      case 'deliveries':
        return (
          <DeliveriesAndRouteView
            initialSubTab={deliveriesInitialSubTab}
            onClearInitialSubTab={() => setDeliveriesInitialSubTab(undefined)}
            initialNewDeliveryCustomer={initialNewDeliveryCustomer}
            onClearInitialNewDeliveryCustomer={() => setInitialNewDeliveryCustomer(null)}
            initialDeliveryId={notifDeliveryTargetId}
            openArrivalForDeliveryId={notifArrivalTargetId}
            onClearNotificationTarget={() => {
              setNotifDeliveryTargetId(null);
              setNotifArrivalTargetId(null);
            }}
            onSelectCustomer={handleOpenCustomer}
            onOpenDepotSetup={() => {
              setActiveTab('account');
              setDepotModalOpen(true);
            }}
          />
        );
      case 'sales':
        return (
          <SalesOrdersView
            onNavigateToDeliveries={() => setActiveTab('deliveries')}
          />
        );
      default:
        return (
          <HomePinHereView
            onOpenPinHere={() => setPinHereOpen(true)}
            onSelectCustomer={handleOpenCustomer}
            onSearchCustomers={(query) => {
              setSelectedCustomer(null);
              setCustomerInitialSearch(query);
              setActiveTab('customers');
            }}
            onViewRoute={() => {
              setDeliveriesInitialSubTab('route');
              setActiveTab('deliveries');
            }}
            onViewCustomers={() => {
              setSelectedCustomer(null);
              setActiveTab('customers');
            }}
          />
        );
    }
  };

  return (
    <div className="h-[100dvh] max-h-[100dvh] overflow-hidden w-full flex flex-col lg:flex-row dp-atmosphere">
      {/* Desktop Floating Midnight Navy Liquid Glass Sidebar (independent scroll container) */}
      <aside
        aria-label="Desktop sidebar"
        className={`hidden lg:flex lg:shrink-0 rounded-[26px] dp-glass-navy flex-col justify-between overflow-hidden z-30 dp-sidebar-motion ${
          sidebarCollapsed
            ? 'lg:w-0 lg:m-0 lg:opacity-0 lg:pointer-events-none lg:border-0'
            : 'lg:w-[244px] lg:m-3 lg:h-[calc(100dvh-1.5rem)] lg:opacity-100'
        }`}
      >
        <span aria-hidden="true" className="dp-refract-layer dp-refract-layer-soft opacity-35" />
        <div className="flex flex-col flex-1 min-h-0 relative z-10 w-[244px]">
          <div className="px-4 py-4 flex items-center justify-between gap-2 border-b border-white/12">
            <div className="flex items-center gap-2.5 min-w-0">
              <DeliverPinIcon size={32} elevated />
              <DeliverPinWordmark onDark size="md" />
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {user && notifications.length > 0 && (
                <button
                  type="button"
                  onClick={() => setNotifOpen(true)}
                  className="relative p-2 rounded-full bg-white/10 text-slate-200 hover:text-white hover:bg-white/20 border border-white/15 transition-colors"
                  aria-label="Operational notifications"
                >
                  <Bell className="w-4 h-4" />
                  {unreadCount > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 min-w-[1rem] min-h-[1rem] px-1 rounded-full bg-[#FF6B00] text-white text-[0.625rem] font-bold flex items-center justify-center tabular-nums shadow">
                      {unreadCount}
                    </span>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={toggleSidebar}
                className="p-2 rounded-full bg-white/10 text-slate-200 hover:text-white hover:bg-white/20 border border-white/15 transition-colors"
                aria-label="Hide sidebar"
                title="Hide sidebar"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            </div>
          </div>

          <nav className="p-3.5 space-y-1.5 flex-1 min-h-0 overflow-y-auto overscroll-contain" aria-label="Primary navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNavClick(item.id)}
                  className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-full text-sm font-semibold transition-colors text-left leading-snug ${
                    active
                      ? 'dp-glass-orange-cta font-bold'
                      : 'text-slate-200/90 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="min-w-0 break-words">{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-3.5 border-t border-white/12 space-y-2.5 relative z-10 w-[244px]">
          {!isRider && (
            <button
              type="button"
              onClick={() => setPinHereOpen(true)}
              className="w-full min-h-[44px] rounded-full dp-glass-orange-cta text-sm font-bold inline-flex items-center justify-center gap-2"
            >
              <MapPin className="w-4 h-4" />
              Pin Here
            </button>
          )}
          {user && activeBusiness ? (
            <WorkspaceSwitcher variant="sidebar" />
          ) : (
            <div className="px-2 pt-0.5 flex items-center justify-between gap-2 text-[0.6875rem] text-slate-300/80">
              <span className="truncate">{activeBusiness ? activeBusiness.name : 'Local workspace'}</span>
              <span className="shrink-0 w-2 h-2 rounded-full bg-teal-400/90" aria-hidden="true" />
            </div>
          )}
        </div>
      </aside>

      {/* Mobile Compact Navy Glass Header (stationary above scrolling main) */}
      {!(activeTab === 'customers' && selectedCustomer) && (
        <header className="lg:hidden shrink-0 z-30 mx-2.5 mt-2 rounded-[22px] dp-glass-navy px-4 pt-[max(0.625rem,env(safe-area-inset-top,0px))] pb-2.5 min-h-[54px] flex items-center justify-between gap-2 overflow-hidden">
          <div className="flex items-center gap-2 min-w-0 relative z-10 leading-none">
            <DeliverPinIcon size={28} />
            <DeliverPinWordmark onDark size="sm" />
          </div>
          <div className="flex items-center gap-1.5 relative z-10 shrink-0">
            <WorkspaceSwitcher variant="mobile" />
            {user && notifications.length > 0 && (
              <button
                type="button"
                onClick={() => setNotifOpen(true)}
                className="relative min-w-[38px] min-h-[38px] flex items-center justify-center rounded-full bg-white/10 border border-white/18 text-slate-100 hover:bg-white/20"
                aria-label="Operational notifications"
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-[1rem] min-h-[1rem] px-1 rounded-full bg-[#FF6B00] text-white text-[0.625rem] font-bold flex items-center justify-center tabular-nums">
                    {unreadCount}
                  </span>
                )}
              </button>
            )}
          </div>
        </header>
      )}

      {/* Main Content Area (sole vertical scroll container on both mobile and desktop) */}
      <main
        className={`flex-1 flex flex-col min-w-0 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain lg:h-[100dvh] lg:pb-6 relative transition-[padding-bottom] duration-200 ease-out ${
          showBottomNav ? 'pb-[calc(84px+env(safe-area-inset-bottom,0px))]' : 'pb-4'
        }`}
      >
        {sidebarCollapsed && (
          <div className="hidden lg:flex items-center justify-between gap-3 px-6 pt-3 pb-1 shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full dp-glass-navy">
                <DeliverPinIcon size={24} />
                <DeliverPinWordmark onDark size="sm" />
              </div>
              <button
                type="button"
                onClick={toggleSidebar}
                aria-label="Show sidebar"
                title="Show sidebar"
                className="inline-flex items-center gap-2 min-h-[36px] px-3.5 rounded-full dp-glass-control text-[#0A1C3F] dark:text-slate-100 text-xs font-semibold"
              >
                <PanelLeftOpen className="w-4 h-4" />
                <span>Menu</span>
              </button>
            </div>
            {user && notifications.length > 0 && (
              <button
                type="button"
                onClick={() => setNotifOpen(true)}
                className="relative min-h-[36px] px-3 rounded-full dp-glass-control text-[#0A1C3F] inline-flex items-center gap-1.5 text-xs font-semibold"
                aria-label="Operational notifications"
              >
                <Bell className="w-3.5 h-3.5" />
                {unreadCount > 0 && (
                  <span className="min-w-[16px] h-4 px-1 rounded-full bg-[#FF6B00] text-white text-[0.625rem] font-bold flex items-center justify-center tabular-nums">
                    {unreadCount}
                  </span>
                )}
              </button>
            )}
          </div>
        )}
        {/* Non-blocking alert ONLY when an unresolved sync error requires attention */}
        {syncHealth.unresolvedError && (
          <div className="mx-3 mt-2.5 lg:mr-7 lg:ml-7 rounded-2xl dp-glass-amber px-4 py-2.5 text-xs flex items-center gap-2 shrink-0">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-300 shrink-0" />
            <span>{syncHealth.unresolvedError}</span>
          </div>
        )}
        <div className="flex-1 flex flex-col min-w-0">
          <SectionChunkErrorBoundary resetKey={activeTab}>
            <Suspense fallback={<SectionLoadingFallback />}>{renderMain()}</Suspense>
          </SectionChunkErrorBoundary>
        </div>
      </main>

      {/* Mobile Stationary Viewport-Root Bottom Navigation (visible strictly at main section roots) */}
      {typeof document !== 'undefined' &&
        showBottomNav &&
        createPortal(
          <nav
            className="lg:hidden fixed left-0 right-0 bottom-0 z-40 dp-glass-navigation overflow-hidden pb-safe animate-dp-fade"
            aria-label="Bottom navigation"
          >
            <span aria-hidden="true" className="dp-refract-layer dp-refract-layer-soft opacity-45" />
            <div
              className="relative z-10 grid min-h-[64px] py-1 px-1.5 items-center max-w-full"
              style={{ gridTemplateColumns: `repeat(${navItems.length}, minmax(0, 1fr))` }}
            >
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[48px] py-1 mx-0.5 rounded-[18px] transition-colors active:scale-95 ${
                      active
                        ? 'text-[#FF6B00] bg-orange-500/12 dark:bg-orange-500/20 shadow-[inset_0_1px_0_rgba(255,255,255,0.65)]'
                        : 'text-[#334866] dark:text-slate-300 hover:text-[#0A1C3F] dark:hover:text-white'
                    }`}
                  >
                    <Icon className="w-[20px] h-[20px] shrink-0" />
                    <span className="text-[0.625rem] font-bold tracking-tight leading-tight text-center break-words max-w-full px-0.5">
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </nav>,
          document.body
        )}

      {/* Pin Here Modal */}
      <PinHereModal
        open={pinHereOpen}
        onClose={() => setPinHereOpen(false)}
      />

      {/* Optional Post-Save Google Sign-In Invitation (Scenarios B & C) */}
      <AuthInviteModal
        open={authInviteOpen}
        onClose={dismissAuthInvite}
        onSignIn={signInWithGoogle}
        loading={authLoading}
        savedCustomerName={authInviteCustomerName}
      />

      {/* Local Data Ownership Decision Modal when joining an existing business */}
      <ModalSheet
        open={pendingMigrationCount > 0}
        onClose={() => void skipLocalMigrationKeepLocal()}
        title="Existing device records found"
        subtitle={`You have ${pendingMigrationCount} customer location(s) stored on this device`}
        size="sm"
      >
        <div className="space-y-4 text-sm text-slate-700">
          <p>
            Should these previously saved local locations be copied into{' '}
            <span className="font-bold text-[#0A1C3F]">{activeBusiness?.name}</span>? To protect privacy, DeliverPin never transfers local records into an existing business automatically.
          </p>
          <div className="flex flex-col gap-2.5">
            <button
              type="button"
              onClick={() => void confirmLocalMigrationToActiveBusiness()}
              className="w-full min-h-[46px] rounded-full dp-glass-orange-cta text-sm font-bold"
            >
              Copy to {activeBusiness?.name}
            </button>
            <button
              type="button"
              onClick={() => void skipLocalMigrationKeepLocal()}
              className="w-full min-h-[44px] rounded-full dp-glass-control text-sm font-semibold"
            >
              Keep separate on this device
            </button>
          </div>
        </div>
      </ModalSheet>

      {/* Operational Notifications Modal (never routine sync notifications) */}
      <ModalSheet
        open={notifOpen}
        onClose={() => setNotifOpen(false)}
        title="Operational Notifications"
        subtitle="Dispatch & delivery events"
        size="md"
      >
        {notifications.length === 0 ? (
          <p className="text-sm text-slate-500 py-4">No operational notifications yet.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {notifications.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => {
                  void markNotificationRead(n.id);
                  const handler = (window as unknown as {
                    __deliverPinOpenNotification?: (raw: string) => boolean;
                  }).__deliverPinOpenNotification;
                  if (typeof handler === 'function') {
                    handler(
                      JSON.stringify({
                        id: n.id,
                        type: n.type,
                        category: n.category,
                        businessId: n.businessId,
                        deliveryId: n.deliveryId,
                        dispatchId: n.dispatchId,
                        orderId: n.orderId,
                        saleId: n.saleId,
                        productId: n.productId,
                        targetScreen: n.targetScreen,
                      })
                    );
                  }
                }}
                className={`w-full text-left py-3 px-2 rounded-lg transition-colors ${
                  n.read ? 'opacity-70' : 'bg-orange-50/40'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-bold text-[#0A1C3F]">{n.title}</p>
                  <span className="text-[0.625rem] text-slate-500 shrink-0">
                    {new Date(n.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <p className="text-xs text-slate-600 mt-0.5">{n.body}</p>
              </button>
            ))}
          </div>
        )}
      </ModalSheet>

      {/* One-time Notification Permission Prompt (Android 13+ POST_NOTIFICATIONS & Web) */}
      <ModalSheet
        open={notifPromptOpen && !mandatoryDeliveryLock && !posRecoveryState?.active}
        onClose={() => {
          try {
            window.localStorage.setItem('deliverpin_notif_prompt_dismissed_v1', '1');
          } catch {
            // ignore storage errors
          }
          setNotifPromptOpen(false);
        }}
        title="Stay Updated on Deliveries"
        size="sm"
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={notifPromptBusy}
              onClick={() => {
                try {
                  window.localStorage.setItem('deliverpin_notif_prompt_dismissed_v1', '1');
                } catch {
                  // ignore storage errors
                }
                setNotifPromptOpen(false);
              }}
              className="min-h-[42px] px-4 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F] disabled:opacity-50"
            >
              Not Now
            </button>
            <button
              type="button"
              disabled={notifPromptBusy}
              onClick={async () => {
                setNotifPromptBusy(true);
                try {
                  window.localStorage.setItem('deliverpin_notif_prompt_dismissed_v1', '1');
                } catch {
                  // ignore storage errors
                }
                try {
                  const res = await requestNotificationPermission();
                  if (res === 'granted') {
                    setDeliveryToast({ text: 'Notifications enabled for delivery updates.', tone: 'info' });
                    window.setTimeout(() => {
                      setDeliveryToast((prev) =>
                        prev?.text === 'Notifications enabled for delivery updates.' ? null : prev
                      );
                    }, 4000);
                  }
                } finally {
                  setNotifPromptBusy(false);
                  setNotifPromptOpen(false);
                }
              }}
              className="min-h-[42px] px-5 rounded-full dp-glass-orange-cta text-xs font-bold disabled:opacity-50"
            >
              {notifPromptBusy ? 'Enabling...' : 'Enable Notifications'}
            </button>
          </div>
        }
      >
        <div className="space-y-2.5 text-xs text-slate-600 dark:text-slate-300">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full dp-glass-regular flex items-center justify-center shrink-0">
              <Bell className="w-5 h-5 text-[#FF6B00]" />
            </div>
            <p className="font-semibold text-[#0A1C3F] dark:text-slate-100">
              Turn on notifications so you never miss important delivery alerts.
            </p>
          </div>
          <p>
            Receive timely updates for new delivery assignments, offers, reassignments, and arrival confirmations.
            You can change this anytime in Account &rarr; Notifications.
          </p>
        </div>
      </ModalSheet>

      {/* Persisted non-dismissible Delivery Completion Gate (Arrival -> Handover -> Payment) */}
      {bootState === 'authenticated' && !posRecoveryState?.active && mandatoryDeliveryLock && (
        <MandatoryDeliveryExecutionModal
          delivery={mandatoryDeliveryLock.delivery}
          step={mandatoryDeliveryLock.requiredStep}
          locked
          onFinished={(text, tone) => {
            setDeliveryToast({ text, tone });
            window.setTimeout(() => {
              setDeliveryToast((prev) => (prev?.text === text ? null : prev));
            }, 6500);
          }}
        />
      )}

      {/* Brief non-blocking confirmation toast after completing mandatory delivery flow */}
      {deliveryToast && typeof document !== 'undefined' && createPortal(
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-24 lg:bottom-6 left-1/2 -translate-x-1/2 z-[85] max-w-md w-[calc(100%-2rem)] px-4 py-3 rounded-2xl shadow-lg border text-xs font-semibold flex items-center justify-between gap-3 ${
            deliveryToast.tone === 'warning'
              ? 'bg-amber-50 border-amber-300 text-amber-950'
              : 'bg-teal-50 border-teal-300 text-[#0F766E]'
          }`}
        >
          <span>{deliveryToast.text}</span>
          <button
            type="button"
            onClick={() => setDeliveryToast(null)}
            className="underline shrink-0"
          >
            Dismiss
          </button>
        </div>,
        document.body
      )}
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <LiquidGlassFilters />
      <AppProvider>
        <AppShell />
      </AppProvider>
    </ErrorBoundary>
  );
}
