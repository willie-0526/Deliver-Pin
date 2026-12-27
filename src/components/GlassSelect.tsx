import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { appNavigationManager } from '../core/navigation/hierarchicalNavigation';

export interface GlassSelectOption {
  value: string;
  label: string;
  sublabel?: string;
  disabled?: boolean;
}

interface GlassSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: GlassSelectOption[];
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  buttonClassName?: string;
  size?: 'sm' | 'md';
}

interface MenuCoords {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  placement: 'bottom' | 'top';
}

/**
 * Accessible Liquid Glass dropdown replacement for native <select> elements.
 * Renders its listbox in a document.body portal so it never clips inside modals,
 * sticky headers, or overflow-hidden containers, and respects light/dark tokens.
 */
export const GlassSelect: React.FC<GlassSelectProps> = ({
  value,
  onChange,
  options,
  placeholder = 'Select an option',
  ariaLabel,
  disabled = false,
  required = false,
  className = '',
  buttonClassName = '',
  size = 'md',
}) => {
  const listboxId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(-1);
  const [coords, setCoords] = useState<MenuCoords | null>(null);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) || null,
    [options, value]
  );

  const computePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportH = window.innerHeight;
    const viewportW = window.innerWidth;
    const gap = 6;
    const idealMaxH = 264;
    const spaceBelow = viewportH - rect.bottom - gap - 12;
    const spaceAbove = rect.top - gap - 12;
    const placement: 'bottom' | 'top' =
      spaceBelow >= Math.min(idealMaxH, 160) || spaceBelow >= spaceAbove ? 'bottom' : 'top';
    const availableH = Math.max(120, Math.min(idealMaxH, placement === 'bottom' ? spaceBelow : spaceAbove));
    const width = Math.max(rect.width, Math.min(280, viewportW - 24));
    const left = Math.max(12, Math.min(rect.left, viewportW - width - 12));
    const top = placement === 'bottom' ? rect.bottom + gap : Math.max(12, rect.top - gap - availableH);

    setCoords({ top, left, width, maxHeight: availableH, placement });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    computePosition();
    const onResizeOrScroll = () => computePosition();
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    return () => {
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
    };
  }, [open, computePosition]);

  useEffect(() => {
    if (!open) return;
    const unregisterOverlay = appNavigationManager.registerOverlay('menu', () => {
      setOpen(false);
      triggerRef.current?.focus();
      return true;
    });
    const onPointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyGlobal = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown);
    document.addEventListener('keydown', onKeyGlobal);
    return () => {
      unregisterOverlay();
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
      document.removeEventListener('keydown', onKeyGlobal);
    };
  }, [open]);

  const openMenu = () => {
    if (disabled) return;
    const currentIdx = options.findIndex((o) => o.value === value && !o.disabled);
    const firstEnabled = options.findIndex((o) => !o.disabled);
    setHighlightedIndex(currentIdx >= 0 ? currentIdx : firstEnabled);
    setOpen(true);
  };

  const commitOption = (opt: GlassSelectOption) => {
    if (opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const moveHighlight = (direction: 1 | -1) => {
    if (options.length === 0) return;
    let next = highlightedIndex;
    for (let step = 0; step < options.length; step++) {
      next = (next + direction + options.length) % options.length;
      if (!options[next].disabled) {
        setHighlightedIndex(next);
        break;
      }
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) {
        openMenu();
      } else {
        moveHighlight(1);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        openMenu();
      } else {
        moveHighlight(-1);
      }
    } else if (event.key === 'Home' && open) {
      event.preventDefault();
      const first = options.findIndex((o) => !o.disabled);
      if (first >= 0) setHighlightedIndex(first);
    } else if (event.key === 'End' && open) {
      event.preventDefault();
      for (let i = options.length - 1; i >= 0; i--) {
        if (!options[i].disabled) {
          setHighlightedIndex(i);
          break;
        }
      }
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!open) {
        openMenu();
      } else if (highlightedIndex >= 0 && options[highlightedIndex]) {
        commitOption(options[highlightedIndex]);
      }
    } else if (event.key === 'Tab' && open) {
      setOpen(false);
    }
  };

  const heightCls = size === 'sm' ? 'min-h-[40px] py-1.5 text-xs' : 'min-h-[44px] py-2 text-sm';

  return (
    <div className={`relative ${className}`}>
      {/* Hidden native input keeps HTML required-form validation semantics intact */}
      {required && (
        <input
          tabIndex={-1}
          aria-hidden="true"
          required
          value={value}
          onChange={() => {}}
          className="sr-only pointer-events-none"
        />
      )}
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={handleKeyDown}
        className={`w-full ${heightCls} px-4 pr-3 rounded-full dp-glass-input flex items-center justify-between gap-2 text-left disabled:opacity-55 disabled:cursor-not-allowed ${buttonClassName}`}
      >
        <span
          className={`truncate ${
            selectedOption ? 'text-[#0A1C3F] dark:text-slate-100 font-medium' : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          className={`w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180 text-[#FF6B00]' : ''
          }`}
        />
      </button>

      {open &&
        coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel || placeholder}
            style={{
              position: 'fixed',
              top: coords.placement === 'bottom' ? `${coords.top}px` : undefined,
              bottom:
                coords.placement === 'top'
                  ? `${Math.max(12, window.innerHeight - (triggerRef.current?.getBoundingClientRect().top ?? 0) + 6)}px`
                  : undefined,
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              maxHeight: `${coords.maxHeight}px`,
              zIndex: 9999,
            }}
            className="dp-glass-dropdown rounded-[20px] p-1.5 overflow-y-auto animate-dp-fade"
          >
            {options.length === 0 ? (
              <div className="px-3 py-2.5 text-xs text-slate-500 text-center">No options available</div>
            ) : (
              options.map((opt, idx) => {
                const selected = opt.value === value;
                const active = idx === highlightedIndex;
                return (
                  <button
                    key={`${opt.value}-${idx}`}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={opt.disabled}
                    onMouseEnter={() => !opt.disabled && setHighlightedIndex(idx)}
                    onClick={() => commitOption(opt)}
                    className={`w-full px-3 py-2.5 rounded-[14px] flex items-center justify-between gap-2 text-left text-xs transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                      selected
                        ? 'bg-[#0A1C3F] text-white dark:bg-[#FF6B00] dark:text-[#071124] font-bold'
                        : active
                          ? 'bg-[#0A1C3F]/8 text-[#0A1C3F] dark:bg-white/12 dark:text-white font-semibold'
                          : 'text-[#0A1C3F] dark:text-slate-100 hover:bg-[#0A1C3F]/6 dark:hover:bg-white/10'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="break-words leading-snug">{opt.label}</p>
                      {opt.sublabel && (
                        <p
                          className={`text-[0.625rem] break-words leading-snug mt-0.5 ${
                            selected
                              ? 'text-white/80 dark:text-[#071124]/80'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {opt.sublabel}
                        </p>
                      )}
                    </div>
                    {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
                  </button>
                );
              })
            )}
          </div>,
          document.body
        )}
    </div>
  );
};
