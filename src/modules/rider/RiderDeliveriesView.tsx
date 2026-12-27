import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  MessageCircle,
  Navigation,
  Phone,
  Radio,
  Truck,
} from 'lucide-react';
import { ModalSheet } from '../../components/ModalSheet';
import { useApp } from '../../core/AppContext';
import {
  acceptDispatchAtomic,
  declineDispatchAtomic,
  updateRiderDeliveryProgress,
} from '../../core/cloudService';
import { formatMoney } from '../../core/money';
import { buildNavigationHref, buildTelHref, buildWhatsAppHref } from '../../core/phone';
import type { Delivery, DeliveryDispatch, RiderAvailabilityState } from '../../core/types';

/**
 * Extracted Rider workspace module.
 * Riders only see availability, pending broadcast requests, assigned deliveries,
 * and completion tools — zero sales, pricing, or business admin controls.
 */
export const RiderDeliveriesView: React.FC = () => {
  const {
    user,
    activeBusiness,
    deliveries,
    openDispatches,
    riderAvailabilities,
    settings,
    isOnline,
    setMyRiderAvailability,
  } = useApp();

  const [tick, setTick] = useState(Date.now());
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);
  const [completingDelivery, setCompletingDelivery] = useState<Delivery | null>(null);
  const [recipientName, setRecipientName] = useState('');
  const [completionNotes, setCompletionNotes] = useState('');

  useEffect(() => {
    const id = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const myAvailability = riderAvailabilities.find((a) => a.uid === user?.uid);
  const currentState: RiderAvailabilityState = myAvailability?.state || 'unavailable';

  const pendingForMe = openDispatches.filter(
    (d) =>
      user &&
      d.status === 'open' &&
      d.expiresAt > tick &&
      d.recipientUids.includes(user.uid) &&
      !d.declinedUids.includes(user.uid)
  );

  const handleAccept = async (dsp: DeliveryDispatch) => {
    if (!user || !activeBusiness) return;
    setActingId(dsp.id);
    setFeedback(null);
    try {
      const res = await acceptDispatchAtomic(activeBusiness.id, dsp.id, {
        uid: user.uid,
        name: user.displayName || user.email || 'Rider',
      });
      if (res.outcome === 'won') {
        setFeedback(`Accepted ${res.deliveryNumber}. Your status is now Busy.`);
      } else if (res.outcome === 'already_won') {
        setFeedback(`You already accepted ${res.deliveryNumber}.`);
      } else if (res.outcome === 'already_assigned') {
        setFeedback(`Already assigned to ${res.winnerName}.`);
      } else if (res.outcome === 'expired') {
        setFeedback('This delivery request expired.');
      } else {
        setFeedback(res.reason);
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to accept request.');
    } finally {
      setActingId(null);
    }
  };

  const handleDecline = async (dsp: DeliveryDispatch) => {
    if (!user || !activeBusiness) return;
    setActingId(dsp.id);
    try {
      await declineDispatchAtomic(activeBusiness.id, dsp.id, {
        uid: user.uid,
        name: user.displayName || user.email || 'Rider',
      });
      setFeedback(`Declined ${dsp.deliveryNumber}. Your availability stays unchanged.`);
    } finally {
      setActingId(null);
    }
  };

  const handleStart = async (d: Delivery) => {
    if (!user || !isOnline || actingId) return;
    setActingId(d.id);
    setFeedback(null);
    try {
      await updateRiderDeliveryProgress(d, 'in_progress', {
        uid: user.uid,
        name: user.displayName || user.email || 'Rider',
      });
      setFeedback(`${d.deliveryNumber} marked in progress.`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to start delivery.');
    } finally {
      setActingId(null);
    }
  };

  const handleCompleteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!completingDelivery || !user || !isOnline || actingId) return;
    setActingId(completingDelivery.id);
    setFeedback(null);
    try {
      await updateRiderDeliveryProgress(
        completingDelivery,
        'completed',
        { uid: user.uid, name: user.displayName || user.email || 'Rider' },
        completionNotes,
        recipientName
      );
      setFeedback(`${completingDelivery.deliveryNumber} marked completed.`);
      setCompletingDelivery(null);
      setRecipientName('');
      setCompletionNotes('');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to complete delivery.');
    } finally {
      setActingId(null);
    }
  };

  return (
    <div className="flex flex-col min-h-full dp-atmosphere">
      <div className="px-4 pt-4 sm:px-8 max-w-4xl w-full mx-auto">
        <div className="relative rounded-[28px] dp-glass-navy text-white p-5 sm:p-6 space-y-4 overflow-hidden">
          <div className="dp-refract-layer-soft" aria-hidden="true" />
          <div className="relative z-10 space-y-4">
            <div>
              <p className="text-[0.6875rem] font-semibold uppercase tracking-widest text-[#FF8A33]">
                {activeBusiness?.name || 'DeliverPin Rider'}
              </p>
              <h1 className="text-2xl font-bold mt-0.5 tracking-tight">Rider Workspace</h1>
            </div>

            {/* Manual Availability Control (reconnecting never auto-sets Available) */}
            <div className="space-y-2">
              <p className="text-xs text-slate-200/90">
                Current availability:{' '}
                <span className="font-bold text-white capitalize">{currentState}</span>
              </p>
              <div className="grid grid-cols-3 gap-2 max-w-md">
                {(['available', 'busy', 'unavailable'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    disabled={!isOnline || (Boolean(myAvailability?.activeDeliveryId) && st === 'available')}
                    onClick={() => void setMyRiderAvailability(st)}
                    className={`min-h-[42px] px-3 rounded-full text-xs font-bold capitalize transition-all disabled:opacity-40 ${
                      currentState === st
                        ? 'dp-glass-orange-cta text-[#0A1C3F]'
                        : 'bg-white/12 text-white border border-white/25 hover:bg-white/20 backdrop-blur-md'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="flex-1 px-4 py-5 sm:px-8 max-w-4xl w-full mx-auto space-y-6">
        {!isOnline && (
          <div className="p-3.5 rounded-[20px] dp-glass-amber text-xs font-medium text-amber-900">
            You are offline. Accepting broadcasts, starting, and completing deliveries require an internet connection for server confirmation.
          </div>
        )}
        {feedback && (
          <div className="p-3.5 rounded-[20px] dp-glass-verified text-xs font-medium text-[#0F766E] flex items-center justify-between gap-2">
            <span>{feedback}</span>
            <button type="button" onClick={() => setFeedback(null)} className="font-semibold underline shrink-0">
              Dismiss
            </button>
          </div>
        )}

        {/* Pending Simultaneous Broadcast Requests */}
        {pendingForMe.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-sm font-bold text-[#0A1C3F] flex items-center gap-2 px-1">
              <Radio className="w-4 h-4 text-[#FF6B00]" />
              Pending Delivery Requests ({pendingForMe.length})
            </h2>
            {pendingForMe.map((dsp) => {
              const remainingSec = Math.max(0, Math.ceil((dsp.expiresAt - tick) / 1000));
              return (
                <div
                  key={dsp.id}
                  className="rounded-[24px] dp-glass-prominent border border-[#FF6B00]/50 p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-bold text-[#0A1C3F]">{dsp.customerName}</p>
                      <p className="text-xs text-slate-600 mt-0.5">
                        {dsp.deliveryNumber} · {dsp.destinationLabel}
                      </p>
                      {dsp.instructions && (
                        <p className="text-xs text-slate-700 mt-1">{dsp.instructions}</p>
                      )}
                    </div>
                    <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-orange-50/90 border border-orange-200/80 text-xs font-mono font-bold text-[#0A1C3F] tabular-nums shrink-0">
                      <Clock className="w-3.5 h-3.5 text-[#FF6B00]" />
                      {remainingSec}s
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={actingId === dsp.id || !isOnline}
                      onClick={() => void handleAccept(dsp)}
                      className="min-h-[44px] rounded-full dp-glass-orange-cta text-sm font-bold disabled:opacity-50"
                    >
                      {actingId === dsp.id ? 'Confirming...' : 'Accept'}
                    </button>
                    <button
                      type="button"
                      disabled={actingId === dsp.id}
                      onClick={() => void handleDecline(dsp)}
                      className="min-h-[44px] rounded-full dp-glass-control text-slate-700 text-sm font-semibold"
                    >
                      Decline
                    </button>
                  </div>
                </div>
              );
            })}
          </section>
        )}

        {/* Assigned Deliveries */}
        <section className="space-y-3">
          <h2 className="text-sm font-bold text-[#0A1C3F] flex items-center gap-2 px-1">
            <Truck className="w-4 h-4 text-[#0A1C3F]" />
            My Deliveries ({deliveries.length})
          </h2>

          {deliveries.length === 0 ? (
            <div className="rounded-[24px] dp-glass-prominent p-8 text-center">
              <p className="text-sm font-bold text-[#0A1C3F]">No deliveries assigned</p>
              <p className="text-xs text-slate-600 mt-1">
                Set your availability to Available to receive delivery dispatch requests.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {deliveries.map((d) => (
                <div key={d.id} className="rounded-[24px] dp-glass-prominent p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-bold text-[#0A1C3F]">{d.customerName}</p>
                      <p className="text-xs text-slate-600 mt-0.5">
                        {d.deliveryNumber} ·{' '}
                        <span className="capitalize font-semibold text-[#0A1C3F]">
                          {d.status.replace('_', ' ')}
                        </span>
                      </p>
                      {d.destinationSnapshot && (
                        <p className="text-xs text-slate-600 mt-1">
                          {d.destinationSnapshot.address || d.destinationSnapshot.neighbourhood}
                          {d.destinationSnapshot.landmark ? ` · ${d.destinationSnapshot.landmark}` : ''}
                        </p>
                      )}
                      {d.instructions && (
                        <p className="text-xs text-slate-700 mt-1">Instructions: {d.instructions}</p>
                      )}
                    </div>
                    {d.amountToCollectMinor > 0 && (
                      <p className="text-sm font-bold text-[#0A1C3F] tabular-nums shrink-0">
                        {formatMoney(d.amountToCollectMinor)}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200/60">
                    {d.destinationSnapshot && (
                      <a
                        href={buildNavigationHref(
                          d.destinationSnapshot.latitude,
                          d.destinationSnapshot.longitude,
                          settings?.navigationApp || 'google_maps'
                        )}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full dp-glass-navy-cta text-xs font-semibold"
                      >
                        <Navigation className="w-3.5 h-3.5" />
                        Navigate
                      </a>
                    )}
                    {d.customerPhone && (
                      <>
                        <a
                          href={buildTelHref(d.customerPhone)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F]"
                        >
                          <Phone className="w-3.5 h-3.5" />
                          Call
                        </a>
                        <a
                          href={buildWhatsAppHref(d.customerPhone)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F]"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          WhatsApp
                        </a>
                      </>
                    )}
                    {['assigned', 'accepted'].includes(d.status) && user && (
                      <button
                        type="button"
                        disabled={!isOnline || actingId === d.id}
                        onClick={() => void handleStart(d)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full dp-glass-orange-cta text-xs font-bold disabled:opacity-50"
                      >
                        {actingId === d.id ? 'Starting...' : 'Start Delivery'}
                      </button>
                    )}
                    {d.status === 'in_progress' && (
                      <button
                        type="button"
                        disabled={!isOnline || actingId === d.id}
                        onClick={() => setCompletingDelivery(d)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-gradient-to-b from-[#14B8A6] to-[#0D9488] text-white text-xs font-bold shadow-[0_6px_16px_rgba(13,148,136,0.28)] border border-white/25 disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Complete
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <ModalSheet
        open={Boolean(completingDelivery)}
        onClose={() => setCompletingDelivery(null)}
        title="Confirm Delivery Completion"
        subtitle={completingDelivery?.deliveryNumber}
        footer={
          <button
            type="submit"
            form="complete-delivery-form"
            disabled={!isOnline || Boolean(actingId)}
            className="w-full min-h-[46px] rounded-full bg-gradient-to-b from-[#14B8A6] to-[#0D9488] text-white text-sm font-bold shadow-[0_6px_18px_rgba(13,148,136,0.3)] border border-white/25 disabled:opacity-50"
          >
            {actingId ? 'Confirming...' : 'Mark Delivered'}
          </button>
        }
      >
        <form id="complete-delivery-form" onSubmit={handleCompleteSubmit} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Received by (name)</label>
            <input
              type="text"
              value={recipientName}
              onChange={(e) => setRecipientName(e.target.value)}
              placeholder="Recipient name"
              className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Delivery / proof notes</label>
            <textarea
              rows={2}
              value={completionNotes}
              onChange={(e) => setCompletionNotes(e.target.value)}
              placeholder="e.g. Handed over at main gate, cash collected"
              className="w-full p-3.5 rounded-2xl dp-glass-input text-sm"
            />
          </div>
        </form>
      </ModalSheet>
    </div>
  );
};
