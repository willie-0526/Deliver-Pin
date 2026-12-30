import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Navigation,
  Radio,
  RotateCcw,
  UserCheck,
  Users,
} from 'lucide-react';
import { ModalSheet } from '../../components/ModalSheet';
import {
  assignDeliveryOwnerSelf,
  assignDeliverySpecificRider,
  broadcastAutomaticDispatch,
  isRiderEligible,
} from '../../core/cloudService';
import type {
  BusinessMembership,
  Delivery,
  Order,
  RiderAvailability,
} from '../../core/types';
import { LIMITS } from '../../core/validation';

interface WhosDeliveringModalProps {
  open: boolean;
  delivery: Delivery | null;
  order?: Order | null;
  businessExpirySeconds: number;
  owner: { uid: string; name: string };
  riders: BusinessMembership[];
  riderAvailabilities: RiderAvailability[];
  isOnline: boolean;
  workspaceId: string;
  onClose: () => void;
  onAssigned: (message: string, updatedDelivery?: Delivery) => void;
  onStartDelivery?: (delivery: Delivery) => void;
  onPersistOffline?: (delivery: Delivery) => Promise<void>;
}

export const WhosDeliveringModal: React.FC<WhosDeliveringModalProps> = ({
  open,
  delivery,
  order = null,
  businessExpirySeconds,
  owner,
  riders,
  riderAvailabilities,
  isOnline,
  workspaceId,
  onClose,
  onAssigned,
  onStartDelivery,
  onPersistOffline,
}) => {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [mode, setMode] = useState<'choices' | 'my_rider' | 'me_ready'>('choices');
  const [selectedRiderUid, setSelectedRiderUid] = useState('');
  const [meDelivery, setMeDelivery] = useState<Delivery | null>(null);
  const [deadlineSeconds, setDeadlineSeconds] = useState<number>(() =>
    Math.max(LIMITS.DISPATCH_EXPIRY_MIN, Math.min(LIMITS.DISPATCH_EXPIRY_MAX, businessExpirySeconds || 60))
  );

  useEffect(() => {
    if (!open) return;
    setBusy(false);
    setErr(null);
    setMode('choices');
    setSelectedRiderUid('');
    setMeDelivery(null);
    setDeadlineSeconds(
      Math.max(LIMITS.DISPATCH_EXPIRY_MIN, Math.min(LIMITS.DISPATCH_EXPIRY_MAX, businessExpirySeconds || 60))
    );
  }, [open, delivery?.id, businessExpirySeconds]);

  if (!open || !delivery) return null;

  const isReassign = ['assigned', 'pending_acceptance', 'accepted', 'reassigned', 'expired'].includes(
    delivery.status
  );

  const evaluatedRiders = riders.map((r) => {
    const avail = riderAvailabilities.find((a) => a.uid === r.uid);
    const check = isRiderEligible(r, avail);
    return { rider: r, avail, ...check };
  });

  const eligible = evaluatedRiders.filter((e) => e.eligible).map((e) => e.rider);

  const handleChooseMe = async () => {
    setBusy(true);
    setErr(null);
    try {
      const updated =
        workspaceId !== 'local' && isOnline
          ? await assignDeliveryOwnerSelf(delivery, owner, order)
          : {
              ...delivery,
              status: 'accepted' as const,
              assignmentMode: 'owner_self' as const,
              riderRelation: 'owner_self' as const,
              assignedToUid: owner.uid,
              assignedToName: owner.name,
              assignedToRole: 'owner' as const,
              acceptanceDeadlineAt: null,
              acceptanceDeadlineSeconds: null,
              acceptedAt: Date.now(),
              updatedAt: Date.now(),
              version: (delivery.version || 1) + 1,
            };
      if (!(workspaceId !== 'local' && isOnline) && onPersistOffline) {
        await onPersistOffline(updated);
      }
      setMeDelivery(updated);
      setMode('me_ready');
      onAssigned(`${delivery.deliveryNumber} assigned to you.`, updated);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to assign delivery to you.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmMyRider = async () => {
    const target = riders.find((r) => r.uid === selectedRiderUid);
    if (!target) {
      setErr('Select one rider from your business.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const clampedDeadline = Math.max(
        LIMITS.DISPATCH_EXPIRY_MIN,
        Math.min(LIMITS.DISPATCH_EXPIRY_MAX, Math.round(deadlineSeconds))
      );
      const updated =
        workspaceId !== 'local' && isOnline
          ? await assignDeliverySpecificRider(
              delivery,
              { uid: target.uid, name: target.displayName },
              owner,
              isReassign,
              { expirySeconds: clampedDeadline, localOrderCandidate: order }
            )
          : {
              ...delivery,
              status: 'assigned' as const,
              assignmentMode: 'specific_rider' as const,
              riderRelation: 'internal_member' as const,
              assignedToUid: target.uid,
              assignedToName: target.displayName,
              assignedToRole: target.role,
              acceptanceDeadlineSeconds: clampedDeadline,
              acceptanceDeadlineAt: Date.now() + clampedDeadline * 1000,
              acceptedAt: null,
              startedAt: null,
              updatedAt: Date.now(),
              version: (delivery.version || 1) + 1,
            };
      if (!(workspaceId !== 'local' && isOnline) && onPersistOffline) {
        await onPersistOffline(updated);
      }
      onAssigned(
        `${delivery.deliveryNumber} ${isReassign ? 'reassigned' : 'assigned'} to ${target.displayName} (${clampedDeadline}s acceptance window).`,
        updated
      );
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to assign selected rider.');
    } finally {
      setBusy(false);
    }
  };

  const handleBroadcastDeliverPinRiders = async () => {
    setBusy(true);
    setErr(null);
    try {
      if (workspaceId === 'local' || !isOnline) {
        throw new Error('Broadcasting to DeliverPin Riders requires an active internet connection.');
      }
      const clampedDeadline = Math.max(
        LIMITS.DISPATCH_EXPIRY_MIN,
        Math.min(LIMITS.DISPATCH_EXPIRY_MAX, Math.round(deadlineSeconds))
      );
      const { delivery: updated } = await broadcastAutomaticDispatch(
        delivery,
        eligible,
        clampedDeadline,
        owner,
        order
      );
      onAssigned(
        `Offer broadcast to ${eligible.length} eligible rider(s). Expires in ${clampedDeadline}s.`,
        updated
      );
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Unable to broadcast to DeliverPin Riders.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Who's delivering?"
      subtitle={`${delivery.deliveryNumber} · ${delivery.customerName}`}
      size="md"
    >
      <div className="space-y-4">
        {err && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{err}</span>
          </div>
        )}

        {mode === 'me_ready' && meDelivery ? (
          <div className="space-y-4 p-4 rounded-[20px] dp-glass-verified">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-bold text-[#0A1C3F]">Assigned to Me</p>
                <p className="text-xs text-slate-700 mt-0.5">
                  {meDelivery.deliveryNumber} is ready. Start delivery to open navigation, or reassign it to a rider.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={() => {
                  const target = meDelivery;
                  onClose();
                  onStartDelivery?.(target);
                }}
                className="flex-1 min-h-[44px] px-4 rounded-full dp-glass-orange-cta text-xs font-bold inline-flex items-center justify-center gap-1.5"
              >
                <Navigation className="w-4 h-4" />
                Start Delivery
              </button>
              <button
                type="button"
                onClick={() => setMode('choices')}
                className="min-h-[44px] px-4 rounded-full dp-glass-control text-xs font-bold text-[#0A1C3F] inline-flex items-center justify-center gap-1.5"
              >
                <RotateCcw className="w-4 h-4" />
                Reassign
              </button>
            </div>
          </div>
        ) : mode === 'my_rider' ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold text-[#0A1C3F]">Select one business rider</p>
              <button
                type="button"
                onClick={() => setMode('choices')}
                className="text-xs font-semibold text-slate-600 hover:text-[#0A1C3F]"
              >
                Back
              </button>
            </div>

            {riders.length === 0 ? (
              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                No business riders added yet. Invite riders under Account → Team and Business first.
              </div>
            ) : (
              <div className="space-y-2 max-h-56 overflow-y-auto">
                {evaluatedRiders.map(({ rider, eligible: ok, reason }) => {
                  const selected = selectedRiderUid === rider.uid;
                  return (
                    <button
                      key={rider.uid}
                      type="button"
                      onClick={() => setSelectedRiderUid(rider.uid)}
                      className={`w-full p-3 rounded-2xl border text-left flex items-center justify-between gap-2 transition-colors ${
                        selected
                          ? 'border-[#FF6B00] bg-orange-50/80'
                          : 'border-slate-200 bg-white/80 hover:bg-white'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#0A1C3F] truncate">{rider.displayName}</p>
                        <p className="text-[0.6875rem] text-slate-600">
                          {ok ? 'Available now' : reason || 'Unavailable'}
                        </p>
                      </div>
                      {selected && <CheckCircle2 className="w-4 h-4 text-[#FF6B00] shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-white/75 border border-slate-200">
              <span className="text-xs font-semibold text-[#0A1C3F] flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-slate-600" />
                Acceptance deadline
              </span>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min={LIMITS.DISPATCH_EXPIRY_MIN}
                  max={LIMITS.DISPATCH_EXPIRY_MAX}
                  value={deadlineSeconds}
                  onChange={(e) => setDeadlineSeconds(Number(e.target.value) || 60)}
                  className="w-16 h-8 px-2 rounded-lg border border-slate-300 bg-white text-xs text-right tabular-nums"
                />
                <span className="text-xs text-slate-600">sec</span>
              </div>
            </div>

            <button
              type="button"
              disabled={busy || !selectedRiderUid}
              onClick={() => void handleConfirmMyRider()}
              className="w-full min-h-[44px] rounded-full dp-glass-navy-cta text-xs font-bold disabled:opacity-50"
            >
              {busy ? 'Assigning...' : 'Send to Selected Rider'}
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {/* Shared acceptance deadline setting */}
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl bg-white/70 border border-slate-200/80">
              <span className="text-xs font-semibold text-[#0A1C3F] flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-slate-600" />
                Acceptance deadline
              </span>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min={LIMITS.DISPATCH_EXPIRY_MIN}
                  max={LIMITS.DISPATCH_EXPIRY_MAX}
                  value={deadlineSeconds}
                  onChange={(e) => setDeadlineSeconds(Number(e.target.value) || 60)}
                  aria-label="Acceptance deadline seconds"
                  className="w-16 h-8 px-2 rounded-lg border border-slate-300 bg-white text-xs text-right tabular-nums"
                />
                <span className="text-xs text-slate-600">sec</span>
              </div>
            </div>

            {/* Option 1: Me */}
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleChooseMe()}
              className="w-full p-4 rounded-[20px] dp-glass-regular hover:bg-white/90 text-left flex items-start gap-3 transition-all disabled:opacity-50"
            >
              <UserCheck className="w-5 h-5 text-[#0A1C3F] shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-bold text-[#0A1C3F]">Me</p>
                <p className="text-xs text-slate-600 mt-0.5">
                  Deliver this order personally. You can start right away or reassign later.
                </p>
              </div>
            </button>

            {/* Option 2: My Rider */}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setErr(null);
                setMode('my_rider');
              }}
              className="w-full p-4 rounded-[20px] dp-glass-regular hover:bg-white/90 text-left flex items-start gap-3 transition-all disabled:opacity-50"
            >
              <Users className="w-5 h-5 text-[#0F766E] shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-bold text-[#0A1C3F]">My Rider</p>
                <p className="text-xs text-slate-600 mt-0.5">
                  Choose one rider from your business ({riders.length} listed). Sent only to that rider.
                </p>
              </div>
            </button>

            {/* Option 3: DeliverPin Rider */}
            <button
              type="button"
              disabled={busy || eligible.length === 0 || !isOnline || workspaceId === 'local'}
              onClick={() => void handleBroadcastDeliverPinRiders()}
              className="w-full p-4 rounded-[20px] dp-glass-amber text-left flex items-start gap-3 transition-all disabled:opacity-50"
            >
              <Radio className="w-5 h-5 text-[#FF6B00] shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-bold text-[#0A1C3F]">
                  DeliverPin Rider ({eligible.length} available)
                </p>
                <p className="text-xs text-slate-600 mt-0.5">
                  Broadcast this delivery to eligible available riders. First to accept wins atomically. Expires in {deadlineSeconds}s.
                </p>
              </div>
            </button>
          </div>
        )}
      </div>
    </ModalSheet>
  );
};
