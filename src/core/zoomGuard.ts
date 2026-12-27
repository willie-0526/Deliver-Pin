/**
 * Mobile native-interaction guards:
 * 1. WebKit pinch-zoom guard (`gesture*` events only on coarse-pointer devices,
 *    excluding `.leaflet-container` and `[data-allow-zoom]`).
 * 2. Non-editable context-menu & static-drag guard so long-pressing branding or
 *    static labels does not pop up selection/copy menus while legitimate inputs,
 *    textareas, selects, contenteditable elements, and `[data-allow-select]`
 *    retain full native editing, selection, copy, and paste.
 *
 * Guarantees:
 * - Never attaches global `touchstart` / `touchmove` listeners.
 * - Never blocks scrolling, buttons, dialogs, dropdowns, maps, or camera controls.
 * - Does not restrict desktop fine-pointer zoom or desktop keyboard navigation.
 */

export function isZoomAllowedTarget(target: EventTarget | null): boolean {
  if (!target || typeof Element === 'undefined') return false;
  const el = target instanceof Element ? target : (target as Node | null)?.parentElement ?? null;
  if (!el) return false;
  return Boolean(el.closest('.leaflet-container, [data-allow-zoom]'));
}

export function isEditableOrSelectableTarget(target: EventTarget | null): boolean {
  if (!target || typeof Element === 'undefined') return false;
  const el = target instanceof Element ? target : (target as Node | null)?.parentElement ?? null;
  if (!el) return false;
  return Boolean(
    el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [data-allow-select]')
  );
}

export function installMobileZoomGuard(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }
  const isCoarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;

  const onDragStart = (event: Event) => {
    if (isEditableOrSelectableTarget(event.target)) return;
    if (event.cancelable) {
      event.preventDefault();
    }
  };

  document.addEventListener('dragstart', onDragStart);

  if (!isCoarsePointer) {
    return () => {
      document.removeEventListener('dragstart', onDragStart);
    };
  }

  const onGesture = (event: Event) => {
    if (isZoomAllowedTarget(event.target)) return;
    if (event.cancelable) {
      event.preventDefault();
    }
  };

  const onContextMenu = (event: Event) => {
    if (isEditableOrSelectableTarget(event.target) || isZoomAllowedTarget(event.target)) return;
    if (event.cancelable) {
      event.preventDefault();
    }
  };

  // WebKit-specific gesture events + non-editable context menu only (no touchstart/touchmove)
  document.addEventListener('gesturestart', onGesture, { passive: false });
  document.addEventListener('gesturechange', onGesture, { passive: false });
  document.addEventListener('gestureend', onGesture, { passive: false });
  document.addEventListener('contextmenu', onContextMenu, { passive: false });

  return () => {
    document.removeEventListener('dragstart', onDragStart);
    document.removeEventListener('gesturestart', onGesture);
    document.removeEventListener('gesturechange', onGesture);
    document.removeEventListener('gestureend', onGesture);
    document.removeEventListener('contextmenu', onContextMenu);
  };
}
