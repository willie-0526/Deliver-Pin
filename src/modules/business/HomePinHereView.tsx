import React, { useMemo, useState } from 'react';
import {
  ChevronRight,
  MapPin,
  Search,
} from 'lucide-react';
import { DeliverPinIcon } from '../../components/BrandMark';
import { CitySkyline } from '../../components/LiquidGlassFilters';
import { useApp } from '../../core/AppContext';
import { BRAND } from '../../core/branding';
import type { Customer } from '../../core/types';

interface HomePinHereViewProps {
  onOpenPinHere: () => void;
  onSelectCustomer: (customer: Customer) => void;
  onSearchCustomers: (query: string) => void;
  onViewRoute: () => void;
  onViewCustomers: () => void;
}

export const HomePinHereView: React.FC<HomePinHereViewProps> = ({
  onOpenPinHere,
  onSelectCustomer,
  onSearchCustomers,
  onViewCustomers,
}) => {
  const {
    customers,
    activeBusiness,
    activeMembership,
    user,
  } = useApp();
  const [searchInput, setSearchInput] = useState('');

  const pinnedCustomers = useMemo(() => customers.filter((c) => c.hasPin), [customers]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSearchCustomers(searchInput.trim());
  };

  return (
    <div className="flex flex-col min-h-full relative">
      {/* Sticky Midnight Navy Hero Action Card */}
      <div className="sticky top-0 z-20 px-3.5 pt-2.5 pb-2 sm:px-6 sm:pt-3 lg:px-7 dp-sticky-scrim">
        <div className="max-w-5xl mx-auto">
          <section className="rounded-[24px] dp-glass-navy p-4 sm:p-5 overflow-hidden relative">
            <span aria-hidden="true" className="dp-refract-layer dp-refract-layer-soft opacity-30" />
            <div className="relative z-10 space-y-3.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <DeliverPinIcon size={40} rounded elevated className="shrink-0" alt={BRAND.name} />
                  <div className="min-w-0 flex-1">
                    <p className="text-[0.625rem] font-bold tracking-[0.14em] text-[#FF8833] uppercase">
                      {BRAND.slogan}
                    </p>
                    <h1 className="text-lg sm:text-xl font-bold tracking-tight mt-0.5 text-white truncate">
                      {activeBusiness ? activeBusiness.name : 'Never lose a delivery location'}
                    </h1>
                    {user && (
                      <p className="text-[0.6875rem] text-slate-200/80 truncate hidden sm:block">
                        {`${user.displayName || user.email || 'Account'}${activeMembership?.role ? ` · ${activeMembership.role}` : ''}`}
                      </p>
                    )}
                  </div>
                </div>
                {activeBusiness && (
                  <span className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/10 border border-white/18 text-[0.6875rem] font-semibold text-slate-100 shrink-0 max-w-[160px] truncate capitalize">
                    {activeMembership?.role || 'Workspace'}
                  </span>
                )}
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <button
                  type="button"
                  onClick={onOpenPinHere}
                  className="w-full sm:w-auto sm:min-w-[240px] flex items-center justify-between gap-3 px-4 py-2.5 rounded-full dp-glass-orange-cta text-left shrink-0"
                >
                  <div className="flex items-center gap-2.5 min-w-0 relative z-10">
                    <div className="w-9 h-9 rounded-full bg-white/22 border border-white/35 flex items-center justify-center shrink-0 shadow-inner">
                      <MapPin className="w-4 h-4 text-white" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-bold leading-tight text-white">Pin Here</div>
                      <div className="text-[0.6875rem] font-medium text-white/90 truncate">
                        Save customer location
                      </div>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-white shrink-0 relative z-10" />
                </button>

                <form onSubmit={handleSearchSubmit} className="relative flex-1 min-w-0">
                  <Search className="w-4 h-4 text-slate-300 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="Search customer, phone or area..."
                    aria-label="Search customers"
                    className="dp-input-raw w-full h-full min-h-[46px] pl-11 pr-20 rounded-full bg-white/12 border border-white/20 text-sm text-white placeholder:text-slate-300/80 shadow-[inset_0_1px_2px_rgba(0,0,0,0.2)] focus:outline-none focus:bg-white/18 focus:border-[#FF8833] transition-colors"
                  />
                  <button
                    type="submit"
                    className="absolute right-2 top-1/2 -translate-y-1/2 px-3.5 py-1.5 rounded-full bg-white/18 hover:bg-white/28 border border-white/22 text-xs font-semibold text-white transition-colors"
                  >
                    Find
                  </button>
                </form>
              </div>
            </div>
          </section>
        </div>
      </div>

      {/* Scrolling Pinned Customers List */}
      <div className="flex-1 px-3.5 pt-2 pb-6 sm:px-6 sm:pb-8 lg:px-7">
        <div className="max-w-5xl mx-auto space-y-3">
          <div className="flex items-center justify-between gap-3 px-0.5">
            <h2 className="text-base font-bold text-[#0A1C3F] dark:text-slate-100 tabular-nums">
              Pinned Customers ({pinnedCustomers.length})
            </h2>
            <button
              type="button"
              onClick={onViewCustomers}
              className="min-h-[34px] px-3 rounded-full dp-glass-control text-xs font-semibold text-[#FF6B00] shrink-0"
            >
              All customers →
            </button>
          </div>

          {pinnedCustomers.length === 0 ? (
            <div className="dp-glass-prominent rounded-[26px] px-6 py-10 text-center">
              <div className="mx-auto flex justify-center mb-3.5">
                <DeliverPinIcon size={58} rounded elevated alt={BRAND.name} />
              </div>
              <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">No pinned customers yet</p>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 max-w-sm mx-auto leading-relaxed">
                Tap <span className="font-bold text-[#0A1C3F] dark:text-slate-100">Pin Here</span> above to save your first customer location.
              </p>
            </div>
          ) : (
            <div className="dp-glass-prominent rounded-[24px] divide-y divide-slate-200/50 dark:divide-white/10 overflow-hidden">
              {pinnedCustomers.slice(0, 12).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onSelectCustomer(c)}
                  className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-white/45 dark:hover:bg-white/5 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 border bg-teal-500/12 border-teal-500/25 text-[#0D9488]">
                      <MapPin className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#0A1C3F] dark:text-slate-100 truncate">{c.name}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                        {[
                          c.neighbourhood || c.physicalAddress,
                          `${c.pinLabel} · Verified pin`,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <CitySkyline className="mt-auto px-4 pt-2" />
    </div>
  );
};
