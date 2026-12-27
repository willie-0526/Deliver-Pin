import React from 'react';
import { BRAND } from '../core/branding';
import { DeliverPinIcon, DeliverPinWordmark } from './BrandMark';

/**
 * Opening screen showcasing the official DeliverPin logo inside a softly rounded box,
 * paired with the DeliverPin name and "Find. Pin. Deliver." as one centered vertical group.
 */
export const SplashScreen: React.FC = () => (
  <main className="min-h-[100dvh] w-full flex items-center justify-center px-6 pt-safe pb-safe dp-splash-canvas relative overflow-hidden">
    <div className="relative z-10 flex flex-col items-center justify-center text-center animate-dp-fade">
      <div className="p-1.5 rounded-[28%] bg-white/[0.06] ring-1 ring-white/25 shadow-[0_28px_64px_-12px_rgba(0,0,0,0.62),inset_0_1.5px_0_rgba(255,255,255,0.45)] backdrop-blur-xl">
        <DeliverPinIcon
          size={128}
          rounded
          alt={BRAND.name}
          className="w-[116px] h-[116px] sm:w-[138px] sm:h-[138px] shadow-inner"
        />
      </div>
      <div className="mt-6 flex flex-col items-center gap-2">
        <DeliverPinWordmark onDark size="lg" />
        <p className="text-sm sm:text-base font-medium text-slate-200/90 tracking-[0.04em]">
          {BRAND.slogan}
        </p>
      </div>
    </div>
  </main>
);
