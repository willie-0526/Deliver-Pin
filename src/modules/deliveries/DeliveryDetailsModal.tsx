import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  MapPin,
  PackageCheck,
  ShieldCheck,
  Truck,
  User,
  Wallet,
} from 'lucide-react';
import { ModalSheet } from '../../components/ModalSheet';
import { fetchDeliveryAssignmentHistory } from '../../core/cloudService';
import { DELIVERY_STATUS_LABELS } from '../../core/deliveryWorkflow';
import { localDb } from '../../core/localDb';
import { formatMoney } from '../../core/money';
import type {
  Customer,
  Delivery,
  DeliveryAssignmentHistory,
  DeliveryCollectionRecord,
  Order,
} from '../../core/types';

interface DeliveryDetailsModalProps {
  open: boolean;
  onClose: () => void;
  delivery: Delivery | null;
  order?: Order | null;
  customer?: Customer | null;
  collections?: DeliveryCollectionRecord[];
  isOnline?: boolean;
  onViewCustomerProfile?: (customer: Customer) => void;
}

function formatExactTimestamp(ts?: number | null, fallback = 'Not recorded'): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return fallback;
  return new Date(ts).toLocaleString('en-KE', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatElapsedDuration(ms: number | null, fallback = 'Unavailable'): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return fallback;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

function assignmentModeLabel(mode: Delivery['assignmentMode']): string {
  if (mode === 'owner_self') return 'Me (Owner)';
  if (mode === 'specific_rider') return 'My Rider';
  if (mode === 'auto_broadcast') return 'My Rider (Broadcast)';
  if (mode === 'external_rider') return 'DeliverPin Rider';
  return 'Unassigned';
}

function historyActionLabel(action: DeliveryAssignmentHistory['action']): string {
  const labels: Record<DeliveryAssignmentHistory['action'], string> = {
    assigned: 'Assigned',
    offered: 'Offer sent',
    accepted: 'Accepted',
    declined: 'Declined',
    expired: 'Expired',
    reassigned: 'Reassigned',
    owner_self: 'Owner took delivery',
    started: 'Delivery started',
    arrived: 'Arrival confirmed',
    handover_confirmed: 'Handover confirmed',
    payment_submitted: 'Payment recorded',
    payment_verified: 'Payment verified',
    payment_rejected: 'Payment rejected',
    completed: 'Completed',
    failed: 'Failed',
    cancelled: 'Cancelled',
  };
  return labels[action] || action;
}

export const DeliveryDetailsModal: React.FC<DeliveryDetailsModalProps> = ({
  open,
  onClose,
  delivery,
  order,
  customer,
  collections = [],
  isOnline = true,
  onViewCustomerProfile,
}) => {
  const [history, setHistory] = useState<DeliveryAssignmentHistory[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyNotice, setHistoryNotice] = useState<string | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);

  useEffect(() => {
    if (!open || !delivery) return;
    let active = true;
    setHistoryLoading(true);
    setHistoryNotice(null);
    setShowDiagnostics(false);

    const loadHistory = async () => {
      let localRows: DeliveryAssignmentHistory[] = [];
      try {
        localRows = await localDb.listAssignmentHistoryByDelivery(delivery.id);
      } catch {
        // Ignore IndexedDB read fallback error
      }
      if (active && localRows.length > 0) {
        setHistory([...localRows].sort((a, b) => a.timestamp - b.timestamp));
      }
      if (isOnline && delivery.businessId && delivery.businessId !== 'local') {
        try {
          const remoteRows = await fetchDeliveryAssignmentHistory(delivery.businessId, delivery.id);
          if (!active) return;
          if (remoteRows.length > 0) {
            await localDb.putAssignmentHistoryBatch(remoteRows).catch(() => {});
            const merged = new Map<string, DeliveryAssignmentHistory>();
            for (const row of localRows) merged.set(row.id, row);
            for (const row of remoteRows) merged.set(row.id, row);
            setHistory(Array.from(merged.values()).sort((a, b) => a.timestamp - b.timestamp));
          } else if (localRows.length === 0) {
            setHistory([]);
          }
        } catch {
          if (active && localRows.length === 0) {
            setHistoryNotice('Assignment history is currently unavailable.');
          }
        }
      } else if (active && localRows.length === 0) {
        setHistoryNotice('Offline — only locally cached history is shown.');
      }
      if (active) setHistoryLoading(false);
    };

    void loadHistory();
    return () => {
      active = false;
    };
  }, [open, delivery?.id, delivery?.businessId, isOnline]);

  const linkedCollections = useMemo(() => {
    if (!delivery) return [];
    return collections
      .filter((c) => c.deliveryId === delivery.id)
      .sort((a, b) => a.recordedAt - b.recordedAt);
  }, [collections, delivery]);

  const paymentEvents = useMemo(() => {
    if (!delivery) return [];
    const entries: {
      id: string;
      method: string;
      amountMinor: number;
      reference?: string;
      recordedAt: number;
      verifiedAt?: number | null;
      statusLabel: string;
    }[] = [];

    for (const c of linkedCollections) {
      const statusLabel =
        c.verificationStatus === 'verified'
          ? 'Verified'
          : c.verificationStatus === 'rejected'
            ? 'Rejected'
            : c.verificationStatus === 'awaiting_verification'
              ? 'Awaiting verification'
              : c.method === 'cash'
                ? 'Recorded (Cash)'
                : 'Unverified';
      entries.push({
        id: c.id,
        method: c.method.toUpperCase(),
        amountMinor: c.amountMinor,
        reference: c.reference,
        recordedAt: c.recordedAt,
        verifiedAt: c.reconciledAt ?? null,
        statusLabel,
      });
    }

    if (entries.length === 0 && order?.paymentHistory && order.paymentHistory.length > 0) {
      for (const p of order.paymentHistory) {
        const statusLabel =
          p.verificationStatus === 'verified'
            ? 'Verified'
            : p.verificationStatus === 'rejected'
              ? 'Rejected'
              : p.verificationStatus === 'awaiting_verification'
                ? 'Awaiting verification'
                : p.method === 'cash'
                  ? 'Recorded (Cash)'
                  : 'Unverified';
        entries.push({
          id: p.id,
          method: p.method.toUpperCase(),
          amountMinor: p.amountMinor,
          reference: p.reference,
          recordedAt: p.recordedAt,
          verifiedAt: p.verifiedAt ?? null,
          statusLabel,
        });
      }
    }

    return entries.sort((a, b) => a.recordedAt - b.recordedAt);
  }, [delivery, linkedCollections, order]);

  if (!delivery) return null;

  const isCompleted = delivery.status === 'completed';
  const isFailedOrCancelled = delivery.status === 'failed' || delivery.status === 'cancelled';

  const transitDurationMs =
    typeof delivery.startedAt === 'number' &&
    typeof delivery.gpsArrivalAt === 'number' &&
    delivery.gpsArrivalAt >= delivery.startedAt
      ? delivery.gpsArrivalAt - delivery.startedAt
      : null;

  const originTime =
    typeof order?.createdAt === 'number' && order.createdAt > 0
      ? order.createdAt
      : typeof delivery.createdAt === 'number' && delivery.createdAt > 0
        ? delivery.createdAt
        : null;

  const totalElapsedMs =
    originTime && typeof delivery.completedAt === 'number' && delivery.completedAt >= originTime
      ? delivery.completedAt - originTime
      : null;

  const timelineSteps: {
    key: string;
    label: string;
    value: string;
    done: boolean;
    tone?: 'ok' | 'warn' | 'muted' | 'danger';
  }[] = [
    {
      key: 'order_created',
      label: 'Order Created',
      value: order ? formatExactTimestamp(order.createdAt) : 'Unavailable',
      done: Boolean(order?.createdAt),
      tone: order?.createdAt ? 'ok' : 'muted',
    },
    {
      key: 'delivery_created',
      label: 'Delivery Created',
      value: formatExactTimestamp(delivery.createdAt),
      done: Boolean(delivery.createdAt),
      tone: delivery.createdAt ? 'ok' : 'muted',
    },
    {
      key: 'accepted',
      label: 'Accepted by Rider',
      value: delivery.acceptedAt
        ? formatExactTimestamp(delivery.acceptedAt)
        : delivery.status === 'assigned' || delivery.status === 'pending_acceptance' || delivery.status === 'offered'
          ? 'Pending'
          : 'Not recorded',
      done: Boolean(delivery.acceptedAt),
      tone: delivery.acceptedAt ? 'ok' : 'muted',
    },
    {
      key: 'started',
      label: 'Delivery Started',
      value: delivery.startedAt
        ? formatExactTimestamp(delivery.startedAt)
        : isCompleted || isFailedOrCancelled
          ? 'Not recorded'
          : 'Pending',
      done: Boolean(delivery.startedAt),
      tone: delivery.startedAt ? 'ok' : 'muted',
    },
    {
      key: 'transit',
      label: 'Transit Duration',
      value:
        transitDurationMs !== null
          ? formatElapsedDuration(transitDurationMs)
          : delivery.startedAt && !delivery.gpsArrivalAt && !isFailedOrCancelled
            ? 'Pending'
            : 'Unavailable',
      done: transitDurationMs !== null,
      tone: transitDurationMs !== null ? 'ok' : 'muted',
    },
    {
      key: 'arrived',
      label: 'Arrival Confirmed',
      value: delivery.gpsArrivalAt
        ? formatExactTimestamp(delivery.gpsArrivalAt)
        : isCompleted || isFailedOrCancelled
          ? 'Not recorded'
          : 'Pending',
      done: Boolean(delivery.gpsArrivalAt),
      tone: delivery.gpsArrivalAt ? 'ok' : 'muted',
    },
    {
      key: 'handover',
      label: 'Handover Confirmed',
      value: delivery.handoverConfirmedAt
        ? formatExactTimestamp(delivery.handoverConfirmedAt)
        : isCompleted || isFailedOrCancelled
          ? 'Not recorded'
          : 'Pending',
      done: Boolean(delivery.handoverConfirmedAt),
      tone: delivery.handoverConfirmedAt ? 'ok' : 'muted',
    },
    {
      key: 'payment_recorded',
      label: 'Payment Recording',
      value:
        paymentEvents.length > 0
          ? formatExactTimestamp(paymentEvents[paymentEvents.length - 1].recordedAt)
          : delivery.amountToCollectMinor === 0
            ? 'No balance due'
            : isCompleted
              ? 'Not recorded'
              : 'Pending',
      done: paymentEvents.length > 0,
      tone: paymentEvents.length > 0 ? 'ok' : 'muted',
    },
    {
      key: 'payment_verified',
      label: 'Payment Verification',
      value: (() => {
        const verifiedEntry = paymentEvents.find((e) => e.statusLabel === 'Verified');
        if (verifiedEntry?.verifiedAt) return formatExactTimestamp(verifiedEntry.verifiedAt);
        if (verifiedEntry) return 'Verified (timestamp not recorded)';
        if (delivery.paymentVerificationStatus === 'awaiting_verification') return 'Pending verification';
        if (delivery.paymentVerificationStatus === 'rejected') return 'Rejected';
        if (delivery.amountToCollectMinor === 0) return 'Not required';
        return paymentEvents.length > 0 ? 'Pending' : 'Not recorded';
      })(),
      done:
        delivery.paymentVerificationStatus === 'verified' ||
        paymentEvents.some((e) => e.statusLabel === 'Verified'),
      tone:
        delivery.paymentVerificationStatus === 'rejected'
          ? 'danger'
          : delivery.paymentVerificationStatus === 'awaiting_verification'
            ? 'warn'
            : 'muted',
    },
    {
      key: 'completed',
      label: isFailedOrCancelled ? `Outcome (${DELIVERY_STATUS_LABELS[delivery.status]})` : 'Completed',
      value: delivery.completedAt
        ? formatExactTimestamp(delivery.completedAt)
        : isFailedOrCancelled
          ? formatExactTimestamp(delivery.updatedAt)
          : 'Pending',
      done: Boolean(delivery.completedAt) || isFailedOrCancelled,
      tone: isFailedOrCancelled ? 'danger' : delivery.completedAt ? 'ok' : 'muted',
    },
  ];

  const destinationLabel =
    delivery.destinationSnapshot?.address ||
    delivery.destinationSnapshot?.neighbourhood ||
    delivery.destinationSnapshot?.landmark ||
    'Destination unavailable';

  const latestFailure = delivery.reconciliationError || (isFailedOrCancelled ? delivery.completionNotes : null);

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Delivery Details"
      subtitle={`${delivery.deliveryNumber} · ${delivery.customerName}`}
      size="lg"
    >
      <div className="space-y-4">
        {/* Top Summary Card */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 rounded-[20px] dp-glass-regular">
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-xs text-slate-600">
              <User className="w-3.5 h-3.5" />
              <span>Customer</span>
            </div>
            <p className="text-sm font-bold text-[#0A1C3F]">{delivery.customerName}</p>
            <div className="flex items-start gap-1.5 text-xs text-slate-700">
              <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#FF6B00]" />
              <span className="break-words">{destinationLabel}</span>
            </div>
            {customer && onViewCustomerProfile && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onViewCustomerProfile(customer);
                }}
                className="text-xs font-semibold text-[#FF6B00] hover:underline pt-1"
              >
                Open customer profile
              </button>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-slate-600 flex items-center gap-1.5">
                <Truck className="w-3.5 h-3.5" />
                Status
              </span>
              <span className="font-bold text-[#0A1C3F]">
                {DELIVERY_STATUS_LABELS[delivery.status] || delivery.status}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-slate-600">Assigned Rider</span>
              <span className="font-semibold text-[#0A1C3F] text-right">
                {delivery.assignedToName
                  ? `${delivery.assignedToName} (${assignmentModeLabel(delivery.assignmentMode)})`
                  : assignmentModeLabel(delivery.assignmentMode)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-slate-600 flex items-center gap-1.5">
                <Wallet className="w-3.5 h-3.5" />
                Amount Due
              </span>
              <span className="font-bold tabular-nums text-[#0A1C3F]">
                {formatMoney(delivery.amountToCollectMinor)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-slate-600 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" />
                Total Elapsed Time
              </span>
              <span className="font-semibold tabular-nums text-[#0A1C3F]">
                {totalElapsedMs !== null ? formatElapsedDuration(totalElapsedMs) : isCompleted ? 'Unavailable' : 'Pending'}
              </span>
            </div>
          </div>
        </div>

        {/* Missing Order / Failure Alert */}
        {delivery.orderId && !order && (
          <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
            <span>
              The linked order record is not currently available on this device. No replacement order has been created.
            </span>
          </div>
        )}

        {latestFailure && (
          <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
            <span>{latestFailure}</span>
          </div>
        )}

        {/* Chronological Timeline */}
        <div className="p-4 rounded-[20px] dp-glass-regular space-y-3">
          <div className="flex items-center gap-2">
            <PackageCheck className="w-4 h-4 text-[#0A1C3F]" />
            <h3 className="text-sm font-bold text-[#0A1C3F]">Lifecycle Timeline</h3>
          </div>
          <ol className="space-y-2.5">
            {timelineSteps.map((step) => (
              <li key={step.key} className="flex items-start justify-between gap-3 text-xs border-b border-slate-200/60 pb-2 last:border-b-0 last:pb-0">
                <div className="flex items-center gap-2 min-w-0">
                  {step.done && step.tone !== 'danger' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  ) : step.tone === 'danger' ? (
                    <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                  ) : step.tone === 'warn' ? (
                    <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  ) : (
                    <span className="w-3.5 h-3.5 rounded-full border border-slate-300 shrink-0" />
                  )}
                  <span className="font-semibold text-[#0A1C3F]">{step.label}</span>
                </div>
                <span
                  className={`text-right tabular-nums shrink-0 ${
                    step.tone === 'danger'
                      ? 'text-red-700 font-semibold'
                      : step.tone === 'warn'
                        ? 'text-amber-700 font-semibold'
                        : step.done
                          ? 'text-slate-700'
                          : 'text-slate-500'
                  }`}
                >
                  {step.value}
                </span>
              </li>
            ))}
          </ol>
        </div>

        {/* Payments Summary */}
        {paymentEvents.length > 0 && (
          <div className="p-4 rounded-[20px] dp-glass-regular space-y-2.5">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#0A1C3F]" />
              <h3 className="text-sm font-bold text-[#0A1C3F]">Recorded Payments</h3>
            </div>
            <div className="space-y-2">
              {paymentEvents.map((p) => (
                <div
                  key={p.id}
                  className="flex flex-wrap items-center justify-between gap-2 text-xs p-2.5 rounded-xl bg-white/70 border border-slate-200/70"
                >
                  <div>
                    <p className="font-semibold text-[#0A1C3F]">
                      {p.method} · {formatMoney(p.amountMinor)}
                    </p>
                    <p className="text-[0.6875rem] text-slate-600">
                      {formatExactTimestamp(p.recordedAt)}
                      {p.reference ? ` · Ref: ${p.reference}` : ''}
                    </p>
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full text-[0.6875rem] font-semibold bg-slate-100 text-[#0A1C3F]">
                    {p.statusLabel}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Assignment History */}
        <div className="p-4 rounded-[20px] dp-glass-regular space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#0A1C3F]">Assignment History</h3>
            <span className="text-[0.6875rem] text-slate-500">{history.length} event(s)</span>
          </div>
          {historyLoading ? (
            <p className="text-xs text-slate-500">Loading assignment history...</p>
          ) : history.length === 0 ? (
            <p className="text-xs text-slate-500">{historyNotice || 'No assignment events recorded.'}</p>
          ) : (
            <div className="space-y-2">
              {history.map((item, idx) => (
                <div
                  key={item.id}
                  className="p-2.5 rounded-xl bg-white/70 border border-slate-200/70 text-xs space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-[#0A1C3F]">
                      {idx + 1}. {historyActionLabel(item.action)}
                      {item.assigneeName ? ` — ${item.assigneeName}` : ''}
                    </span>
                    <span className="text-[0.6875rem] text-slate-500 tabular-nums shrink-0">
                      {formatExactTimestamp(item.timestamp)}
                    </span>
                  </div>
                  <p className="text-[0.6875rem] text-slate-600">{item.reason}</p>
                  {item.deadlineAt ? (
                    <p className="text-[0.6875rem] text-slate-500">
                      Deadline: {formatExactTimestamp(item.deadlineAt)}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Collapsible Audit / Diagnostics */}
        <div className="rounded-[18px] border border-slate-200/80 bg-white/60 overflow-hidden">
          <button
            type="button"
            onClick={() => setShowDiagnostics((v) => !v)}
            className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-semibold text-slate-700 hover:bg-white/80"
          >
            <span>Audit / Diagnostics</span>
            {showDiagnostics ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
          {showDiagnostics && (
            <div className="px-4 pb-3 pt-1 text-[0.6875rem] font-mono text-slate-600 space-y-1 border-t border-slate-200/60 break-all">
              <p>Delivery ID: {delivery.id}</p>
              <p>Order ID: {delivery.orderId || 'None'}</p>
              <p>Sale ID: {delivery.reconciledSaleId || 'None'}</p>
              <p>Active Dispatch ID: {delivery.activeDispatchId || 'None'}</p>
              <p>External Offer ID: {delivery.externalOfferId || 'None'}</p>
              <p>Schema Version: {delivery.version}</p>
              <p>
                Acceptance Deadline:{' '}
                {delivery.acceptanceDeadlineAt ? formatExactTimestamp(delivery.acceptanceDeadlineAt) : 'Not recorded'}
              </p>
            </div>
          )}
        </div>
      </div>
    </ModalSheet>
  );
};
