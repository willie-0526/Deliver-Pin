/**
 * Lightweight, development-safe startup performance instrumentation.
 * Uses the standard Performance API with strict try/catch guards so measurement
 * failures never interfere with startup, and never records tokens, emails, or UIDs.
 */

export type StartupMarkName =
  | 'app_start'
  | 'local_session_ready'
  | 'first_usable_screen'
  | 'authentication_verified'
  | 'membership_verification_done'
  | 'background_sync_done';

const MARK_PREFIX = 'deliverpin:';
const recordedMarks = new Set<StartupMarkName>();

export function markStartup(name: StartupMarkName, options?: { allowRepeat?: boolean }): void {
  if (!options?.allowRepeat && recordedMarks.has(name)) return;
  recordedMarks.add(name);
  try {
    if (typeof performance !== 'undefined' && typeof performance.mark === 'function') {
      performance.mark(`${MARK_PREFIX}${name}`);
    }
  } catch {
    // Ignore unsupported or restricted Performance API errors
  }
}

export function measureStartup(
  measureName: string,
  startMark: StartupMarkName,
  endMark: StartupMarkName
): number | null {
  try {
    if (
      typeof performance === 'undefined' ||
      typeof performance.measure !== 'function' ||
      !recordedMarks.has(startMark) ||
      !recordedMarks.has(endMark)
    ) {
      return null;
    }
    const entry = performance.measure(
      `${MARK_PREFIX}${measureName}`,
      `${MARK_PREFIX}${startMark}`,
      `${MARK_PREFIX}${endMark}`
    );
    return entry && typeof entry.duration === 'number' ? entry.duration : null;
  } catch {
    return null;
  }
}

export function recordCoreStartupMeasures(): void {
  measureStartup('startup_to_local_session', 'app_start', 'local_session_ready');
  measureStartup('startup_to_first_usable', 'app_start', 'first_usable_screen');
  measureStartup('startup_to_auth_verified', 'app_start', 'authentication_verified');
  measureStartup('startup_to_membership_done', 'app_start', 'membership_verification_done');
  measureStartup('startup_to_bg_sync_done', 'app_start', 'background_sync_done');
}

export function resetStartupMarksForTest(): void {
  recordedMarks.clear();
}
