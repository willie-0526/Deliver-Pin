/**
 * Guided Order-to-Delivery Wizard (5 Focused Screens)
 * Replaces the standalone orphan "New Delivery" flow with one traceable chain:
 *   1. Select / Add Customer
 *   2. Create Order (+ atomic single linked Delivery)
 *   3. Choose Delivery Person (I will deliver / My staff or riders / External rider) + Confirm Summary
 *   4. Payment Check (M-Pesa Till/Paybill instructions, Awaiting Verification gate, Verify/Reject)
 *   5. Delivery Progress Tracker
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  MapPin,
  Plus,
  Search,
  ShieldCheck,
  Truck,
  User,
  UserCheck,
  Users,
  Wallet,
} from 'lucide-react';
import { ModalSheet } from '../../components/ModalSheet';
import { GlassSelect } from '../../components/GlassSelect';
import { useApp } from '../../core/AppContext';
import {
  assignDeliveryOwnerSelf,
  assignDeliverySpecificRider,
  createExternalDeliveryOffer,
  fetchAvailableExternalRiders,
} from '../../core/cloudService';
import {
  buildLinkedDeliveryForOrder,
  classifySubmittedPayment,
  DELIVERY_STATUS_LABELS,
  evaluateExternalDispatchGate,
  evaluateOrderPaymentTrust,
  formatMpesaInstructions,
  getDeliveryProgressIndex,
  getDeterministicPaymentRecordId,
  WORKFLOW_STEP_ORDER,
} from '../../core/deliveryWorkflow';
import { formatMoney, parseMoneyToMinor } from '../../core/money';
import {
  generateId,
  generateSequenceNumber,
} from '../../core/validation';
import type {
  Customer,
  Delivery,
  ExternalRiderProfile,
  Order,
  PaymentMethod,
  RiderRelationship,
  SaleLineItem,
} from '../../core/types';
import { LineItemsEditor } from './SalesOrdersView';

export type WizardScreen = 1 | 2 | 3 | 4 | 5;

const SCREEN_TITLES: Record<WizardScreen, { title: string; subtitle: string }> = {
  1: { title: 'Select Customer', subtitle: 'Step 1 of 5 · Choose or add the recipient' },
  2: { title: 'Create Order', subtitle: 'Step 2 of 5 · Items, payment & delivery notes' },
  3: { title: "Who's delivering?", subtitle: 'Step 3 of 5 · Choose Me, My Rider, or DeliverPin Rider' },
  4: { title: 'Payment Check', subtitle: 'Step 4 of 5 · Verify payment before dispatch' },
  5: { title: 'Delivery Progress', subtitle: 'Step 5 of 5 · Track status & completion' },
};

interface GuidedOrderDeliveryWizardProps {
  open: boolean;
  onClose: () => void;
  /** Optional starting point (e.g. jump straight to step 3/4 for an existing order/delivery) */
  initialStep?: WizardScreen;
  initialCustomer?: Customer | null;
  initialOrder?: Order | null;
  initialDelivery?: Delivery | null;
  onCompleted?: (delivery: Delivery) => void;
}

export const GuidedOrderDeliveryWizard: React.FC<GuidedOrderDeliveryWizardProps> = ({
  open,
  onClose,
  initialStep = 1,
  initialCustomer = null,
  initialOrder = null,
  initialDelivery = null,
  onCompleted,
}) => {
  const {
    workspaceId,
    user,
    activeBusiness,
    businessProfile,
    activeMembership,
    isOwner,
    isOnline,
    permissions,
    customers,
    products,
    orders,
    deliveries,
    teamMembers,
    saveCustomer,
    saveOrderWithDelivery,
    saveDelivery,
    persistDeliveryLocally,
    recordOrderPayment,
    verifyOrRejectOrderPayment,
    recordExternalRiderFeeExpense,
  } = useApp();

  const [step, setStep] = useState<WizardScreen>(initialStep);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(initialCustomer);
  const [activeOrderId, setActiveOrderId] = useState<string | null>(initialOrder?.id || null);
  const [activeDeliveryId, setActiveDeliveryId] = useState<string | null>(initialDelivery?.id || null);
  const draftOrderIdRef = useRef<string | null>(initialOrder?.id || null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Screen 1: Customer search or quick-add
  const [customerSearch, setCustomerSearch] = useState('');
  const [addingCustomer, setAddingCustomer] = useState(false);
  const [newCustName, setNewCustName] = useState('');
  const [newCustPhone, setNewCustPhone] = useState('');
  const [newCustAddress, setNewCustAddress] = useState('');
  const [newCustLandmark, setNewCustLandmark] = useState('');

  // Screen 2: Order creation (reuses LineItemsEditor!)
  const [orderItems, setOrderItems] = useState<SaleLineItem[]>([]);
  const [discountInput, setDiscountInput] = useState('0');
  const [initialPaidInput, setInitialPaidInput] = useState('0');
  const [initialPayMethod, setInitialPayMethod] = useState<PaymentMethod>('mpesa');
  const [initialPayRef, setInitialPayRef] = useState('');
  const [cashConfirmedInHand, setCashConfirmedInHand] = useState(false);
  const [deliveryInstructions, setDeliveryInstructions] = useState('');
  const [orderNotes, setOrderNotes] = useState('');

  // Screen 3: Assignment choice & confirmation summary
  const [relationChoice, setRelationChoice] = useState<RiderRelationship>('owner_self');
  const [selectedInternalUid, setSelectedInternalUid] = useState<string>('');
  const [externalRiders, setExternalRiders] = useState<ExternalRiderProfile[]>([]);
  const [loadingExternal, setLoadingExternal] = useState(false);
  const [selectedExternalUid, setSelectedExternalUid] = useState<string>('');
  const [externalFeeInput, setExternalFeeInput] = useState('');
  const [confirmingAssign, setConfirmingAssign] = useState(false);

  // Screen 4: Payment reference submission
  const [payAmountInput, setPayAmountInput] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('mpesa');
  const [payReference, setPayReference] = useState('');
  const [payConfirmedInHand, setPayConfirmedInHand] = useState(false);

  // Live reactive references from AppContext
  const activeOrder = useMemo(
    () => (activeOrderId ? orders.find((o) => o.id === activeOrderId) || initialOrder : initialOrder),
    [activeOrderId, orders, initialOrder]
  );
  const activeDelivery = useMemo(
    () => (activeDeliveryId ? deliveries.find((d) => d.id === activeDeliveryId) || initialDelivery : initialDelivery),
    [activeDeliveryId, deliveries, initialDelivery]
  );

  // Reset cleanly on open
  useEffect(() => {
    if (!open) return;
    setStep(initialStep);
    setSelectedCustomer(initialCustomer);
    setActiveOrderId(initialOrder?.id || null);
    setActiveDeliveryId(initialDelivery?.id || null);
    draftOrderIdRef.current = initialOrder?.id || null;
    setError(null);
    setNotice(null);
    setAddingCustomer(false);
    setConfirmingAssign(false);
    setCustomerSearch('');
    setOrderItems([]);
    setDiscountInput('0');
    setInitialPaidInput('0');
    setInitialPayMethod('mpesa');
    setInitialPayRef('');
    setCashConfirmedInHand(false);
    setDeliveryInstructions(initialDelivery?.instructions || initialOrder?.deliveryInstructions || '');
    setOrderNotes('');
    setRelationChoice('owner_self');
    setSelectedInternalUid('');
    setSelectedExternalUid('');
    setExternalFeeInput('');
    setPayAmountInput('');
    setPayReference('');
    setPayConfirmedInHand(false);
  }, [open, initialStep, initialCustomer, initialOrder, initialDelivery]);

  // Load real verified external riders ONLY when user selects External rider tab on Step 3
  useEffect(() => {
    if (!open || step !== 3 || relationChoice !== 'external_rider') return;
    let cancelled = false;
    setLoadingExternal(true);
    fetchAvailableExternalRiders()
      .then((rows) => {
        if (cancelled) return;
        setExternalRiders(rows);
      })
      .finally(() => {
        if (!cancelled) setLoadingExternal(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, step, relationChoice]);

  const filteredCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    const list = customers.filter((c) => !c.deletedAt);
    if (!q) return list.slice(0, 30);
    return list
      .filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          (c.phone || '').toLowerCase().includes(q) ||
          (c.neighbourhood || '').toLowerCase().includes(q)
      )
      .slice(0, 30);
  }, [customers, customerSearch]);

  const eligibleInternalMembers = useMemo(
    () =>
      teamMembers.filter(
        (m) =>
          m.status === 'active' &&
          !m.removedAt &&
          m.uid !== user?.uid &&
          (m.role === 'rider' || m.role === 'staff')
      ),
    [teamMembers, user?.uid]
  );

  const selectedExternalRider = useMemo(
    () => externalRiders.find((r) => r.uid === selectedExternalUid) || null,
    [externalRiders, selectedExternalUid]
  );

  const selectedInternalMember = useMemo(
    () => eligibleInternalMembers.find((m) => m.uid === selectedInternalUid) || null,
    [eligibleInternalMembers, selectedInternalUid]
  );

  // Screen 2 totals
  const subtotalMinor = orderItems.reduce((sum, i) => sum + i.lineTotalMinor, 0);
  const discountMinor = Math.min(subtotalMinor, Math.max(0, parseMoneyToMinor(discountInput) || 0));
  const totalMinor = Math.max(0, subtotalMinor - discountMinor);
  const initialPaidMinor = Math.min(totalMinor, Math.max(0, parseMoneyToMinor(initialPaidInput) || 0));

  const orderTrust = useMemo(
    () => (activeOrder ? evaluateOrderPaymentTrust(activeOrder) : null),
    [activeOrder]
  );

  const mpesaInfo = useMemo(
    () => formatMpesaInstructions(businessProfile?.mpesaSettings, activeOrder?.orderNumber || 'ORDER'),
    [businessProfile?.mpesaSettings, activeOrder?.orderNumber]
  );

  const canVerifyPayment =
    isOwner ||
    permissions.canManageSales ||
    permissions.canManageOrders ||
    permissions.canViewFinancialReports;

  // --- Handlers ---

  const handleSaveNewCustomer = async () => {
    setError(null);
    if (!newCustName.trim()) {
      setError('Customer name is required.');
      return;
    }
    if (!newCustPhone.trim()) {
      setError('Customer phone number is required.');
      return;
    }
    setBusy(true);
    try {
      const now = Date.now();
      const customer: Customer = {
        id: generateId('cust'),
        businessId: workspaceId,
        name: newCustName.trim(),
        businessName: '',
        phone: newCustPhone.trim(),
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
        physicalAddress: newCustAddress.trim(),
        neighbourhood: '',
        landmark: newCustLandmark.trim(),
        locationDescription: '',
        outstandingBalanceMinor: 0,
        createdAt: now,
        updatedAt: now,
        createdBy: user?.uid || 'local',
        updatedBy: user?.uid || 'local',
        version: 0,
        deletedAt: null,
      };
      await saveCustomer(customer);
      setSelectedCustomer(customer);
      setAddingCustomer(false);
      setStep(2);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save customer.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateOrderAndLinkedDelivery = async () => {
    setError(null);
    if (!selectedCustomer) {
      setError('Please select a customer first.');
      setStep(1);
      return;
    }
    if (orderItems.length === 0) {
      setError('Add at least one product or custom item to the order.');
      return;
    }
    setBusy(true);
    try {
      const now = Date.now();
      if (!draftOrderIdRef.current) {
        draftOrderIdRef.current = generateId('ord');
      }
      const orderId = draftOrderIdRef.current;
      const orderNumber = generateSequenceNumber('ORD');
      const deliveryNumber = generateSequenceNumber('DLV');
      const actorUid = user?.uid || 'local';
      const actorName = user?.displayName || activeMembership?.displayName || 'Business';

      const paymentHistory =
        initialPaidMinor > 0 && initialPayMethod !== 'credit'
          ? [
              classifySubmittedPayment({
                id: getDeterministicPaymentRecordId(
                  orderId,
                  initialPayMethod,
                  initialPayRef,
                  initialPaidMinor
                ),
                businessId: workspaceId,
                orderId,
                method: initialPayMethod,
                amountMinor: initialPaidMinor,
                reference: initialPayRef,
                recordedBy: actorUid,
                recordedByName: actorName,
                source: 'order',
                isAuthorizedCashConfirmation: initialPayMethod === 'cash' && cashConfirmedInHand,
                nowMs: now,
              }),
            ]
          : [];

      const order: Order = {
        id: orderId,
        businessId: workspaceId,
        orderNumber,
        customerId: selectedCustomer.id,
        customerName: selectedCustomer.name,
        items: orderItems,
        subtotalMinor,
        discountMinor,
        totalMinor,
        amountPaidMinor: initialPaidMinor,
        paymentStatus:
          initialPaidMinor >= totalMinor && totalMinor > 0
            ? 'paid'
            : initialPaidMinor > 0
              ? 'partial'
              : 'unpaid',
        paymentHistory,
        deliveryInstructions: deliveryInstructions.trim(),
        status: 'confirmed',
        deliveryRequired: true,
        deliveryId: null,
        saleId: null,
        orderDate: now,
        notes: orderNotes.trim(),
        createdBy: actorUid,
        createdAt: now,
        updatedAt: now,
        version: 0,
      };

      const linkedDelivery = buildLinkedDeliveryForOrder({
        order,
        customer: selectedCustomer,
        deliveryNumber,
        instructions: deliveryInstructions.trim(),
        actorUid,
        nowMs: now,
      });

      const balanceDelta = Math.max(0, totalMinor - initialPaidMinor);
      const saved = await saveOrderWithDelivery(order, linkedDelivery, balanceDelta);
      setActiveOrderId(saved.order.id);
      setActiveDeliveryId(saved.delivery.id);
      setPayAmountInput(
        String(Math.max(0, (saved.order.totalMinor - (saved.order.amountPaidMinor || 0)) / 100))
      );
      setNotice(`Saved order ${saved.order.orderNumber} and linked delivery ${saved.delivery.deliveryNumber}.`);
      setStep(3);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save order and delivery.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmAssignment = async () => {
    setError(null);
    if (!activeDelivery) return;
    const actor = {
      uid: user?.uid || 'local',
      name: user?.displayName || activeMembership?.displayName || 'Owner',
    };
    const trust = activeOrder ? evaluateOrderPaymentTrust(activeOrder) : null;
    const advanceVerified = Boolean(trust?.advanceFullyVerified);

    setBusy(true);
    try {
      if (relationChoice === 'owner_self') {
        const updated =
          workspaceId !== 'local' && isOnline
            ? await assignDeliveryOwnerSelf(activeDelivery, actor, activeOrder)
            : {
                ...activeDelivery,
                status: 'accepted' as const,
                assignmentMode: 'owner_self' as const,
                riderRelation: 'owner_self' as const,
                assignedToUid: actor.uid,
                assignedToName: actor.name,
                assignedToRole: 'owner' as const,
                acceptedAt: Date.now(),
                requiresAdvancePayment: false,
                updatedAt: Date.now(),
              };
        if (workspaceId !== 'local' && isOnline) {
          await persistDeliveryLocally(updated);
        } else {
          await saveDelivery(updated);
        }
        setNotice(`Assigned ${updated.deliveryNumber} to you.`);
        setConfirmingAssign(false);
        setStep(4);
      } else if (relationChoice === 'internal_member') {
        if (!selectedInternalMember) {
          setError('Choose a staff member or rider from your business.');
          setBusy(false);
          return;
        }
        const updated =
          workspaceId !== 'local' && isOnline
            ? await assignDeliverySpecificRider(
                activeDelivery,
                { uid: selectedInternalMember.uid, name: selectedInternalMember.displayName },
                actor,
                false,
                { expirySeconds: activeBusiness?.dispatchExpirySeconds || 120, localOrderCandidate: activeOrder }
              )
            : {
                ...activeDelivery,
                status: 'assigned' as const,
                assignmentMode: 'specific_rider' as const,
                riderRelation: 'internal_member' as const,
                assignedToUid: selectedInternalMember.uid,
                assignedToName: selectedInternalMember.displayName,
                assignedToRole: selectedInternalMember.role,
                requiresAdvancePayment: false,
                acceptedAt: null,
                updatedAt: Date.now(),
              };
        if (workspaceId !== 'local' && isOnline) {
          await persistDeliveryLocally(updated);
        } else {
          await saveDelivery(updated);
        }
        setNotice(`Sent assignment to ${selectedInternalMember.displayName}. Waiting for acceptance.`);
        setConfirmingAssign(false);
        setStep(4);
      } else {
        if (!selectedExternalRider) {
          setError('Choose a verified independent rider.');
          setBusy(false);
          return;
        }
        const feeMinor = Math.max(
          0,
          parseMoneyToMinor(externalFeeInput) ?? selectedExternalRider.baseDeliveryFeeMinor
        );
        const res = await createExternalDeliveryOffer({
          delivery: activeDelivery,
          businessName: activeBusiness?.name || businessProfile?.businessName || 'DeliverPin Business',
          rider: selectedExternalRider,
          deliveryFeeMinor: feeMinor,
          advancePaymentVerified: advanceVerified,
          actor,
        });
        await persistDeliveryLocally(res.delivery);
        setNotice(
          advanceVerified
            ? `Offer sent to ${selectedExternalRider.displayName}.`
            : `Offer prepared for ${selectedExternalRider.displayName}. Verify advance payment before dispatch.`
        );
        setConfirmingAssign(false);
        setStep(4);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Assignment failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitPaymentRef = async () => {
    setError(null);
    if (!activeOrder) return;
    const amtMinor = parseMoneyToMinor(payAmountInput);
    if (!amtMinor || amtMinor <= 0) {
      setError('Enter a valid payment amount.');
      return;
    }
    if (payMethod === 'mpesa' && !payReference.trim()) {
      setError('Enter the M-Pesa transaction reference to submit for verification.');
      return;
    }
    setBusy(true);
    try {
      const actorUid = user?.uid || 'local';
      const actorName = user?.displayName || activeMembership?.displayName || 'Business';
      const payment = classifySubmittedPayment({
        id: getDeterministicPaymentRecordId(activeOrder.id, payMethod, payReference, amtMinor),
        businessId: workspaceId,
        orderId: activeOrder.id,
        deliveryId: activeDelivery?.id,
        method: payMethod,
        amountMinor: amtMinor,
        reference: payReference,
        recordedBy: actorUid,
        recordedByName: actorName,
        source: 'order',
        paidDirectlyToBusiness: payMethod === 'mpesa' || payMethod === 'bank_transfer',
        isAuthorizedCashConfirmation: payMethod === 'cash' && payConfirmedInHand,
      });
      await recordOrderPayment(activeOrder.id, payment);
      setPayReference('');
      setPayConfirmedInHand(false);
      setNotice(
        payment.verificationStatus === 'verified'
          ? 'Cash payment confirmed by authorised business user.'
          : 'Payment recorded as Awaiting Verification. Confirm receipt before dispatching an external rider.'
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to record payment.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyPayment = async (paymentId: string, decision: 'verify' | 'reject') => {
    if (!activeOrder) return;
    setError(null);
    setBusy(true);
    try {
      await verifyOrRejectOrderPayment({
        orderId: activeOrder.id,
        paymentId,
        decision,
      });
      setNotice(
        decision === 'verify'
          ? 'Payment verified. External rider dispatch gate updated.'
          : 'Payment marked rejected.'
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update payment status.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecordDeliveryFeeExpense = async () => {
    if (!activeDelivery || !activeDelivery.deliveryFeeMinor || activeDelivery.deliveryFeeMinor <= 0) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await recordExternalRiderFeeExpense({
        delivery: activeDelivery,
        feeMinor: activeDelivery.deliveryFeeMinor,
        method: 'mpesa',
      });
      setNotice('Delivery fee recorded as a separate business Transport expense.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not record delivery fee expense.');
    } finally {
      setBusy(false);
    }
  };

  const meta = SCREEN_TITLES[step];
  const progressIdx = activeDelivery ? getDeliveryProgressIndex(activeDelivery.status) : 0;
  const externalGate = activeDelivery ? evaluateExternalDispatchGate(activeDelivery) : { allowed: true, reason: null };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title={meta.title}
      subtitle={meta.subtitle}
      size="lg"
    >
      <div className="space-y-4">
        {/* Compact 5-step progress bar */}
        <div className="grid grid-cols-5 gap-1.5" aria-label="Workflow progress">
          {([1, 2, 3, 4, 5] as WizardScreen[]).map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => {
                if (n === 1 && !activeOrder) setStep(1);
                if (n === 2 && selectedCustomer && !activeOrder) setStep(2);
                if (n >= 3 && activeDelivery) setStep(n);
              }}
              className={`h-2 rounded-full transition-colors ${
                n === step
                  ? 'bg-[#FF6B00]'
                  : n < step
                    ? 'bg-[#0F766E]'
                    : 'bg-slate-200'
              }`}
              title={SCREEN_TITLES[n].title}
            />
          ))}
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div className="p-3 rounded-xl bg-teal-50 border border-teal-200 text-xs text-[#0F766E] flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{notice}</span>
          </div>
        )}

        {/* SCREEN 1: SELECT OR ADD CUSTOMER */}
        {step === 1 && (
          <div className="space-y-3">
            {!addingCustomer ? (
              <>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      value={customerSearch}
                      onChange={(e) => setCustomerSearch(e.target.value)}
                      placeholder="Search customer by name or phone..."
                      className="w-full min-h-[42px] pl-9 pr-3 rounded-xl border border-slate-300 bg-white/90 text-sm text-[#0A1C3F]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setAddingCustomer(true)}
                    className="min-h-[42px] px-3.5 rounded-xl dp-glass-control text-xs font-bold text-[#0A1C3F] inline-flex items-center gap-1.5 shrink-0"
                  >
                    <Plus className="w-4 h-4" />
                    New
                  </button>
                </div>

                <div className="max-h-[340px] overflow-y-auto divide-y divide-slate-200/80 rounded-2xl border border-slate-200/80 bg-white/70">
                  {filteredCustomers.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500">
                      No matching customers. Tap <strong>New</strong> to add one.
                    </div>
                  ) : (
                    filteredCustomers.map((c) => {
                      const active = selectedCustomer?.id === c.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setSelectedCustomer(c);
                            setStep(2);
                          }}
                          className={`w-full px-4 py-3 text-left flex items-center justify-between gap-3 transition-colors hover:bg-slate-50 ${
                            active ? 'bg-orange-50/70' : ''
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-[#0A1C3F] truncate">{c.name}</p>
                            <p className="text-xs text-slate-600 truncate">
                              {c.phone || 'No phone'}
                              {c.neighbourhood ? ` · ${c.neighbourhood}` : ''}
                            </p>
                          </div>
                          <span className="inline-flex items-center gap-1 text-[0.6875rem] font-semibold text-slate-500 shrink-0">
                            <MapPin className={`w-3.5 h-3.5 ${c.hasPin ? 'text-[#0F766E]' : 'text-amber-500'}`} />
                            {c.hasPin ? 'Pinned' : 'No pin'}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </>
            ) : (
              <div className="space-y-3 p-4 rounded-2xl border border-slate-200 bg-white/80">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-bold text-[#0A1C3F]">Add New Customer</h4>
                  <button
                    type="button"
                    onClick={() => setAddingCustomer(false)}
                    className="text-xs font-semibold text-slate-500"
                  >
                    Back to list
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="block font-semibold text-[#0A1C3F] mb-1">Full name *</label>
                    <input
                      value={newCustName}
                      onChange={(e) => setNewCustName(e.target.value)}
                      placeholder="e.g. Jane Wanjiku"
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-[#0A1C3F]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-[#0A1C3F] mb-1">Phone number *</label>
                    <input
                      value={newCustPhone}
                      onChange={(e) => setNewCustPhone(e.target.value)}
                      placeholder="e.g. 0712 345 678"
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-[#0A1C3F]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-[#0A1C3F] mb-1">Address / Estate</label>
                    <input
                      value={newCustAddress}
                      onChange={(e) => setNewCustAddress(e.target.value)}
                      placeholder="Optional"
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-[#0A1C3F]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-[#0A1C3F] mb-1">Landmark</label>
                    <input
                      value={newCustLandmark}
                      onChange={(e) => setNewCustLandmark(e.target.value)}
                      placeholder="Optional"
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-[#0A1C3F]"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleSaveNewCustomer}
                  className="w-full min-h-[44px] rounded-full dp-glass-orange-cta text-sm font-bold disabled:opacity-60"
                >
                  {busy ? 'Saving...' : 'Save Customer & Continue'}
                </button>
              </div>
            )}
          </div>
        )}

        {/* SCREEN 2: CREATE ORDER (REUSES LineItemsEditor!) */}
        {step === 2 && selectedCustomer && (
          <div className="space-y-4">
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2 text-xs">
              <div>
                <p className="font-bold text-[#0A1C3F]">{selectedCustomer.name}</p>
                <p className="text-slate-600">
                  {selectedCustomer.phone || 'No phone'}
                  {selectedCustomer.hasPin ? ' · Destination pin will lock to this order' : ' · No GPS pin yet'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setStep(1)}
                className="text-xs font-semibold text-[#FF6B00] shrink-0"
              >
                Change
              </button>
            </div>

            <LineItemsEditor products={products} items={orderItems} onChange={setOrderItems} />

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block font-semibold text-[#0A1C3F] mb-1">Discount (KES)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={discountInput}
                  onChange={(e) => setDiscountInput(e.target.value)}
                  className="w-full min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-[#0A1C3F]"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#0A1C3F] mb-1">Initial payment (KES)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={initialPaidInput}
                  onChange={(e) => setInitialPaidInput(e.target.value)}
                  className="w-full min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-[#0A1C3F]"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#0A1C3F] mb-1">Payment method</label>
                <GlassSelect
                  value={initialPayMethod}
                  onChange={(val) => setInitialPayMethod(val as PaymentMethod)}
                  ariaLabel="Payment method"
                  size="sm"
                  options={[
                    { value: 'mpesa', label: 'M-Pesa (Business Till/Paybill)' },
                    { value: 'cash', label: 'Cash' },
                    { value: 'bank_transfer', label: 'Bank Transfer' },
                    { value: 'credit', label: 'Unpaid / Credit' },
                  ]}
                />
              </div>
            </div>

            {initialPaidMinor > 0 && initialPayMethod === 'mpesa' && (
              <div className="text-xs">
                <label className="block font-semibold text-[#0A1C3F] mb-1">
                  M-Pesa reference (optional — marked Awaiting Verification)
                </label>
                <input
                  value={initialPayRef}
                  onChange={(e) => setInitialPayRef(e.target.value.toUpperCase())}
                  placeholder="e.g. TJK84H2P9Q"
                  className="w-full min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-[#0A1C3F] font-mono"
                />
              </div>
            )}

            {initialPaidMinor > 0 && initialPayMethod === 'cash' && (
              <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cashConfirmedInHand}
                  onChange={(e) => setCashConfirmedInHand(e.target.checked)}
                  className="mt-0.5 rounded"
                />
                <span>I confirm this cash has already been received directly by the business.</span>
              </label>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-semibold text-[#0A1C3F] mb-1">Delivery instructions</label>
                <input
                  value={deliveryInstructions}
                  onChange={(e) => setDeliveryInstructions(e.target.value)}
                  placeholder="Gate code, call on arrival, etc."
                  className="w-full min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-[#0A1C3F]"
                />
              </div>
              <div>
                <label className="block font-semibold text-[#0A1C3F] mb-1">Order notes</label>
                <input
                  value={orderNotes}
                  onChange={(e) => setOrderNotes(e.target.value)}
                  placeholder="Optional"
                  className="w-full min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-[#0A1C3F]"
                />
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-[#0A1C3F]/5 border border-slate-200 flex items-center justify-between">
              <div className="text-xs text-slate-600">
                <p>Order total (creates 1 linked delivery)</p>
                <p className="font-semibold text-[#0A1C3F]">
                  Balance due: {formatMoney(Math.max(0, totalMinor - initialPaidMinor))}
                </p>
              </div>
              <p className="text-lg font-extrabold text-[#0A1C3F] tabular-nums">
                {formatMoney(totalMinor)}
              </p>
            </div>

            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="min-h-[44px] px-4 rounded-full dp-glass-control text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
              >
                <ArrowLeft className="w-4 h-4" />
                Back
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleCreateOrderAndLinkedDelivery}
                className="flex-1 min-h-[46px] rounded-full dp-glass-orange-cta text-sm font-bold disabled:opacity-60"
              >
                {busy ? 'Saving Order & Delivery...' : 'Save Order & Choose Delivery Person'}
              </button>
            </div>
          </div>
        )}

        {/* SCREEN 3: ASSIGN DELIVERY (3 CHOICES + CONFIRM SUMMARY) */}
        {step === 3 && activeDelivery && (
          <div className="space-y-4">
            {!confirmingAssign ? (
              <>
                <div className="grid grid-cols-1 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setRelationChoice('owner_self')}
                    className={`p-3.5 rounded-2xl border text-left flex items-start gap-3 transition-colors ${
                      relationChoice === 'owner_self'
                        ? 'border-[#FF6B00] bg-orange-50/70'
                        : 'border-slate-200 bg-white/80 hover:bg-slate-50'
                    }`}
                  >
                    <User className="w-5 h-5 text-[#FF6B00] shrink-0 mt-0.5" />
                    <div>
                      <p className="text-sm font-bold text-[#0A1C3F]">Me</p>
                      <p className="text-xs text-slate-600">
                        Deliver personally. Start right away or reassign later.
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setRelationChoice('internal_member')}
                    className={`p-3.5 rounded-2xl border text-left flex items-start gap-3 transition-colors ${
                      relationChoice === 'internal_member'
                        ? 'border-[#FF6B00] bg-orange-50/70'
                        : 'border-slate-200 bg-white/80 hover:bg-slate-50'
                    }`}
                  >
                    <Users className="w-5 h-5 text-[#0F766E] shrink-0 mt-0.5" />
                    <div>
                      <p className="text-sm font-bold text-[#0A1C3F]">My Rider</p>
                      <p className="text-xs text-slate-600">
                        Select one rider from your business. Requires acceptance before deadline.
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setRelationChoice('external_rider')}
                    className={`p-3.5 rounded-2xl border text-left flex items-start gap-3 transition-colors ${
                      relationChoice === 'external_rider'
                        ? 'border-[#FF6B00] bg-orange-50/70'
                        : 'border-slate-200 bg-white/80 hover:bg-slate-50'
                    }`}
                  >
                    <Truck className="w-5 h-5 text-indigo-600 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-sm font-bold text-[#0A1C3F]">DeliverPin Rider</p>
                      <p className="text-xs text-slate-600">
                        Independent DeliverPin rider. Advance payment to your Till/Paybill is required before dispatch.
                      </p>
                    </div>
                  </button>
                </div>

                {relationChoice === 'internal_member' && (
                  <div className="space-y-2 p-3.5 rounded-2xl border border-slate-200 bg-white/75">
                    <label className="block text-xs font-bold text-[#0A1C3F]">Select team member</label>
                    {eligibleInternalMembers.length === 0 ? (
                      <p className="text-xs text-slate-600">
                        No other active staff or riders found in this business yet. Invite members under Account → Team.
                      </p>
                    ) : (
                      <div className="space-y-1.5 max-h-48 overflow-y-auto">
                        {eligibleInternalMembers.map((m) => (
                          <button
                            key={m.uid}
                            type="button"
                            onClick={() => setSelectedInternalUid(m.uid)}
                            className={`w-full px-3 py-2.5 rounded-xl border text-left text-xs flex items-center justify-between ${
                              selectedInternalUid === m.uid
                                ? 'border-[#FF6B00] bg-orange-50'
                                : 'border-slate-200 bg-white'
                            }`}
                          >
                            <div>
                              <p className="font-bold text-[#0A1C3F]">{m.displayName}</p>
                              <p className="text-slate-500 capitalize">
                                {m.role}
                                {m.operationalArea ? ` · ${m.operationalArea}` : ''}
                              </p>
                            </div>
                            {selectedInternalUid === m.uid && <Check className="w-4 h-4 text-[#FF6B00]" />}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {relationChoice === 'external_rider' && (
                  <div className="space-y-3 p-3.5 rounded-2xl border border-indigo-200/80 bg-indigo-50/40">
                    <div className="flex items-start gap-2 text-xs text-indigo-950">
                      <ShieldCheck className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                      <span>
                        External riders cannot collect business cash or access your products, customers, or financial records. Delivery fees are tracked separately as expenses.
                      </span>
                    </div>
                    {loadingExternal ? (
                      <p className="text-xs text-slate-600">Checking available verified riders...</p>
                    ) : externalRiders.length === 0 ? (
                      <p className="text-xs text-slate-700 bg-white/80 p-3 rounded-xl border border-slate-200">
                        No verified independent riders are currently available. Choose <strong>Me</strong> or <strong>My Rider</strong>.
                      </p>
                    ) : (
                      <>
                        <div className="space-y-1.5 max-h-44 overflow-y-auto">
                          {externalRiders.map((r) => (
                            <button
                              key={r.uid}
                              type="button"
                              onClick={() => {
                                setSelectedExternalUid(r.uid);
                                setExternalFeeInput(String(r.baseDeliveryFeeMinor / 100));
                              }}
                              className={`w-full px-3 py-2.5 rounded-xl border text-left text-xs flex items-center justify-between ${
                                selectedExternalUid === r.uid
                                  ? 'border-indigo-600 bg-indigo-50'
                                  : 'border-slate-200 bg-white'
                              }`}
                            >
                              <div>
                                <p className="font-bold text-[#0A1C3F]">{r.displayName}</p>
                                <p className="text-slate-500 capitalize">
                                  {r.vehicleType} · {r.serviceAreas.join(', ') || 'General area'} · {r.completedDeliveries} deliveries
                                </p>
                              </div>
                              <span className="font-bold text-[#0A1C3F] tabular-nums">
                                {formatMoney(r.baseDeliveryFeeMinor)}
                              </span>
                            </button>
                          ))}
                        </div>
                        {selectedExternalRider && (
                          <div className="text-xs">
                            <label className="block font-semibold text-[#0A1C3F] mb-1">
                              Delivery service fee (KES — recorded separately as Transport expense)
                            </label>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={externalFeeInput}
                              onChange={(e) => setExternalFeeInput(e.target.value)}
                              className="w-full min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-[#0A1C3F]"
                            />
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  disabled={
                    (relationChoice === 'internal_member' && !selectedInternalMember) ||
                    (relationChoice === 'external_rider' && !selectedExternalRider)
                  }
                  onClick={() => setConfirmingAssign(true)}
                  className="w-full min-h-[46px] rounded-full dp-glass-orange-cta text-sm font-bold disabled:opacity-50"
                >
                  Review Assignment Summary
                </button>
              </>
            ) : (
              <div className="space-y-4 p-4 rounded-2xl border border-slate-200 bg-white/85">
                <h4 className="text-sm font-bold text-[#0A1C3F]">Confirm Assignment Summary</h4>
                <dl className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <dt className="text-slate-500">Delivery person</dt>
                    <dd className="font-bold text-[#0A1C3F]">
                      {relationChoice === 'owner_self'
                        ? 'You (Owner)'
                        : relationChoice === 'internal_member'
                          ? selectedInternalMember?.displayName
                          : `${selectedExternalRider?.displayName} (External)`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Customer</dt>
                    <dd className="font-bold text-[#0A1C3F]">{activeDelivery.customerName}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Destination</dt>
                    <dd className="font-semibold text-[#0A1C3F]">
                      {activeDelivery.destinationSnapshot?.neighbourhood ||
                        activeDelivery.destinationSnapshot?.address ||
                        'Address on file'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Payment status</dt>
                    <dd className="font-bold text-[#0A1C3F]">{orderTrust?.displayLabel || 'Unpaid'}</dd>
                  </div>
                  {relationChoice === 'external_rider' && (
                    <div className="col-span-2">
                      <dt className="text-slate-500">Delivery fee (separate expense)</dt>
                      <dd className="font-bold text-[#0A1C3F]">
                        {formatMoney(parseMoneyToMinor(externalFeeInput) || 0)}
                      </dd>
                    </div>
                  )}
                </dl>
                {relationChoice === 'external_rider' && !orderTrust?.advanceFullyVerified && (
                  <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-900">
                    Dispatch will remain locked until advance payment to your M-Pesa Till/Paybill is verified on Step 4.
                  </div>
                )}
                <div className="flex gap-2.5">
                  <button
                    type="button"
                    onClick={() => setConfirmingAssign(false)}
                    className="min-h-[44px] px-4 rounded-full dp-glass-control text-xs font-semibold text-slate-700"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleConfirmAssignment}
                    className="flex-1 min-h-[44px] rounded-full dp-glass-orange-cta text-sm font-bold disabled:opacity-60"
                  >
                    {busy ? 'Saving...' : 'Confirm & Continue to Payment'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* SCREEN 4: PAYMENT CHECK & VERIFICATION GATE */}
        {step === 4 && activeOrder && activeDelivery && orderTrust && (
          <div className="space-y-4">
            <div className="p-4 rounded-2xl border border-slate-200 bg-white/85 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs text-slate-500">Order {activeOrder.orderNumber}</p>
                  <p className="text-lg font-extrabold text-[#0A1C3F] tabular-nums">
                    {formatMoney(orderTrust.totalMinor)}
                  </p>
                </div>
                <span
                  className={`px-2.5 py-1 rounded-lg text-[0.6875rem] font-bold ${
                    orderTrust.advanceFullyVerified
                      ? 'bg-teal-50 text-[#0F766E] border border-teal-300'
                      : orderTrust.verificationStatus === 'awaiting_verification'
                        ? 'bg-amber-50 text-amber-900 border border-amber-300'
                        : 'bg-slate-100 text-slate-700 border border-slate-300'
                  }`}
                >
                  {orderTrust.displayLabel}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs text-slate-600 pt-2 border-t border-slate-100">
                <span>Verified paid: <strong className="text-[#0F766E]">{formatMoney(orderTrust.verifiedPaidMinor)}</strong></span>
                <span>Balance due: <strong className="text-[#0A1C3F]">{formatMoney(orderTrust.balanceDueMinor)}</strong></span>
              </div>
            </div>

            {!externalGate.allowed && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>{externalGate.reason}</span>
              </div>
            )}

            {/* Business M-Pesa Till / Paybill details */}
            <div className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50/90 space-y-1 text-xs">
              <p className="font-bold text-[#0A1C3F] inline-flex items-center gap-1.5">
                <Wallet className="w-3.5 h-3.5 text-[#0F766E]" />
                Direct Business Payment Details
              </p>
              {mpesaInfo.lines.map((line, i) => (
                <p key={i} className="text-slate-700 font-medium">{line}</p>
              ))}
              <p className="text-[0.6875rem] text-slate-500">
                Reference: <strong className="font-mono text-[#0A1C3F]">{mpesaInfo.accountRef}</strong>
              </p>
            </div>

            {/* Submitted payment history with explicit Verify / Reject for authorised users */}
            {(activeOrder.paymentHistory || []).length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-bold text-[#0A1C3F]">Payment Entries</p>
                <div className="divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white/80">
                  {(activeOrder.paymentHistory || []).map((p) => (
                    <div key={p.id} className="p-3 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <p className="font-bold text-[#0A1C3F]">
                          {formatMoney(p.amountMinor)} · {p.method.toUpperCase()}
                          {p.reference ? ` (${p.reference})` : ''}
                        </p>
                        <p className="text-slate-500 capitalize">
                          Status: {(p.verificationStatus || 'awaiting_verification').replace(/_/g, ' ')}
                        </p>
                      </div>
                      {canVerifyPayment && p.verificationStatus === 'awaiting_verification' && (
                        <div className="flex gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleVerifyPayment(p.id, 'verify')}
                            className="px-2.5 py-1.5 rounded-lg bg-[#0F766E] text-white font-bold text-[0.6875rem]"
                          >
                            Verify
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleVerifyPayment(p.id, 'reject')}
                            className="px-2.5 py-1.5 rounded-lg bg-rose-100 text-rose-800 font-bold text-[0.6875rem]"
                          >
                            Reject
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Submit payment reference */}
            {orderTrust.balanceDueMinor > 0 && (
              <div className="p-3.5 rounded-2xl border border-slate-200 bg-white/80 space-y-2.5 text-xs">
                <p className="font-bold text-[#0A1C3F]">Record Payment Reference</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={payAmountInput}
                    onChange={(e) => setPayAmountInput(e.target.value)}
                    placeholder="Amount (KES)"
                    className="min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-[#0A1C3F]"
                  />
                  <GlassSelect
                    value={payMethod}
                    onChange={(val) => setPayMethod(val as PaymentMethod)}
                    ariaLabel="Payment method"
                    size="sm"
                    options={[
                      { value: 'mpesa', label: 'M-Pesa' },
                      { value: 'bank_transfer', label: 'Bank Transfer' },
                      { value: 'cash', label: 'Cash (authorised)' },
                    ]}
                  />
                  <input
                    value={payReference}
                    onChange={(e) => setPayReference(e.target.value.toUpperCase())}
                    placeholder="M-Pesa / Ref code"
                    className="min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-[#0A1C3F] font-mono"
                  />
                </div>
                {payMethod === 'cash' && (
                  <label className="flex items-start gap-2 text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={payConfirmedInHand}
                      onChange={(e) => setPayConfirmedInHand(e.target.checked)}
                      className="mt-0.5 rounded"
                    />
                    <span>I confirm this cash is received by the business.</span>
                  </label>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleSubmitPaymentRef}
                  className="min-h-[40px] px-4 rounded-xl dp-glass-control font-bold text-[#0A1C3F]"
                >
                  Submit Payment Entry
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => setStep(5)}
              className="w-full min-h-[46px] rounded-full dp-glass-orange-cta text-sm font-bold"
            >
              View Delivery Progress
            </button>
          </div>
        )}

        {/* SCREEN 5: DELIVERY PROGRESS */}
        {step === 5 && activeDelivery && (
          <div className="space-y-4">
            <div className="p-4 rounded-2xl border border-slate-200 bg-white/85 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs text-slate-500">
                    {activeDelivery.deliveryNumber}
                    {activeDelivery.orderNumber ? ` · ${activeDelivery.orderNumber}` : ''}
                  </p>
                  <p className="text-base font-extrabold text-[#0A1C3F]">
                    {DELIVERY_STATUS_LABELS[activeDelivery.status]}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600">
                  <UserCheck className="w-4 h-4 text-[#0F766E]" />
                  {activeDelivery.assignedToName || 'Unassigned'}
                </span>
              </div>
            </div>

            <div className="space-y-2 pl-2">
              {WORKFLOW_STEP_ORDER.map((s, idx) => {
                const done = progressIdx > idx;
                const current = progressIdx === idx;
                return (
                  <div key={s.key} className="flex items-center gap-3 text-xs">
                    <span
                      className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 border ${
                        done
                          ? 'bg-[#0F766E] border-[#0F766E] text-white'
                          : current
                            ? 'bg-[#FF6B00] border-[#FF6B00] text-white'
                            : 'bg-white border-slate-300 text-slate-400'
                      }`}
                    >
                      {done ? <Check className="w-3.5 h-3.5" /> : current ? <Clock className="w-3.5 h-3.5" /> : idx + 1}
                    </span>
                    <span className={current ? 'font-bold text-[#0A1C3F]' : done ? 'text-[#0F766E] font-medium' : 'text-slate-500'}>
                      {s.label}
                    </span>
                  </div>
                );
              })}
            </div>

            {activeDelivery.riderRelation === 'external_rider' &&
              (activeDelivery.deliveryFeeMinor || 0) > 0 &&
              !activeDelivery.deliveryFeeExpenseId && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleRecordDeliveryFeeExpense}
                  className="w-full min-h-[42px] rounded-xl dp-glass-control text-xs font-bold text-[#0A1C3F]"
                >
                  Record External Rider Fee ({formatMoney(activeDelivery.deliveryFeeMinor || 0)}) as Business Expense
                </button>
              )}

            <button
              type="button"
              onClick={() => {
                onCompleted?.(activeDelivery);
                onClose();
              }}
              className="w-full min-h-[46px] rounded-full dp-glass-orange-cta text-sm font-bold"
            >
              Done — Go to Deliveries
            </button>
          </div>
        )}
      </div>
    </ModalSheet>
  );
};
