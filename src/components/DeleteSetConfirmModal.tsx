import React, { useEffect } from 'react';
import { AlertTriangle, Trash2, X } from 'lucide-react';

export interface PendingDeleteSetTarget {
  id: string;
  name: string;
  songCount: number;
}

interface DeleteSetConfirmModalProps {
  targetSet: PendingDeleteSetTarget | null;
  onConfirm: () => void;
  onCancel: () => void;
}

function formatCzechSongsAccusative(count: number): string {
  if (count === 1) return '1 skladbu';
  if (count >= 2 && count <= 4) return `${count} skladby`;
  return `${count} skladeb`;
}

export const DeleteSetConfirmModal: React.FC<DeleteSetConfirmModalProps> = ({
  targetSet,
  onConfirm,
  onCancel,
}) => {
  useEffect(() => {
    if (!targetSet) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [targetSet, onCancel]);

  if (!targetSet) return null;

  const { name, songCount } = targetSet;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-4 bg-black/65 dark:bg-black/80 backdrop-blur-xs animate-fadeIn"
      onClick={onCancel}
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-set-modal-title"
    >
      <div
        className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-700/70 shadow-2xl overflow-hidden text-slate-900 dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 bg-rose-50 dark:bg-rose-950/50 border-b border-rose-200 dark:border-rose-800/60 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-rose-100 dark:bg-rose-500/20 border border-rose-300 dark:border-rose-500/40 flex items-center justify-center text-rose-600 dark:text-rose-400 shrink-0">
              <Trash2 className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="delete-set-modal-title"
                className="text-base font-bold text-slate-900 dark:text-white leading-tight"
              >
                Smazat set ze setlistu?
              </h2>
              <p className="text-xs text-rose-700 dark:text-rose-200/80 truncate">
                Potvrzení odstranění setu
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-rose-100 dark:hover:bg-slate-800 transition cursor-pointer shrink-0"
            title="Zavřít (Esc)"
            aria-label="Zavřít"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 space-y-3 text-sm">
          <p className="text-slate-700 dark:text-slate-200 leading-relaxed">
            Opravdu chcete odstranit set{' '}
            <strong className="text-slate-900 dark:text-white">„{name}“</strong> ze setlistu?
          </p>

          {songCount > 0 ? (
            <div className="flex items-start gap-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700/60 px-3 py-2.5 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <span>
                Tento set obsahuje{' '}
                <strong>{formatCzechSongsAccusative(songCount)}</strong>. Smazáním budou ze
                setlistu odebrány, v knihovně repertoáru však zůstanou zachovány.
              </span>
            </div>
          ) : (
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs text-slate-600 dark:text-slate-300">
              Tento set je aktuálně prázdný (0 skladeb).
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
            Ne, ponechat
          </button>

          <button
            type="button"
            onClick={onConfirm}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold shadow-sm transition active:scale-95 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Ano, smazat set</span>
          </button>
        </div>
      </div>
    </div>
  );
};
