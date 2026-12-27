import React, { useEffect, useState } from 'react';

/**
 * Detects whether the current device/browser supports performant SVG displacement refraction
 * and backdrop filtering. Falls back cleanly on older WebViews, reduced-motion preferences,
 * or constrained hardware (e.g., entry-level Android devices like Redmi 13C).
 */
export function useLiquidGlassCapabilities() {
  const [capabilities, setCapabilities] = useState({
    backdropSupported: true,
    svgRefractionEnabled: true,
    reducedMotion: false,
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const backdropSupported =
      typeof CSS !== 'undefined' &&
      (CSS.supports?.('backdrop-filter', 'blur(8px)') ||
        CSS.supports?.('-webkit-backdrop-filter', 'blur(8px)'));

    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Conservative hardware safeguard: avoid SVG displacement maps on low-memory
    // or very low-core devices where compositor passes can cause frame drops.
    const nav = navigator as Navigator & { deviceMemory?: number };
    const lowMemory = typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 3;
    const lowCores = typeof navigator.hardwareConcurrency === 'number' && navigator.hardwareConcurrency <= 4;
    const isAndroidWebView = /;\s*wv\)/i.test(navigator.userAgent || '');

    // Disable heavy SVG filter pass on constrained Android WebViews while keeping
    // crisp multi-layer optical CSS glass (highlights, inner shadows, rim refraction, blur).
    const svgRefractionEnabled =
      backdropSupported && !reducedMotion && !(isAndroidWebView && (lowMemory || lowCores)) && !lowMemory;

    setCapabilities({
      backdropSupported,
      svgRefractionEnabled,
      reducedMotion,
    });

    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dp-no-backdrop', !backdropSupported);
      document.documentElement.classList.toggle('dp-reduced-motion', reducedMotion);
      document.documentElement.classList.toggle('dp-svg-refraction', svgRefractionEnabled);
      document.documentElement.classList.toggle('dp-low-power', lowMemory || (isAndroidWebView && lowCores));
    }
  }, []);

  return capabilities;
}

/**
 * Single centralized hidden SVG filter host mounted once at the app root.
 * Provides lightweight, edge-softened optical refraction filters referenced via CSS
 * ONLY on dedicated backing layers of select floating chrome (navigation bar, modal header,
 * floating hero/CTA pills) — never over text content or the full Leaflet map.
 */
export const LiquidGlassFilters: React.FC = () => (
  <svg
    aria-hidden="true"
    focusable="false"
    style={{
      position: 'absolute',
      width: 0,
      height: 0,
      overflow: 'hidden',
      pointerEvents: 'none',
    }}
  >
    <defs>
      {/* Subtle lens refraction for floating navigation bars & modal caps */}
      <filter id="dp-glass-refract-soft" x="-5%" y="-5%" width="110%" height="110%" colorInterpolationFilters="sRGB">
        <feTurbulence
          type="fractalNoise"
          baseFrequency="0.012 0.018"
          numOctaves="2"
          seed="7"
          result="noise"
        />
        <feGaussianBlur in="noise" stdDeviation="2.5" result="softNoise" />
        <feDisplacementMap
          in="SourceGraphic"
          in2="softNoise"
          scale="6"
          xChannelSelector="R"
          yChannelSelector="G"
        />
      </filter>

      {/* Crisp micro-refraction for compact pill buttons & floating controls */}
      <filter id="dp-glass-refract-pill" x="-8%" y="-8%" width="116%" height="116%" colorInterpolationFilters="sRGB">
        <feTurbulence
          type="fractalNoise"
          baseFrequency="0.018 0.024"
          numOctaves="1"
          seed="11"
          result="pillNoise"
        />
        <feGaussianBlur in="pillNoise" stdDeviation="1.6" result="smoothPillNoise" />
        <feDisplacementMap
          in="SourceGraphic"
          in2="smoothPillNoise"
          scale="4"
          xChannelSelector="R"
          yChannelSelector="G"
        />
      </filter>
    </defs>
  </svg>
);

/**
 * Subtle translucent architectural city skyline illustration rendered at the bottom
 * of the Pin Here screen to anchor the atmospheric glass environment (matching references).
 */
export const CitySkyline: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div
    aria-hidden="true"
    className={`pointer-events-none select-none overflow-hidden flex justify-center items-end ${className}`.trim()}
  >
    <svg
      viewBox="0 0 640 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="w-full max-w-[560px] h-auto dp-skyline-svg"
      preserveAspectRatio="xMidYMax meet"
    >
      <defs>
        <linearGradient id="dp-skyline-grad" x1="320" y1="0" x2="320" y2="120" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.22" />
          <stop offset="70%" stopColor="currentColor" stopOpacity="0.09" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      {/* Distant low buildings */}
      <path
        d="M12 120V92h34V74h22v46h18V82h30v38h20V64h14v-8h16v8h12v56h18V46h28v74h14V70h32v50h14V34h26V18h14v16h12v86h16V54h30v66h16V40h24v80h18V66h34v54h16V78h28v42h20V88h32v32h18V96h24v24H12Z"
        fill="url(#dp-skyline-grad)"
      />
      {/* Highlighted foreground subtle spire silhouettes */}
      <path
        d="M196 120V58h24v62h-24Zm92 0V28h28v92h-28Zm58 0V48h24v72h-24Zm96 0V62h22v58h-22Z"
        fill="currentColor"
        fillOpacity="0.06"
      />
      {/* Delicate lit window glints */}
      <g fill="currentColor" fillOpacity="0.16">
        <rect x="296" y="42" width="4" height="5" rx="0.5" />
        <rect x="305" y="42" width="4" height="5" rx="0.5" />
        <rect x="296" y="54" width="4" height="5" rx="0.5" />
        <rect x="305" y="54" width="4" height="5" rx="0.5" />
        <rect x="203" y="68" width="4" height="5" rx="0.5" />
        <rect x="211" y="68" width="4" height="5" rx="0.5" />
        <rect x="353" y="58" width="4" height="5" rx="0.5" />
        <rect x="361" y="58" width="4" height="5" rx="0.5" />
        <rect x="449" y="72" width="4" height="5" rx="0.5" />
        <rect x="457" y="72" width="4" height="5" rx="0.5" />
        <rect x="148" y="74" width="4" height="5" rx="0.5" />
      </g>
    </svg>
  </div>
);
