import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { markStartup } from './core/startupMetrics';
import { applyTextSize, applyThemeMode, getStoredTextSize, getStoredThemeMode } from './core/theme';
import { installMobileZoomGuard } from './core/zoomGuard';
import './index.css';

markStartup('app_start');

// Apply saved theme and adaptive text size before first React paint to avoid flicker
applyThemeMode(getStoredThemeMode());
applyTextSize(getStoredTextSize());
installMobileZoomGuard();

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Service worker registration failed silently in unsupported contexts
    });
  });
}

createRoot(document.getElementById('root')!).render(<App />);
