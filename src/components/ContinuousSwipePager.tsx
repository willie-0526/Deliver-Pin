import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

export interface ContinuousSwipePagerProps {
  /** Index of the currently active horizontal panel (0-based). */
  activeIndex: number;
  /** Called only after release when the drag/flick crosses the threshold to a different panel. */
  onIndexChange: (nextIndex: number) => void;
  /** Horizontal panel elements rendered side-by-side inside a single connected track. */
  children: React.ReactNode[];
  /** Optional className applied to the outer clipping viewport. */
  className?: string;
  /** Optional className applied to each slide wrapper. */
  slideClassName?: string;
  /** Fraction of container width required to settle on the neighbouring panel (default 0.30). */
  thresholdRatio?: number;
  /** Minimum horizontal velocity (px/ms) for a crisp short flick (default 0.45). */
  flickVelocityPxPerMs?: number;
  /** Optional accessible label for the swipeable region. */
  ariaLabel?: string;
  /** Disable swipe gesture while preserving programmatic/button transitions. */
  disabled?: boolean;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  width: number;
  lastX: number;
  lastTime: number;
  velocity: number;
  lockedAxis: 'x' | 'y' | null;
  hasCapture: boolean;
  dx: number;
}

const INTERACTIVE_SELECTOR = 'button, a, input, select, textarea, label, [data-no-swipe]';
const SETTLE_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const SETTLE_DURATION_MS = 220;

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Reusable continuous drag-follow horizontal pager.
 *
 * - During drag, the track position follows the user's finger/pointer directly (zero lag, no snap delay).
 * - Only the final settle after release uses a short, natural CSS transition.
 * - Strictly protects vertical scrolling (`touch-pan-y` + axis lock) and handles pointer cancellation cleanly.
 * - Keeps all panels connected horizontally so the neighbouring panel reveals gradually as you drag.
 */
export const ContinuousSwipePager: React.FC<ContinuousSwipePagerProps> = ({
  activeIndex,
  onIndexChange,
  children,
  className = '',
  slideClassName = '',
  thresholdRatio = 0.3,
  flickVelocityPxPerMs = 0.45,
  ariaLabel,
  disabled = false,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const activeIndexRef = useRef(activeIndex);
  const countRef = useRef(children.length);
  const onIndexChangeRef = useRef(onIndexChange);

  activeIndexRef.current = activeIndex;
  countRef.current = children.length;
  onIndexChangeRef.current = onIndexChange;

  const count = children.length;
  const clampedActive = Math.max(0, Math.min(Math.max(0, count - 1), activeIndex));

  const applyTransform = useCallback((index: number, dragOffsetPx: number, animate: boolean) => {
    const track = trackRef.current;
    if (!track) return;
    if (animate && !prefersReducedMotion()) {
      track.style.transition = `transform ${SETTLE_DURATION_MS}ms ${SETTLE_EASING}`;
    } else {
      track.style.transition = 'none';
    }
    const basePct = -index * 100;
    if (Math.abs(dragOffsetPx) < 0.01) {
      track.style.transform = `translate3d(${basePct}%, 0, 0)`;
    } else {
      track.style.transform = `translate3d(calc(${basePct}% + ${dragOffsetPx}px), 0, 0)`;
    }
  }, []);

  // Settle cleanly whenever activeIndex changes programmatically (e.g. View Cloud Copy button or indicator dot)
  const mountedRef = useRef(false);
  useLayoutEffect(() => {
    const shouldAnimate = mountedRef.current && !dragRef.current;
    applyTransform(clampedActive, 0, shouldAnimate);
    mountedRef.current = true;
  }, [clampedActive, applyTransform]);

  // Reset cleanly if panel count shrinks or component unmounts mid-gesture
  useEffect(() => {
    return () => {
      dragRef.current = null;
    };
  }, []);

  const releaseDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      dragRef.current = null;

      if (drag.hasCapture) {
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {
          // Ignore already-released pointer captures
        }
      }

      if (drag.lockedAxis !== 'x') {
        return;
      }

      const maxIdx = Math.max(0, countRef.current - 1);
      const currentIdx = Math.max(0, Math.min(maxIdx, activeIndexRef.current));
      let nextIdx = currentIdx;

      if (!cancelled) {
        const thresholdPx = Math.max(40, drag.width * thresholdRatio);
        const passedDistance = Math.abs(drag.dx) >= thresholdPx;
        const passedFlick =
          Math.abs(drag.dx) >= 24 && Math.abs(drag.velocity) >= flickVelocityPxPerMs;

        if (passedDistance || passedFlick) {
          if (drag.dx < 0 && currentIdx < maxIdx) {
            nextIdx = currentIdx + 1;
          } else if (drag.dx > 0 && currentIdx > 0) {
            nextIdx = currentIdx - 1;
          }
        }
      }

      // Smoothly settle to the chosen panel (or snap smoothly back if cancelled / below threshold)
      applyTransform(nextIdx, 0, true);
      if (nextIdx !== currentIdx) {
        onIndexChangeRef.current(nextIdx);
      }
    },
    [applyTransform, thresholdRatio, flickVelocityPxPerMs]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || count <= 1) return;
    // Only primary mouse button or touch/pen
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest(INTERACTIVE_SELECTOR)) return;

    const width = viewportRef.current?.clientWidth || 1;
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      width,
      lastX: e.clientX,
      lastTime: e.timeStamp || Date.now(),
      velocity: 0,
      lockedAxis: null,
      hasCapture: false,
      dx: 0,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;

    if (drag.lockedAxis === 'y') return;

    if (drag.lockedAxis === null) {
      // Wait for clear intentional movement before claiming the gesture
      if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx) * 0.9) {
        drag.lockedAxis = 'y';
        return;
      }
      if (Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        drag.lockedAxis = 'x';
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.hasCapture = true;
        } catch {
          drag.hasCapture = false;
        }
      } else {
        return;
      }
    }

    // Track instantaneous velocity for crisp short flicks
    const now = e.timeStamp || Date.now();
    const dt = now - drag.lastTime;
    if (dt > 0) {
      const instantVelocity = (e.clientX - drag.lastX) / dt;
      drag.velocity = drag.velocity * 0.35 + instantVelocity * 0.65;
      drag.lastX = e.clientX;
      drag.lastTime = now;
    }

    drag.dx = dx;

    // Gentle rubber-band resistance only past the outer boundaries
    const maxIdx = Math.max(0, countRef.current - 1);
    const currentIdx = Math.max(0, Math.min(maxIdx, activeIndexRef.current));
    let visualOffsetPx = dx;
    if ((currentIdx === 0 && dx > 0) || (currentIdx === maxIdx && dx < 0)) {
      visualOffsetPx = dx * 0.25;
    }

    applyTransform(currentIdx, visualOffsetPx, false);
  };

  return (
    <div
      ref={viewportRef}
      role="region"
      aria-roledescription="carousel"
      aria-label={ariaLabel}
      className={`overflow-hidden touch-pan-y select-none ${className}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => releaseDrag(e, false)}
      onPointerCancel={(e) => releaseDrag(e, true)}
      onLostPointerCapture={(e) => releaseDrag(e, true)}
    >
      <div
        ref={trackRef}
        className="flex items-start will-change-transform"
      >
        {children.map((child, idx) => (
          <div
            key={idx}
            aria-hidden={idx !== clampedActive ? true : undefined}
            className={`w-full shrink-0 ${slideClassName}`}
          >
            {child}
          </div>
        ))}
      </div>
    </div>
  );
};
