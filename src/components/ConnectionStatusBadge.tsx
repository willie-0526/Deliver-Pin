import React from 'react';
import { AlertTriangle, Cloud, CloudOff, RefreshCw } from 'lucide-react';
import { useApp } from '../core/AppContext';

export type ConnectivityDisplayState = 'online_synced' | 'sync_pending' | 'sync_failed' | 'offline';

export interface ConnectivityBadgeMeta {
  state: ConnectivityDisplayState;
  label: string;
  title: string;
  className: string;
}

export function resolveConnectivityBadgeMeta(params: {
  isOnline: boolean;
  isSyncing: boolean;
  pendingCount: number;
  unresolvedError: string | null;
}): ConnectivityBadgeMeta {
  if (!params.isOnline) {
    return {
      state: 'offline',
      label: params.pendingCount > 0 ? `Offline (${params.pendingCount})` : 'Offline',
      title:
        params.pendingCount > 0
          ? `Offline. ${params.pendingCount} change(s) saved locally and awaiting connection.`
          : 'Offline. Changes are saved safely on this device.',
      className: 'dp-badge-warning',
    };
  }
  if (params.unresolvedError) {
    return {
      state: 'sync_failed',
      label: 'Upload failed',
      title: params.unresolvedError,
      className: 'dp-badge-error',
    };
  }
  if (params.isSyncing || params.pendingCount > 0) {
    return {
      state: 'sync_pending',
      label: params.isSyncing
        ? 'Uploading…'
        : `Waiting to upload (${params.pendingCount})`,
      title: params.isSyncing
        ? 'Uploading changes to the cloud.'
        : `${params.pendingCount} change(s) waiting to upload.`,
      className: 'dp-badge-info',
    };
  }
  return {
    state: 'online_synced',
    label: 'Online',
    title: 'Online and up to date.',
    className: 'dp-badge-success',
  };
}

interface ConnectionStatusBadgeProps {
  className?: string;
}

/**
 * Shared high-contrast connectivity and synchronization status indicator.
 * Always reflects live `isOnline` + `syncHealth` — never hardcodes "Online".
 */
export const ConnectionStatusBadge: React.FC<ConnectionStatusBadgeProps> = ({ className = '' }) => {
  const { isOnline, syncHealth } = useApp();
  const meta = resolveConnectivityBadgeMeta({
    isOnline,
    isSyncing: false,
    pendingCount: syncHealth.pendingCount,
    unresolvedError: syncHealth.unresolvedError,
  });

  const Icon =
    meta.state === 'offline'
      ? CloudOff
      : meta.state === 'sync_failed'
        ? AlertTriangle
        : meta.state === 'sync_pending'
          ? RefreshCw
          : Cloud;

  return (
    <span
      role="status"
      aria-live="polite"
      title={meta.title}
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[0.6875rem] font-bold leading-none whitespace-nowrap ${meta.className} ${className}`.trim()}
    >
      <Icon className="w-3.5 h-3.5 shrink-0" />
      <span>{meta.label}</span>
    </span>
  );
};
