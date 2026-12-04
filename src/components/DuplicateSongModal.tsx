import React, { useEffect } from 'react';
import { AlertTriangle, Check, Plus, X } from 'lucide-react';
import { DuplicateConflictItem } from '../utils/setlistHelpers';

export interface PendingDuplicateConfirmation {
  actionType: 'copy' | 'move' | 'add_from_detail' | 'pair';
  targetSetName: string;
  conflicts: DuplicateConflictItem[];
  totalRequestedCount: number;
  uniqueCount: number;
  onConfirmAll: () => void;
  onConfirmUniqueOnly?: () => void;
}

interface DuplicateSongModalProps {
  confirmation: PendingDuplicateConfirmation | null;
  onCancel: () => void;
}

export const DuplicateSongModal: React.FC<DuplicateSongModalProps> = ({
  confirmation,
  onCancel,
}) => {
  useEffect(() => {
    if (!confirmation) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [confirmation, onCancel]);

  if (!confirmation) return null;

  const {
    actionType,
    targetSetName,
    conflicts,
    totalRequestedCount,
    uniqueCount,
    onConfirmAll,
    onConfirmUniqueOnly,
  } = confirmation;

  const isSingleConflictOnly = conflicts.length === 1 && uniqueCount === 0;
  const singleConflict = conflicts[0];

  const renderSingleQuestion = () => {
    if (actionType === 'pair') {
      return `Chcete ji přesto spárovat a vložit do setlistu „${targetSetName}“?`;
    }
    return `Chcete ji přesto vložit do setlistu „${targetSetName}“?`;
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/65 dark:bg-black/80 backdrop-blur-xs animate-fadeIn"
      onClick={onCancel}
      role="dialog"
      aria-modal="true"
      aria-labelledby="duplicate-song-modal-title"
    >
      <div
        className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700/70 shadow-2xl overflow-hidden text-slate-900 dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-800/60 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-100 dark:bg-amber-500/20 border border-amber-300 dark:border-amber-500/40 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="duplicate-song-modal-title"
                className="text-base font-bold text-slate-900 dark:text-white leading-tight"
              >
                {isSingleConflictOnly
                  ? 'Skladba již existuje v playlistu'
                  : `Duplicitní skladby v playlistu (${conflicts.length} z ${totalRequestedCount})`}
              </h2>
              <p className="text-xs text-amber-800 dark:text-amber-200/80 truncate">
                Kontrola duplicit napříč všemi setlisty
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-amber-100 dark:hover:bg-slate-800 transition cursor-pointer shrink-0"
            title="Zavřít (Esc)"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 space-y-3 text-sm">
          {isSingleConflictOnly && singleConflict ? (
            <div className="space-y-3">
              <div className="rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 p-3">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950/80 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-700/60 shrink-0">
                    {singleConflict.songNumberLabel}
                  </span>
                  <span className="font-bold text-slate-900 dark:text-white break-words">
                    {singleConflict.songTitle}
                  </span>
                </div>
              </div>

              <p className="text-slate-700 dark:text-slate-200 leading-relaxed">
                {singleConflict.existingSetNames.length === 1 ? (
                  <>
                    Skladba již existuje v setlistu{' '}
                    <strong className="text-amber-700 dark:text-amber-300">
                      „{singleConflict.existingSetNames[0]}“
                    </strong>
                    .
                  </>
                ) : (
                  <>
                    Skladba již existuje v setlistech{' '}
                    <strong className="text-amber-700 dark:text-amber-300">
                      „{singleConflict.existingSetNames.join('“, „')}“
                    </strong>
                    .
                  </>
                )}
              </p>

              <p className="font-semibold text-slate-900 dark:text-white">
                {renderSingleQuestion()}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-200">
                Následující skladby už jsou zařazené v některém ze setlistů:
              </p>

              <div className="max-h-60 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 divide-y divide-slate-200 dark:divide-slate-800 bg-slate-50/70 dark:bg-slate-800/50">
                {conflicts.map((item) => (
                  <div
                    key={item.songId}
                    className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono font-bold text-indigo-600 dark:text-indigo-300 shrink-0">
                        {item.songNumberLabel}
                      </span>
                      <span className="font-semibold text-slate-900 dark:text-white truncate">
                        {item.songTitle}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 flex-wrap justify-end shrink-0">
                      {item.existingSetNames.map((setName) => (
                        <span
                          key={setName}
                          className="rounded-md bg-amber-100 dark:bg-amber-950/80 border border-amber-300 dark:border-amber-700/70 text-amber-800 dark:text-amber-200 px-1.5 py-0.5 text-[0.6875rem] font-bold"
                        >
                          Setlist: {setName}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              {uniqueCount > 0 && (
                <div className="rounded-lg bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 px-3 py-2 text-xs text-indigo-800 dark:text-indigo-200 font-medium">
                  Zbývajících <strong>{uniqueCount}</strong> skladeb v playlistu zatím není.
                </div>
              )}

              <p className="font-semibold text-slate-900 dark:text-white text-xs sm:text-sm">
                Chcete přesto vložit do setlistu „{targetSetName}“?
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-5 py-3 bg-slate-50 dark:bg-slate-950/80 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold transition cursor-pointer"
          >
            Ne, nevkládat
          </button>

          {uniqueCount > 0 && onConfirmUniqueOnly && (
            <button
              type="button"
              onClick={onConfirmUniqueOnly}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-xs transition active:scale-95 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Vložit jen nové ({uniqueCount})</span>
            </button>
          )}

          <button
            type="button"
            onClick={onConfirmAll}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shadow-sm transition active:scale-95 cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            <span>
              {uniqueCount > 0
                ? `Ano, přesto vložit vše (${totalRequestedCount})`
                : 'Ano, přesto vložit'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
