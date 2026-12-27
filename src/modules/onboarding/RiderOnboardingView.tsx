import React, { useState } from 'react';
import { Bell, CheckCircle2, MapPin, Shield, Truck } from 'lucide-react';
import { DeliverPinIcon, DeliverPinWordmark } from '../../components/BrandMark';
import { useApp } from '../../core/AppContext';
import type { RiderAvailabilityState } from '../../core/types';

export const RiderOnboardingView: React.FC = () => {
  const { activeBusiness, activeMembership, finishRiderOnboarding } = useApp();
  const [phone, setPhone] = useState(activeMembership?.phone || '');
  const [initialState, setInitialState] = useState<RiderAvailabilityState>('available');
  const [saving, setSaving] = useState(false);

  const handleComplete = async () => {
    setSaving(true);
    try {
      await finishRiderOnboarding(initialState, phone.trim());
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="h-[100dvh] overflow-y-auto overscroll-contain dp-atmosphere flex flex-col">
      <header className="mx-3 mt-3 px-4 py-3 rounded-[22px] dp-glass-navy text-white flex items-center gap-2.5">
        <DeliverPinIcon size={32} elevated />
        <DeliverPinWordmark onDark size="md" />
      </header>

      <main className="flex-1 max-w-xl w-full mx-auto p-4 sm:p-8 flex flex-col justify-center space-y-5">
        <div className="rounded-[28px] dp-glass-prominent p-6 space-y-5">
          <div>
            <p className="text-[0.6875rem] font-bold text-[#FF6B00] uppercase tracking-wider">Rider Onboarding</p>
            <h1 className="text-2xl font-bold text-[#0A1C3F] mt-1 tracking-tight">
              Welcome to {activeBusiness?.name || activeMembership?.businessName}
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              You have an active Rider membership. Review how delivery requests and permissions work before starting.
            </p>
          </div>

          <div className="space-y-2.5 text-xs text-slate-700">
            <div className="flex items-start gap-3 p-3.5 rounded-[20px] dp-glass-regular">
              <div className="w-8 h-8 rounded-full bg-white/80 border border-white/90 flex items-center justify-center shrink-0">
                <Truck className="w-4 h-4 text-[#0A1C3F]" />
              </div>
              <div>
                <p className="font-semibold text-[#0A1C3F]">Simultaneous delivery requests</p>
                <p className="text-slate-600 mt-0.5">
                  When the owner dispatches automatically, all Available riders receive the request at once. The first rider confirmed by the server wins the job.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3 p-3.5 rounded-[20px] dp-glass-regular">
              <div className="w-8 h-8 rounded-full bg-white/80 border border-white/90 flex items-center justify-center shrink-0">
                <MapPin className="w-4 h-4 text-[#0A1C3F]" />
              </div>
              <div>
                <p className="font-semibold text-[#0A1C3F]">Location &amp; navigation</p>
                <p className="text-slate-600 mt-0.5">
                  You can view delivery destinations and open turn-by-turn navigation. Permanent customer pins cannot be overwritten by riders.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3 p-3.5 rounded-[20px] dp-glass-regular">
              <div className="w-8 h-8 rounded-full bg-white/80 border border-white/90 flex items-center justify-center shrink-0">
                <Bell className="w-4 h-4 text-[#0A1C3F]" />
              </div>
              <div>
                <p className="font-semibold text-[#0A1C3F]">Live availability &amp; updates</p>
                <p className="text-slate-600 mt-0.5">
                  Your status changes to Busy automatically when you accept a delivery. Reconnecting after being offline does not automatically mark you Available.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3 p-3.5 rounded-[20px] dp-glass-regular">
              <div className="w-8 h-8 rounded-full bg-white/80 border border-white/90 flex items-center justify-center shrink-0">
                <Shield className="w-4 h-4 text-[#0A1C3F]" />
              </div>
              <div>
                <p className="font-semibold text-[#0A1C3F]">Focused rider workspace</p>
                <p className="text-slate-600 mt-0.5">
                  Business sales, pricing, and staff administration are restricted to authorized managers.
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-3 pt-1">
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Rider phone number</label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="07XX XXX XXX"
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-2">Choose your starting availability</label>
              <div className="grid grid-cols-2 gap-2">
                {(['available', 'unavailable'] as const).map((state) => (
                  <button
                    key={state}
                    type="button"
                    onClick={() => setInitialState(state)}
                    className={`min-h-[44px] px-4 py-2 rounded-full text-sm font-semibold flex items-center justify-center gap-2 transition-all ${
                      initialState === state
                        ? 'dp-glass-navy-cta'
                        : 'dp-glass-control text-slate-700'
                    }`}
                  >
                    {initialState === state && <CheckCircle2 className="w-4 h-4 text-[#FF8A33]" />}
                    <span className="capitalize">{state}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={() => void handleComplete()}
            className="w-full min-h-[48px] rounded-full dp-glass-orange-cta font-bold text-sm transition-all disabled:opacity-60"
          >
            {saving ? 'Saving...' : 'Open Rider Workspace'}
          </button>
        </div>
      </main>
    </div>
  );
};
