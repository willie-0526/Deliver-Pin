import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Clock,
  Cloud,
  Info,
  Loader2,
  Smartphone,
} from 'lucide-react';
import { ModalSheet } from '../../components/ModalSheet';
import {
  inspectConflictRecord,
  type ConflictComparisonField,
  type ConflictDetailSection,
  type ConflictInspection,
  type ConflictRelatedData,
} from '../../core/conflictInspector';
import type { ConflictRecord } from '../../core/types';

interface ConflictResolutionSectionProps {
  conflicts: ConflictRecord[];
  relatedData: ConflictRelatedData;
  onResolve: (conflictId: string, choice: 'local' | 'remote') => Promise<void>;
}

interface PendingConfirmation {
  inspection: ConflictInspection;
  choice: 'local' | 'remote';
}

const FieldRows: React.FC<{
  fields: ConflictComparisonField[];
  side: 'local' | 'remote';
}> = ({ fields, side }) => (
  <dl className="divide-y divide-slate-200 dark:divide-white/10">
    {fields.map((field) => {
      const val = side === 'local' ? field.localValue : field.remoteValue;
      const isOnlyHere = side === 'local' ? field.localOnly : field.remoteOnly;
      return (
        <div
          key={field.key}
          className={`px-2.5 py-2 -mx-1 rounded-lg flex items-start justify-between gap-2 text-xs transition-colors ${
            field.differs
              ? 'bg-amber-50/90 border border-amber-300/80 dark:bg-amber-950/35 dark:border-amber-600/50 my-1'
              : 'border border-transparent'
          }`}
        >
          <dt className="text-[0.6875rem] font-medium text-slate-600 dark:text-slate-300 shrink-0">
            {field.label}
          </dt>
          <dd className="text-right min-w-0">
            <span
              className={`block break-words ${
                field.isAmount ? 'tabular-nums font-bold' : field.differs ? 'font-bold' : 'font-semibold'
              } ${
                field.differs
                  ? 'text-amber-950 dark:text-amber-100'
                  : 'text-[#0A1C3F] dark:text-slate-100'
              }`}
            >
              {val}
            </span>
            {isOnlyHere && (
              <span className="block text-[0.625rem] font-semibold text-amber-800 dark:text-amber-300 mt-0.5">
                Only in this version
              </span>
            )}
          </dd>
        </div>
      );
    })}
  </dl>
);

const DetailSectionsView: React.FC<{ sections: ConflictDetailSection[] }> = ({ sections }) => (
  <div className="space-y-3 pt-2.5 border-t border-slate-200 dark:border-white/10">
    {sections.map((section) => (
      <div
        key={section.id}
        className="rounded-xl bg-slate-50/90 dark:bg-slate-900/50 border border-slate-200 dark:border-white/10 p-3 space-y-2"
      >
        <p className="text-[0.6875rem] font-bold uppercase tracking-wide text-[#0A1C3F] dark:text-slate-100">
          {section.title}
        </p>
        {section.rows.length > 0 && (
          <dl className="space-y-1.5 text-xs">
            {section.rows.map((row, idx) => (
              <div key={`${row.label}_${idx}`} className="flex items-start justify-between gap-3">
                <dt className="text-slate-600 dark:text-slate-400 shrink-0">{row.label}</dt>
                <dd
                  className={`text-right break-words ${
                    row.emphasis === 'strong'
                      ? 'font-bold text-[#0A1C3F] dark:text-slate-100 tabular-nums'
                      : 'font-medium text-slate-800 dark:text-slate-200'
                  }`}
                >
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {section.listItems && section.listItems.length > 0 && (
          <ul className="space-y-1.5 text-[0.6875rem] text-slate-700 dark:text-slate-200">
            {section.listItems.map((line, idx) => (
              <li
                key={idx}
                className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-white/10 break-words leading-snug"
              >
                {line}
              </li>
            ))}
          </ul>
        )}
      </div>
    ))}
  </div>
);

interface TouchStartState {
  conflictId: string;
  x: number;
  y: number;
}

const INTERACTIVE_SELECTOR = 'button, a, input, select, textarea, label';

export const ConflictResolutionSection: React.FC<ConflictResolutionSectionProps> = ({
  conflicts,
  relatedData,
  onResolve,
}) => {
  const [expandedSides, setExpandedSides] = useState<Record<string, boolean>>({});
  const [activeSideById, setActiveSideById] = useState<Record<string, 'local' | 'remote'>>({});
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [errorById, setErrorById] = useState<Record<string, string>>({});
  const touchStartRef = useRef<TouchStartState | null>(null);

  const inspections = useMemo(
    () => conflicts.map((cf) => inspectConflictRecord(cf, relatedData)),
    [conflicts, relatedData]
  );

  if (inspections.length === 0) return null;

  const getActiveSide = (conflictId: string): 'local' | 'remote' =>
    activeSideById[conflictId] ?? 'local';

  const setActiveSide = (conflictId: string, side: 'local' | 'remote') => {
    setActiveSideById((prev) => ({ ...prev, [conflictId]: side }));
  };

  const toggleDetails = (conflictId: string, side: 'local' | 'remote') => {
    const key = `${conflictId}_${side}`;
    setExpandedSides((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleTouchStart = (conflictId: string, e: React.TouchEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest(INTERACTIVE_SELECTOR)) {
      touchStartRef.current = null;
      return;
    }
    const touch = e.touches[0];
    if (!touch) return;
    touchStartRef.current = { conflictId, x: touch.clientX, y: touch.clientY };
  };

  const handleTouchEnd = (conflictId: string, e: React.TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || start.conflictId !== conflictId) return;
    const touch = e.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    // Vertical-scroll protection: only switch on clear, intentional horizontal swipes
    if (Math.abs(dx) < 48 || Math.abs(dx) <= Math.abs(dy) * 1.6) {
      return;
    }
    if (dx < 0) {
      // Swipe right-to-left → Cloud Copy
      setActiveSide(conflictId, 'remote');
    } else {
      // Swipe left-to-right → Device Copy
      setActiveSide(conflictId, 'local');
    }
  };

  const handleConfirmResolve = async () => {
    if (!pendingConfirm || resolvingId) return;
    const { inspection, choice } = pendingConfirm;
    setResolvingId(inspection.conflictId);
    setErrorById((prev) => {
      const next = { ...prev };
      delete next[inspection.conflictId];
      return next;
    });
    try {
      await onResolve(inspection.conflictId, choice);
      setPendingConfirm(null);
    } catch (err) {
      setErrorById((prev) => ({
        ...prev,
        [inspection.conflictId]:
          err instanceof Error
            ? `Could not resolve conflict (both versions preserved): ${err.message}`
            : 'Could not resolve conflict. Both versions remain saved.',
      }));
      setPendingConfirm(null);
    } finally {
      setResolvingId(null);
    }
  };

  return (
    <div className="space-y-4 pt-3 border-t border-slate-200 dark:border-white/10">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          Unresolved Conflicts ({inspections.length})
        </p>
        <p className="text-[0.6875rem] text-slate-600 dark:text-slate-400">
          Review both versions carefully before choosing which copy to keep.
        </p>
      </div>

      <div className="space-y-4">
        {inspections.map((item) => {
          const isResolving = resolvingId === item.conflictId;
          const activeSide = getActiveSide(item.conflictId);
          const localOpen = Boolean(expandedSides[`${item.conflictId}_local`]);
          const remoteOpen = Boolean(expandedSides[`${item.conflictId}_remote`]);
          const rowError = errorById[item.conflictId];

          const renderVersionPanel = (
            side: 'local' | 'remote',
            options: { isMobileSlide: boolean }
          ) => {
            const isLocal = side === 'local';
            const version = isLocal ? item.local : item.remote;
            const isOpen = isLocal ? localOpen : remoteOpen;
            const consequence = isLocal ? item.keepLocalConsequence : item.useRemoteConsequence;
            const saveLabel = isLocal ? 'Save Device Copy' : 'Save Cloud Copy';
            const isSlideActive = !options.isMobileSlide || activeSide === side;

            return (
              <section
                aria-hidden={options.isMobileSlide && !isSlideActive ? true : undefined}
                className="rounded-2xl bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-white/15 p-3.5 flex flex-col justify-between gap-3"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-white/10">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-sm font-bold text-[#0A1C3F] dark:text-slate-100">
                        {isLocal ? (
                          <Smartphone className="w-4 h-4 text-[#0A1C3F] dark:text-slate-200 shrink-0" />
                        ) : (
                          <Cloud className="w-4 h-4 text-[#0D9488] shrink-0" />
                        )}
                        <span>{version.label}</span>
                      </div>
                      <p className="text-[0.6875rem] text-slate-600 dark:text-slate-400">
                        {version.sublabel} · {version.versionLabel}
                      </p>
                      <p className="text-[0.6875rem] text-slate-600 dark:text-slate-400 flex items-center gap-1 mt-1 tabular-nums">
                        <Clock className="w-3 h-3 shrink-0" />
                        <span>{version.updatedAtLabel}</span>
                      </p>
                    </div>
                    {version.isNewer && (
                      <span className="text-[0.625rem] font-semibold px-2 py-0.5 rounded-md bg-sky-100 dark:bg-sky-900/50 border border-sky-200 dark:border-sky-700/50 text-sky-900 dark:text-sky-200 shrink-0">
                        More recent
                      </span>
                    )}
                  </div>

                  <FieldRows fields={item.summaryFields} side={side} />

                  <button
                    type="button"
                    tabIndex={isSlideActive ? 0 : -1}
                    onClick={() => toggleDetails(item.conflictId, side)}
                    aria-expanded={isOpen}
                    className="w-full min-h-[36px] px-3 rounded-xl border border-slate-200 dark:border-white/15 bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-[#0A1C3F] dark:text-slate-100 inline-flex items-center justify-center gap-1.5 transition-colors"
                  >
                    {isOpen ? (
                      <>
                        Hide full details <ChevronUp className="w-3.5 h-3.5" />
                      </>
                    ) : (
                      <>
                        View full details <ChevronDown className="w-3.5 h-3.5" />
                      </>
                    )}
                  </button>

                  {isOpen && isSlideActive && <DetailSectionsView sections={version.detailSections} />}
                </div>

                <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-white/10">
                  <p className="text-[0.6875rem] text-slate-600 dark:text-slate-400 leading-snug">
                    {consequence}
                  </p>
                  {options.isMobileSlide && (
                    <button
                      type="button"
                      tabIndex={isSlideActive ? 0 : -1}
                      onClick={() =>
                        setActiveSide(item.conflictId, isLocal ? 'remote' : 'local')
                      }
                      className="w-full min-h-[42px] px-4 rounded-full border border-slate-300 dark:border-white/20 bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-[#0A1C3F] dark:text-slate-100 inline-flex items-center justify-center gap-1.5 transition-colors"
                    >
                      {isLocal ? (
                        <>
                          View Cloud Copy
                          <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                        </>
                      ) : (
                        <>
                          <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                          View Device Copy
                        </>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    tabIndex={isSlideActive ? 0 : -1}
                    disabled={isResolving}
                    onClick={() => setPendingConfirm({ inspection: item, choice: side })}
                    className={`w-full min-h-[42px] px-4 rounded-full text-xs font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 ${
                      isLocal
                        ? 'dp-glass-navy-cta'
                        : 'dp-glass-control text-[#0A1C3F] dark:text-slate-100'
                    }`}
                  >
                    {isResolving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {saveLabel}
                  </button>
                </div>
              </section>
            );
          };

          return (
            <article
              key={item.conflictId}
              className="rounded-[24px] dp-glass-regular border border-slate-200 dark:border-white/20 p-4 sm:p-5 space-y-4"
            >
              {/* A. Human-readable Card Heading */}
              <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-slate-200 dark:border-white/10">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[0.625rem] font-bold uppercase tracking-wide px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-white/15 text-[#0A1C3F] dark:text-slate-100">
                      {item.categoryLabel}
                    </span>
                    <span className="text-[0.625rem] font-bold uppercase tracking-wide px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-900/40 border border-amber-300 dark:border-amber-600/50 text-amber-900 dark:text-amber-200">
                      {item.statusLabel}
                    </span>
                  </div>
                  <h3 className="text-base font-bold text-[#0A1C3F] dark:text-slate-100 break-words">
                    {item.title}
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-300 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span>{item.transactionDateLabel}</span>
                    {item.transactionTimeLabel !== 'Time not recorded' && (
                      <span>· {item.transactionTimeLabel}</span>
                    )}
                    {item.referenceLabel && (
                      <span className="text-slate-500 dark:text-slate-400">
                        · Ref {item.referenceLabel}
                      </span>
                    )}
                  </p>
                </div>
              </div>

              {/* Error banner if a resolution attempt failed */}
              {rowError && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-700/50 text-xs text-red-800 dark:text-red-200 font-medium">
                  {rowError}
                </div>
              )}

              {/* Missing or incomplete related record notice */}
              {item.missingDataNotes.length > 0 && (
                <div className="p-3 rounded-xl bg-sky-50/80 dark:bg-sky-950/35 border border-sky-200 dark:border-sky-700/50 text-xs text-sky-950 dark:text-sky-100 flex items-start gap-2">
                  <Info className="w-4 h-4 text-sky-700 dark:text-sky-300 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    {item.missingDataNotes.map((note, idx) => (
                      <p key={idx}>{note}</p>
                    ))}
                  </div>
                </div>
              )}

              {/* Differences detected summary (always visible above both versions) */}
              <div className="p-3.5 rounded-2xl bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-700/40 space-y-1.5">
                <p className="text-xs font-bold text-amber-950 dark:text-amber-200">
                  Differences detected
                </p>
                <ul className="space-y-1 text-xs text-amber-900 dark:text-amber-100 list-disc pl-4">
                  {item.differences.map((diff, idx) => (
                    <li key={idx} className="leading-snug">
                      {diff}
                    </li>
                  ))}
                </ul>
              </div>

              {/* Version Comparison */}
              <div className="rounded-2xl border border-slate-200 dark:border-white/15 bg-white/60 dark:bg-slate-900/35 p-3">
                {/* Mobile: Horizontal single-panel swipeable pager starting on Device Copy */}
                <div className="md:hidden space-y-2.5">
                  <div className="flex items-center justify-between gap-2 px-1">
                    <span className="text-[0.6875rem] font-semibold text-[#0A1C3F] dark:text-slate-200">
                      {activeSide === 'local' ? 'Device Copy · 1 of 2' : 'Cloud Copy · 2 of 2'}
                    </span>
                    <div className="flex items-center gap-1.5" aria-label="Conflict version position">
                      <button
                        type="button"
                        onClick={() => setActiveSide(item.conflictId, 'local')}
                        aria-label="Show Device Copy"
                        aria-current={activeSide === 'local' ? 'true' : undefined}
                        className={`h-2 rounded-full transition-all ${
                          activeSide === 'local'
                            ? 'w-5 bg-[#0A1C3F] dark:bg-slate-100'
                            : 'w-2 bg-slate-300 dark:bg-slate-600'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => setActiveSide(item.conflictId, 'remote')}
                        aria-label="Show Cloud Copy"
                        aria-current={activeSide === 'remote' ? 'true' : undefined}
                        className={`h-2 rounded-full transition-all ${
                          activeSide === 'remote'
                            ? 'w-5 bg-[#0D9488]'
                            : 'w-2 bg-slate-300 dark:bg-slate-600'
                        }`}
                      />
                    </div>
                  </div>

                  <div
                    className="overflow-hidden touch-pan-y"
                    onTouchStart={(e) => handleTouchStart(item.conflictId, e)}
                    onTouchEnd={(e) => handleTouchEnd(item.conflictId, e)}
                    onTouchCancel={() => {
                      touchStartRef.current = null;
                    }}
                  >
                    <div
                      className={`w-[200%] flex items-start transition-transform duration-200 ease-out ${
                        activeSide === 'local' ? 'translate-x-0' : '-translate-x-1/2'
                      }`}
                    >
                      <div className="w-1/2 shrink-0 pr-1">
                        {renderVersionPanel('local', { isMobileSlide: true })}
                      </div>
                      <div className="w-1/2 shrink-0 pl-1">
                        {renderVersionPanel('remote', { isMobileSlide: true })}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Wider screens (md+): Both versions side by side */}
                <div className="hidden md:grid md:grid-cols-2 md:gap-3">
                  {renderVersionPanel('local', { isMobileSlide: false })}
                  {renderVersionPanel('remote', { isMobileSlide: false })}
                </div>
              </div>

              {item.resolutionWarning && (
                <p className="text-[0.6875rem] text-amber-800 dark:text-amber-300 font-medium">
                  {item.resolutionWarning}
                </p>
              )}
            </article>
          );
        })}
      </div>

      {/* Confirmation Dialog before applying conflict resolution */}
      {pendingConfirm && (
        <ModalSheet
          open
          onClose={() => {
            if (!resolvingId) setPendingConfirm(null);
          }}
          title={
            pendingConfirm.choice === 'local'
              ? 'Confirm: Save Device Copy'
              : 'Confirm: Save Cloud Copy'
          }
          subtitle={pendingConfirm.inspection.title}
          size="md"
          footer={
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={Boolean(resolvingId)}
                onClick={() => setPendingConfirm(null)}
                className="min-h-[42px] px-5 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F] dark:text-slate-100 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(resolvingId)}
                onClick={() => void handleConfirmResolve()}
                className="min-h-[42px] px-5 rounded-full dp-glass-orange-cta text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {resolvingId && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {pendingConfirm.choice === 'local'
                  ? 'Confirm & Save Device Copy'
                  : 'Confirm & Save Cloud Copy'}
              </button>
            </div>
          }
        >
          <div className="space-y-3 text-xs">
            <div className="p-3.5 rounded-2xl dp-glass-regular border border-slate-200 dark:border-white/15 space-y-1.5">
              <p className="font-bold text-[#0A1C3F] dark:text-slate-100">
                What will happen
              </p>
              <p className="text-slate-700 dark:text-slate-200 leading-relaxed">
                {pendingConfirm.choice === 'local'
                  ? pendingConfirm.inspection.keepLocalConsequence
                  : pendingConfirm.inspection.useRemoteConsequence}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-3 rounded-xl bg-teal-50/80 dark:bg-teal-950/35 border border-teal-200 dark:border-teal-700/50">
                <p className="text-[0.625rem] font-bold uppercase text-teal-800 dark:text-teal-300">
                  Version retained
                </p>
                <p className="font-bold text-[#0A1C3F] dark:text-slate-100 mt-0.5">
                  {pendingConfirm.choice === 'local' ? 'This Device' : 'Cloud Copy'}
                </p>
                <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300">
                  {pendingConfirm.choice === 'local'
                    ? pendingConfirm.inspection.local.versionLabel
                    : pendingConfirm.inspection.remote.versionLabel}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-amber-50/80 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-700/50">
                <p className="text-[0.625rem] font-bold uppercase text-amber-800 dark:text-amber-300">
                  Version replaced
                </p>
                <p className="font-bold text-[#0A1C3F] dark:text-slate-100 mt-0.5">
                  {pendingConfirm.choice === 'local' ? 'Cloud Copy' : 'This Device'}
                </p>
                <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300">
                  {pendingConfirm.choice === 'local'
                    ? pendingConfirm.inspection.remote.versionLabel
                    : pendingConfirm.inspection.local.versionLabel}
                </p>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-white/10 space-y-1">
              <p className="font-bold text-[#0A1C3F] dark:text-slate-100">
                Differences being decided
              </p>
              <ul className="list-disc pl-4 space-y-0.5 text-slate-700 dark:text-slate-200">
                {pendingConfirm.inspection.differences.map((d, idx) => (
                  <li key={idx}>{d}</li>
                ))}
              </ul>
            </div>

            <p className="text-[0.6875rem] text-slate-600 dark:text-slate-400">
              No automatic merging or financial recalculation is performed. The existing conflict resolver applies the exact version you choose.
            </p>
          </div>
        </ModalSheet>
      )}
    </div>
  );
};
