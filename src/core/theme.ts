import type { TextSizePreset, ThemeMode } from './types';

const THEME_STORAGE_KEY = 'deliverpin_theme_mode';
export const TEXT_SIZE_STORAGE_KEY = 'deliverpin_text_size';

export interface TextSizeOption {
  id: TextSizePreset;
  label: string;
  percentage: string;
  scale: number;
  description: string;
}

export const TEXT_SIZE_OPTIONS: readonly TextSizeOption[] = [
  { id: 'small', label: 'Small', percentage: '90%', scale: 0.9, description: 'Compact view for more rows on screen' },
  { id: 'default', label: 'Default', percentage: '100%', scale: 1, description: 'Standard balanced DeliverPin scale' },
  { id: 'large', label: 'Large', percentage: '115%', scale: 1.15, description: 'Easier reading in the field' },
  { id: 'xlarge', label: 'Extra Large', percentage: '130%', scale: 1.3, description: 'Maximum clarity for quick glances' },
] as const;

export function normalizeTextSize(value: unknown): TextSizePreset {
  if (value === 'small' || value === 'default' || value === 'large' || value === 'xlarge') {
    return value;
  }
  return 'default';
}

export function getTextSizeScale(preset: TextSizePreset): number {
  const found = TEXT_SIZE_OPTIONS.find((opt) => opt.id === preset);
  return found ? found.scale : 1;
}

export function getStoredTextSize(): TextSizePreset {
  try {
    return normalizeTextSize(localStorage.getItem(TEXT_SIZE_STORAGE_KEY));
  } catch {
    return 'default';
  }
}

export function applyTextSize(preset: TextSizePreset): number {
  const safe = normalizeTextSize(preset);
  const scale = getTextSizeScale(safe);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.style.setProperty('--dp-text-scale', String(scale));
    root.setAttribute('data-text-size', safe);
  }
  try {
    localStorage.setItem(TEXT_SIZE_STORAGE_KEY, safe);
  } catch {
    // Ignore storage errors
  }
  return scale;
}

export function getStoredThemeMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // Ignore storage errors
  }
  return 'light';
}

export function resolveEffectiveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

export function applyThemeMode(mode: ThemeMode): 'light' | 'dark' {
  const effective = resolveEffectiveTheme(mode);
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', effective === 'dark');
    document.documentElement.setAttribute('data-theme', effective);
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // Ignore storage errors
  }
  return effective;
}

export function subscribeSystemThemeChange(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const handler = () => onChange();
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }
  return () => {};
}
