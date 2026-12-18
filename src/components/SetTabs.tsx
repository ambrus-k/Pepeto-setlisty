import React from 'react';
import { Plus, X } from 'lucide-react';
import { SetlistGroup } from '../types';

export type PaneSide = 'left' | 'right';

interface SetTabsProps {
  sets: SetlistGroup[];
  leftSourceId: string;
  rightSourceId: string;
  activePane: PaneSide;
  onSelectSet: (id: string) => void;
  onAddSet: () => void;
  onDeleteSet: (id: string) => void;
}

export const SetTabs: React.FC<SetTabsProps> = ({
  sets,
  leftSourceId,
  rightSourceId,
  activePane,
  onSelectSet,
  onAddSet,
  onDeleteSet,
}) => {
  const canCloseAnySet = sets.length > 1;

  return (
    <div className="shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-2.5 sm:px-4 py-1 transition-colors">
      <div className="max-w-[1600px] mx-auto flex flex-nowrap items-center gap-1.5 overflow-x-auto horizontal-scroll-row whitespace-nowrap py-0.5">
        {/* All sets rendered in exact user-defined order */}
        {sets.map((set) => {
          const inLeft = leftSourceId === set.id;
          const inRight = rightSourceId === set.id;
          const isLeftActiveTab = inLeft && activePane === 'left';
          const isRightActiveTab = inRight && activePane === 'right';
          const isActive = isLeftActiveTab || isRightActiveTab;
          const isInactiveLeft = !isActive && inLeft;
          const isInactiveRight = !isActive && inRight;
          const isInBothPanes = inLeft && inRight;

          const songCount = set.songIds.length;
          const customColor = set.color;
          const isLidovky = set.name.toLowerCase().includes('lidovk');
          const effectiveColor = customColor || (isLidovky ? '#fef08a' : undefined);
          const showCloseBtn = canCloseAnySet;

          const tabClass = isLeftActiveTab
            ? `bg-blue-600 border-blue-500 text-white shadow-sm font-bold shadow-blue-600/25${
                isInBothPanes ? ' ring-2 ring-emerald-400' : ''
              }`
            : isRightActiveTab
            ? `bg-emerald-600 border-emerald-500 text-white shadow-sm font-bold shadow-emerald-600/25${
                isInBothPanes ? ' ring-2 ring-blue-400' : ''
              }`
            : isInactiveLeft
            ? 'bg-blue-50/90 dark:bg-blue-950/60 border-blue-300 dark:border-blue-600 text-blue-800 dark:text-blue-200 hover:bg-blue-100 dark:hover:bg-blue-900/60'
            : isInactiveRight
            ? 'bg-emerald-50/90 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-600 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/60'
            : isLidovky
            ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-500/40 text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/50'
            : 'bg-slate-100 dark:bg-slate-800/90 border-slate-300 dark:border-slate-700/80 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700/90 hover:text-slate-900 dark:hover:text-white';

          const countClass = isLeftActiveTab
            ? 'bg-blue-800/90 text-blue-100'
            : isRightActiveTab
            ? 'bg-emerald-800/90 text-emerald-100'
            : isInactiveLeft
            ? 'bg-blue-200/80 dark:bg-blue-900/80 text-blue-800 dark:text-blue-200'
            : isInactiveRight
            ? 'bg-emerald-200/80 dark:bg-emerald-900/80 text-emerald-800 dark:text-emerald-200'
            : 'bg-slate-200 dark:bg-slate-900/80 text-slate-600 dark:text-slate-400 group-hover:text-slate-900 dark:group-hover:text-slate-200';

          const closeBtnClass = isLeftActiveTab
            ? 'text-blue-100 hover:text-white hover:bg-blue-700'
            : isRightActiveTab
            ? 'text-emerald-100 hover:text-white hover:bg-emerald-700'
            : isInactiveLeft
            ? 'text-blue-600/80 dark:text-blue-300/80 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-blue-200/60 dark:hover:bg-blue-900'
            : isInactiveRight
            ? 'text-emerald-600/80 dark:text-emerald-300/80 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-emerald-200/60 dark:hover:bg-emerald-900'
            : 'text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-300/70 dark:hover:bg-slate-700';

          return (
            <div
              key={set.id}
              onClick={() => onSelectSet(set.id)}
              onMouseDown={(e) => {
                if (e.button === 1 && showCloseBtn) {
                  e.preventDefault();
                }
              }}
              onAuxClick={(e) => {
                if (e.button === 1 && showCloseBtn) {
                  e.preventDefault();
                  onDeleteSet(set.id);
                }
              }}
              style={
                !inLeft && !inRight && effectiveColor
                  ? { borderColor: `${effectiveColor}99` }
                  : undefined
              }
              className={`group inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition cursor-pointer select-none border shrink-0 ${tabClass}`}
              title={`${set.name} (${songCount} skladeb)\n• Kliknutím otevřete v aktivním (${
                activePane === 'left' ? 'levém modrém' : 'pravém zeleném'
              }) okně`}
            >
              {effectiveColor && (
                <span
                  className={`w-2 h-2 rounded-full border shrink-0 ${
                    isActive ? 'border-white/70' : 'border-black/25'
                  }`}
                  style={{ backgroundColor: effectiveColor }}
                />
              )}

              <span className="truncate max-w-[9rem]">{set.name}</span>

              <span
                className={`rounded-md px-1 py-0.2 text-[0.625rem] font-mono font-bold leading-tight ${countClass}`}
              >
                {songCount}
              </span>

              {showCloseBtn && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteSet(set.id);
                  }}
                  className={`-mr-1 ml-0.5 p-0.5 rounded transition cursor-pointer ${closeBtnClass}`}
                  title={`Odstranit set ${set.name}`}
                  aria-label={`Odstranit set ${set.name}`}
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          );
        })}

        {/* [+ Přidat list] button */}
        <button
          type="button"
          onClick={onAddSet}
          className="inline-flex items-center gap-1 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 hover:border-indigo-500 bg-slate-50 dark:bg-slate-800/40 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 px-2 py-1 text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-300 transition cursor-pointer shrink-0"
          title="Přidat další list do setlistu"
        >
          <Plus className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
          <span>Přidat list</span>
        </button>
      </div>
    </div>
  );
};
