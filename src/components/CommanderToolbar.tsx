import React, { useState, useRef, useEffect } from 'react';
import {
  Copy,
  Scissors,
  ArrowUp,
  ArrowDown,
  Trash2,
  Search,
  Filter,
  X,
  CheckSquare,
  SquareX,
  HelpCircle,
  ArrowLeftRight,
  ArrowRight,
  ArrowLeft,
  ArrowUpDown,
  Undo2,
  Redo2,
  Mic,
  Music2,
  Gauge,
  Globe,
  Sparkles,
  Zap,
  AlertTriangle,
  Library,
  Check,
  ListMusic,
  ArrowUpRight,
} from 'lucide-react';
import { RepertoireLibrary, Song, getSongDisplayNumber } from '../types';
import { cleanTitleForPdf } from '../services/exportGenerator';
import { PaneSide } from './SetTabs';
import {
  SongFilterState,
  DEFAULT_SONG_FILTER,
  ENERGY_PRESETS,
  ENERGY_LEVELS,
  TEMPO_OPTIONS,
  DANCEABILITY_OPTIONS,
  LANGUAGE_OPTIONS,
  SaxFilterKey,
  SortOption,
  CategoryFilterKey,
  countActiveFilters,
  isDefaultLibrarySelection,
} from '../utils/songFilters';

export interface GlobalSearchResultItem {
  id: string;
  kind: 'set' | 'library';
  songId: number;
  song?: Song;
  setId?: string;
  setName?: string;
  songPosition?: number;
  libraryName?: string;
  isInActiveLibrary: boolean;
  rank: number;
}

interface CommanderToolbarProps {
  activePane: PaneSide;
  activeSourceLabel: string;
  targetSourceLabel: string;
  isActiveLibrary: boolean;
  selectedCount: number;
  visibleCount: number;
  allVisibleSelected: boolean;
  canCopy: boolean;
  copyDisabledReason?: string;
  canMove: boolean;
  moveDisabledReason?: string;
  canMoveUp: boolean;
  canMoveDown: boolean;
  reorderDisabledReason?: string;
  canRemove: boolean;
  canInspect: boolean;
  unmatchedSelectedSong: Song | null;

  // Undo / Redo (up to 5 steps)
  undoCount: number;
  redoCount: number;
  lastUndoLabel?: string;
  lastRedoLabel?: string;
  onUndo: () => void;
  onRedo: () => void;

  // Actions
  onCopy: () => void;
  onMove: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onRemove: () => void;
  onToggleSelectAll: () => void;
  onClearSelection: () => void;
  onInspectSelected: () => void;
  onPairSelected: (song: Song) => void;
  onSwapPanes: () => void;

  // Search & Filter (for active pane)
  filter: SongFilterState;
  onFilterChange: (updater: (prev: SongFilterState) => SongFilterState) => void;
  onResetFilters: () => void;
  libraryFilterUnassigned: boolean;
  onToggleLibraryUnassigned: (checked: boolean) => void;
  categoryOptions: { key: CategoryFilterKey; label: string; count: number }[];
  singers: string[];

  // Global Search (Lupa + Windows-style results popup)
  searchDraft: string;
  onSearchDraftChange: (value: string) => void;
  submittedSearchQuery: string;
  isSearchPopupOpen: boolean;
  onSubmitGlobalSearch: () => void;
  onClearGlobalSearch: () => void;
  onCloseSearchPopup: () => void;
  globalSearchResults: GlobalSearchResultItem[];
  onSelectSearchResult: (item: GlobalSearchResultItem, openInLibrary?: boolean) => void;
  activeLibraryLabel: string;

  // Multi-select Library Filter
  libraries: RepertoireLibrary[];
  selectedLibraryIds: string[];
  onToggleLibrary: (libraryId: string) => void;
  onSelectOnlyDefaultLibrary: () => void;
  onSelectAllLibraries: () => void;
}

export const CommanderToolbar: React.FC<CommanderToolbarProps> = ({
  activePane,
  activeSourceLabel,
  targetSourceLabel,
  isActiveLibrary,
  selectedCount,
  visibleCount,
  allVisibleSelected,
  canCopy,
  copyDisabledReason,
  canMove,
  moveDisabledReason,
  canMoveUp,
  canMoveDown,
  reorderDisabledReason,
  canRemove,
  canInspect,
  unmatchedSelectedSong,
  undoCount,
  redoCount,
  lastUndoLabel,
  lastRedoLabel,
  onUndo,
  onRedo,
  onCopy,
  onMove,
  onMoveUp,
  onMoveDown,
  onRemove,
  onToggleSelectAll,
  onClearSelection,
  onInspectSelected,
  onPairSelected,
  onSwapPanes,
  filter,
  onFilterChange,
  onResetFilters,
  libraryFilterUnassigned,
  onToggleLibraryUnassigned,
  categoryOptions,
  singers,
  searchDraft,
  onSearchDraftChange,
  submittedSearchQuery,
  isSearchPopupOpen,
  onSubmitGlobalSearch,
  onClearGlobalSearch,
  onCloseSearchPopup,
  globalSearchResults,
  onSelectSearchResult,
  activeLibraryLabel,
  libraries,
  selectedLibraryIds,
  onToggleLibrary,
  onSelectOnlyDefaultLibrary,
  onSelectAllLibraries,
}) => {
  const [isFiltersOpen, setIsFiltersOpen] = useState(false);
  const filtersContainerRef = useRef<HTMLDivElement>(null);

  const hasNonDefaultLibraryFilter =
    libraries.length > 0 && !isDefaultLibrarySelection(selectedLibraryIds);
  const activeFilterCount =
    countActiveFilters(filter, false) +
    (libraryFilterUnassigned ? 1 : 0) +
    (hasNonDefaultLibraryFilter ? 1 : 0);
  const isEnergyFilterActive = filter.energyMin !== null || filter.energyMax !== null;
  const isGoingRight = activePane === 'left';
  const setMatchesCount = globalSearchResults.filter((r) => r.kind === 'set').length;
  const libraryMatchesCount = globalSearchResults.filter((r) => r.kind === 'library').length;

  useEffect(() => {
    if (!isFiltersOpen && !isSearchPopupOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (
        filtersContainerRef.current &&
        !filtersContainerRef.current.contains(e.target as Node)
      ) {
        setIsFiltersOpen(false);
        onCloseSearchPopup();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsFiltersOpen(false);
        onCloseSearchPopup();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isFiltersOpen, isSearchPopupOpen, onCloseSearchPopup]);

  const handleEnergyMinChange = (value: string) => {
    onFilterChange((prev) => {
      if (!value) return { ...prev, energyMin: null };
      const nextMin = Number(value);
      return {
        ...prev,
        energyMin: nextMin,
        energyMax: prev.energyMax !== null && nextMin > prev.energyMax ? nextMin : prev.energyMax,
      };
    });
  };

  const handleEnergyMaxChange = (value: string) => {
    onFilterChange((prev) => {
      if (!value) return { ...prev, energyMax: null };
      const nextMax = Number(value);
      return {
        ...prev,
        energyMax: nextMax,
        energyMin: prev.energyMin !== null && nextMax < prev.energyMin ? nextMax : prev.energyMin,
      };
    });
  };

  const handleEnergyPresetClick = (min: number, max: number) => {
    onFilterChange((prev) => {
      if (prev.energyMin === min && prev.energyMax === max) {
        return { ...prev, energyMin: null, energyMax: null };
      }
      return { ...prev, energyMin: min, energyMax: max };
    });
  };

  return (
    <div
      ref={filtersContainerRef}
      className="relative shrink-0 bg-slate-100/90 dark:bg-slate-900/95 border-b border-slate-200 dark:border-slate-800 px-2.5 sm:px-4 py-1 transition-colors z-20"
    >
      {/* Single Compact Editing Row — guaranteed 1 line on Android tablet landscape & desktop */}
      <div className="max-w-[1600px] mx-auto flex flex-nowrap items-center justify-between gap-1.5 overflow-x-auto horizontal-scroll-row">
        {/* LEFT GROUP: Compact Icon-Only Total Commander Editing Buttons */}
        <div className="flex flex-nowrap items-center gap-1 shrink-0">
          {/* COPY (F5) — Prominent widened button with label & direction arrow */}
          <button
            type="button"
            onClick={onCopy}
            disabled={!canCopy}
            className={`inline-flex items-center justify-center gap-1.5 min-w-[5.5rem] sm:min-w-[7rem] rounded-lg px-3.5 sm:px-4 py-1.5 text-xs font-extrabold tracking-tight transition cursor-pointer active:scale-95 border-2 shrink-0 ${
              canCopy
                ? 'bg-indigo-600 hover:bg-indigo-500 text-white border-indigo-400/80 shadow-sm shadow-indigo-600/35 ring-1 ring-indigo-500/30'
                : 'bg-indigo-50/70 dark:bg-indigo-950/35 text-indigo-400 dark:text-indigo-400/60 border-indigo-200 dark:border-indigo-800/60 opacity-75 cursor-not-allowed'
            }`}
            title={
              canCopy
                ? `Kopírovat vybrané (${selectedCount}) do: ${targetSourceLabel} (F5)`
                : copyDisabledReason || 'Kopírovat vybrané do druhého okna (F5)'
            }
            aria-label="Kopírovat"
          >
            {!isGoingRight && <ArrowLeft className="w-3.5 h-3.5 stroke-[2.5] shrink-0" />}
            <Copy className="w-4 h-4 shrink-0" />
            <span>Kopírovat</span>
            {selectedCount > 0 && canCopy && (
              <span className="rounded bg-white/25 px-1.5 text-[0.625rem] font-mono leading-tight">
                {selectedCount}
              </span>
            )}
            {isGoingRight && <ArrowRight className="w-3.5 h-3.5 stroke-[2.5] shrink-0" />}
          </button>

          {/* MOVE (F6) — Prominent widened button with label & direction arrow */}
          <button
            type="button"
            onClick={onMove}
            disabled={!canMove}
            className={`inline-flex items-center justify-center gap-1.5 min-w-[5.5rem] sm:min-w-[7rem] rounded-lg px-3.5 sm:px-4 py-1.5 text-xs font-extrabold tracking-tight transition cursor-pointer active:scale-95 border-2 shrink-0 ${
              canMove
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-400/80 shadow-sm shadow-emerald-600/35 ring-1 ring-emerald-500/30'
                : 'bg-emerald-50/70 dark:bg-emerald-950/35 text-emerald-500/70 dark:text-emerald-400/60 border-emerald-200 dark:border-emerald-800/60 opacity-75 cursor-not-allowed'
            }`}
            title={
              canMove
                ? `Přesunout vybrané (${selectedCount}) do: ${targetSourceLabel} (F6)`
                : moveDisabledReason || 'Přesunout vybrané do druhého setlistu (F6)'
            }
            aria-label="Přesunout"
          >
            {!isGoingRight && <ArrowLeft className="w-3.5 h-3.5 stroke-[2.5] shrink-0" />}
            <Scissors className="w-4 h-4 shrink-0" />
            <span>Přesunout</span>
            {selectedCount > 0 && canMove && (
              <span className="rounded bg-white/25 px-1.5 text-[0.625rem] font-mono leading-tight">
                {selectedCount}
              </span>
            )}
            {isGoingRight && <ArrowRight className="w-3.5 h-3.5 stroke-[2.5] shrink-0" />}
          </button>

          {/* Reorder Up & Down */}
          <div className="inline-flex items-center rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/90 overflow-hidden shadow-2xs shrink-0">
            <button
              type="button"
              onClick={onMoveUp}
              disabled={!canMoveUp}
              className="p-1.5 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-30 disabled:pointer-events-none transition cursor-pointer border-r border-slate-200 dark:border-slate-700"
              title={
                canMoveUp
                  ? 'Posunout označené nahoru'
                  : reorderDisabledReason || 'Posunout označené nahoru'
              }
              aria-label="Posunout nahoru"
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onMoveDown}
              disabled={!canMoveDown}
              className="p-1.5 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-30 disabled:pointer-events-none transition cursor-pointer"
              title={
                canMoveDown
                  ? 'Posunout označené dolů'
                  : reorderDisabledReason || 'Posunout označené dolů'
              }
              aria-label="Posunout dolů"
            >
              <ArrowDown className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* REMOVE (F8 / Del) — Trash icon ONLY */}
          <button
            type="button"
            onClick={onRemove}
            disabled={!canRemove}
            className={`inline-flex items-center justify-center rounded-lg p-1.5 transition cursor-pointer active:scale-95 border shrink-0 ${
              canRemove
                ? 'bg-rose-50 dark:bg-rose-950/60 hover:bg-rose-600 text-rose-700 dark:text-rose-300 hover:text-white border-rose-300 dark:border-rose-600/60'
                : 'bg-white dark:bg-slate-800/70 text-slate-400 dark:text-slate-500 border-slate-200 dark:border-slate-700/70 opacity-60 cursor-not-allowed'
            }`}
            title={
              canRemove
                ? `Odstranit vybrané (${selectedCount}) ze setlistu (Del / F8)`
                : isActiveLibrary
                ? 'Z Knihovny nelze skladby odstraňovat'
                : 'Odstranit označené skladby ze setu'
            }
            aria-label="Odstranit"
          >
            <Trash2 className="w-3.5 h-3.5 shrink-0" />
          </button>

          <div className="h-4 w-px bg-slate-300 dark:bg-slate-700 mx-0.5 shrink-0" />

          {/* SELECT ALL & DESELECT ALL — Paired compact icon pill */}
          <div className="inline-flex items-center rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/90 overflow-hidden shadow-2xs shrink-0">
            <button
              type="button"
              onClick={onToggleSelectAll}
              disabled={visibleCount === 0 || allVisibleSelected}
              className={`inline-flex items-center gap-1 p-1.5 text-xs font-semibold transition cursor-pointer border-r border-slate-200 dark:border-slate-700 ${
                allVisibleSelected && visibleCount > 0
                  ? 'bg-indigo-50 dark:bg-indigo-950/70 text-indigo-600 dark:text-indigo-300 opacity-75 cursor-default'
                  : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700'
              } disabled:opacity-35 disabled:pointer-events-none`}
              title="Označit vše v aktivním okně (Ctrl+A)"
              aria-label="Označit vše"
            >
              <CheckSquare className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={onClearSelection}
              disabled={selectedCount === 0}
              className={`inline-flex items-center gap-1 p-1.5 text-xs font-semibold transition cursor-pointer ${
                selectedCount > 0
                  ? 'bg-indigo-50/70 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-200 hover:bg-rose-50 dark:hover:bg-rose-950/50 hover:text-rose-600 dark:hover:text-rose-300'
                  : 'text-slate-400 dark:text-slate-500'
              } disabled:opacity-30 disabled:pointer-events-none`}
              title={
                selectedCount > 0
                  ? `Odznačit vše (${selectedCount} vybráno) • Esc`
                  : 'Odznačit vše (Esc)'
              }
              aria-label="Odznačit vše"
            >
              <SquareX className="w-3.5 h-3.5" />
              {selectedCount > 0 && (
                <span className="font-mono text-[0.625rem] font-bold leading-none pr-0.5">
                  {selectedCount}
                </span>
              )}
            </button>
          </div>

          {/* UNDO / REDO (up to 5 steps back & 5 steps forward) */}
          <div className="inline-flex items-center rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/90 overflow-hidden shadow-2xs shrink-0">
            <button
              type="button"
              onClick={onUndo}
              disabled={undoCount === 0}
              className="p-1.5 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-indigo-600 dark:hover:text-indigo-300 disabled:opacity-30 disabled:pointer-events-none transition cursor-pointer border-r border-slate-200 dark:border-slate-700"
              title={
                undoCount > 0
                  ? `Krok zpět: ${lastUndoLabel || 'poslední změna'} (${undoCount}/5) • Ctrl+Z`
                  : 'Žádný krok zpět (Ctrl+Z)'
              }
              aria-label="Krok zpět"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={redoCount === 0}
              className="p-1.5 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-indigo-600 dark:hover:text-indigo-300 disabled:opacity-30 disabled:pointer-events-none transition cursor-pointer"
              title={
                redoCount > 0
                  ? `Krok vpřed: ${lastRedoLabel || 'vrácená změna'} (${redoCount}/5) • Ctrl+Y`
                  : 'Žádný krok vpřed (Ctrl+Y)'
              }
              aria-label="Krok vpřed"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* SONG DETAIL (?) — Question mark icon ONLY */}
          <button
            type="button"
            onClick={onInspectSelected}
            disabled={!canInspect}
            className="inline-flex items-center justify-center rounded-lg p-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/90 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-35 disabled:pointer-events-none transition cursor-pointer shrink-0"
            title={
              canInspect
                ? 'Zobrazit detail a metadata vybrané skladby'
                : 'Označte 1 skladbu pro zobrazení detailu'
            }
            aria-label="Detail skladby"
          >
            <HelpCircle className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400" />
          </button>

          {/* MANUAL PAIR (only shown when selected song is unmatched) */}
          {unmatchedSelectedSong && (
            <button
              type="button"
              onClick={() => onPairSelected(unmatchedSelectedSong)}
              className="inline-flex items-center gap-1 rounded-lg p-1.5 sm:px-2 text-xs font-bold bg-amber-500 hover:bg-amber-400 text-white shadow-xs transition cursor-pointer shrink-0"
              title="Ručně spárovat nenalezenou skladbu s databází"
              aria-label="Spárovat skladbu"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
            </button>
          )}

          {/* SWAP PANES */}
          <button
            type="button"
            onClick={onSwapPanes}
            className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/90 text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition cursor-pointer shrink-0"
            title="Prohodit obsah levého a pravého okna"
            aria-label="Prohodit okna"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* RIGHT GROUP: Search Input + Magnifying Glass Button + Icon-Only Filter Button */}
        <div className="flex flex-nowrap items-center gap-1 flex-1 min-w-[10.5rem] max-w-md justify-end">
          {/* Global Search Form (searches on Lupa click or Enter, without live pane filtering) */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setIsFiltersOpen(false);
              onSubmitGlobalSearch();
            }}
            className="flex items-center gap-1 flex-1 min-w-[8rem]"
          >
            <div className="relative flex-1 min-w-[5.5rem]">
              <input
                type="text"
                value={searchDraft}
                onChange={(e) => onSearchDraftChange(e.target.value)}
                placeholder="Hledat skladbu (bez diakritiky)..."
                aria-label="Hledat skladbu"
                className="w-full pl-2.5 pr-6 py-1 rounded-lg bg-white dark:bg-slate-800/95 border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition"
              />
              {searchDraft && (
                <button
                  type="button"
                  onClick={onClearGlobalSearch}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                  title="Vymazat hledání"
                  aria-label="Vymazat hledání"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white px-2.5 py-1 text-xs font-bold shadow-xs transition active:scale-95 cursor-pointer shrink-0"
              title="Vyhledat ve všech setech a aktivní knihovně (Enter)"
              aria-label="Vyhledat"
            >
              <Search className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Hledat</span>
            </button>
          </form>

          {/* Quick Reset X when filters active & panel closed */}
          {activeFilterCount > 0 && !isFiltersOpen && (
            <button
              type="button"
              onClick={onResetFilters}
              className="rounded-lg p-1.5 text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-700/50 hover:bg-rose-100 dark:hover:bg-rose-950/70 transition cursor-pointer shrink-0"
              title="Zrušit všechny aktivní filtry aktivního okna"
              aria-label="Zrušit filtry"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Filters Toggle — Filter icon ONLY (+ tiny active count pill when > 0) */}
          <button
            type="button"
            onClick={() => {
              onCloseSearchPopup();
              setIsFiltersOpen((prev) => !prev);
            }}
            aria-expanded={isFiltersOpen}
            aria-label="Filtry a řazení"
            className={`relative inline-flex items-center gap-1 rounded-lg p-1.5 text-xs font-semibold transition cursor-pointer border shrink-0 ${
              activeFilterCount > 0 || isFiltersOpen
                ? 'bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-200 border-indigo-400 dark:border-indigo-500/60'
                : 'bg-white dark:bg-slate-800/90 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
            }`}
            title={`Filtry a řazení pro aktivní okno (${activeSourceLabel})`}
          >
            <Filter className="w-3.5 h-3.5" />
            {activeFilterCount > 0 && (
              <span className="rounded-full bg-indigo-600 text-white text-[0.625rem] font-bold px-1 leading-tight">
                {activeFilterCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* WINDOWS-STYLE GLOBAL SEARCH RESULTS POPUP */}
      {isSearchPopupOpen && (
        <div className="max-w-[1600px] mx-auto relative">
          <div className="sm:absolute sm:right-0 mt-2 w-full sm:w-[38rem] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden animate-fadeIn z-50">
            {/* Search Popup Header */}
            <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-white">
                  <Search className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                  <span className="truncate">
                    Výsledky pro „{submittedSearchQuery}“
                  </span>
                </div>
                <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  Nalezeno {globalSearchResults.length} ({setMatchesCount} v setech · {libraryMatchesCount} nevložených) · Aktivní knihovna: {activeLibraryLabel}
                </p>
              </div>
              <button
                type="button"
                onClick={onCloseSearchPopup}
                className="p-1 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-800 transition cursor-pointer shrink-0"
                title="Zavřít výsledky (Esc)"
                aria-label="Zavřít výsledky"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Search Popup Body */}
            <div className="max-h-[60vh] overflow-y-auto divide-y divide-slate-200/75 dark:divide-slate-800/80 overscroll-contain">
              {!submittedSearchQuery ? (
                <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  Napište název nebo číslo skladby a klikněte na tlačítko <strong>Hledat</strong> (nebo stiskněte Enter).
                </div>
              ) : globalSearchResults.length === 0 ? (
                <div className="p-6 text-center space-y-1">
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                    Skladba „{submittedSearchQuery}“ nebyla nalezena.
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Prohledány byly všechny sety projektu a aktivní knihovna ({activeLibraryLabel}).
                  </p>
                </div>
              ) : (
                globalSearchResults.map((item) => {
                  const displayNum = item.song ? getSongDisplayNumber(item.song) : item.songId;
                  const title = item.song
                    ? cleanTitleForPdf(item.song.pdf_title, displayNum)
                    : item.songId < 0
                    ? 'Neznámá skladba'
                    : `Skladba #${item.songId}`;
                  const isSet = item.kind === 'set';

                  return (
                    <div
                      key={item.id}
                      onClick={() => onSelectSearchResult(item, false)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectSearchResult(item, false);
                        }
                      }}
                      className="flex items-center gap-2 px-3 py-2 hover:bg-indigo-50/80 dark:hover:bg-indigo-950/50 transition cursor-pointer group"
                    >
                      {/* Colored Song Pill */}
                      <div
                        className="flex-1 min-w-0 rounded px-2 py-1 border border-black/15 flex items-center justify-between gap-2 shadow-2xs"
                        style={{
                          backgroundColor: item.song?.isUnmatched
                            ? '#fef3c7'
                            : item.song?.bgColor || '#ffffff',
                          color: item.song?.isUnmatched
                            ? '#78350f'
                            : item.song?.textColor || '#000000',
                        }}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-mono font-bold text-[0.6875rem] shrink-0 opacity-75">
                            {displayNum < 0 ? '?' : `#${displayNum}`}
                          </span>
                          <span className="font-bold text-xs truncate">{title}</span>
                        </div>
                        {item.song?.pepeto?.singer &&
                          item.song.pepeto.singer !== 'Běžně se nehraje / Neurčeno' && (
                            <span
                              className="text-[0.625rem] font-bold px-1.5 py-0.5 rounded shrink-0 hidden sm:inline"
                              style={{
                                backgroundColor: 'rgba(0,0,0,0.1)',
                                color: item.song.textColor || '#000000',
                              }}
                            >
                              {item.song.pepeto.singer}
                            </span>
                          )}
                      </div>

                      {/* Location Badge */}
                      <div className="flex items-center gap-1 shrink-0">
                        {isSet ? (
                          <span className="inline-flex items-center gap-1 rounded-md bg-indigo-100 dark:bg-indigo-950/80 border border-indigo-300 dark:border-indigo-700/70 text-indigo-800 dark:text-indigo-200 px-2 py-1 text-[0.6875rem] font-bold">
                            <ListMusic className="w-3 h-3 shrink-0" />
                            <span>
                              Set {item.setName} · {item.songPosition}.
                            </span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 px-2 py-1 text-[0.6875rem] font-semibold max-w-[11rem] truncate">
                            <Library className="w-3 h-3 shrink-0 text-slate-500" />
                            <span className="truncate">
                              Nevloženo{item.libraryName ? ` · ${item.libraryName}` : ''}
                            </span>
                          </span>
                        )}

                        {isSet && item.isInActiveLibrary && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectSearchResult(item, true);
                            }}
                            className="inline-flex items-center gap-0.5 rounded-md bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 px-1.5 py-1 text-[0.625rem] font-semibold transition cursor-pointer"
                            title={`Otevřít v aktivní knihovně (${activeLibraryLabel})`}
                          >
                            <Library className="w-3 h-3" />
                            <ArrowUpRight className="w-2.5 h-2.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* FLOATING UNIFIED INTELLIGENT FILTERS & SORTING PANEL */}
      {isFiltersOpen && (
        <div className="max-w-[1600px] mx-auto relative">
          <div className="mt-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-3 sm:p-4 space-y-3 shadow-2xl max-h-[65vh] overflow-y-auto overscroll-contain animate-fadeIn">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Filtry a řazení
                </span>
                <span
                  className={`rounded-md border px-2 py-0.5 text-[0.6875rem] font-bold ${
                    activePane === 'left'
                      ? 'bg-blue-100 dark:bg-blue-950/80 border-blue-200 dark:border-blue-700/60 text-blue-700 dark:text-blue-200'
                      : 'bg-emerald-100 dark:bg-emerald-950/80 border-emerald-200 dark:border-emerald-700/60 text-emerald-700 dark:text-emerald-200'
                  }`}
                >
                  {activePane === 'left' ? 'Levé okno' : 'Pravé okno'}: {activeSourceLabel}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={onResetFilters}
                    className="text-xs font-semibold text-rose-600 dark:text-rose-400 hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                    <span>Zrušit vše ({activeFilterCount})</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setIsFiltersOpen(false)}
                  className="p-1 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
                  title="Zavřít filtry"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* 0. Knihovny repertoáru (Multi-select; výchozí je Pepeto komplet setlist synchronizovaný s Excelem) */}
            <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
                  <Library className="w-3.5 h-3.5 text-indigo-500" />
                  <span>Knihovny repertoáru</span>
                  <span className="text-[0.6875rem] font-normal text-slate-500 dark:text-slate-400">
                    (lze zapnout jednu i více najednou)
                  </span>
                </span>
                {libraries.length > 1 && (
                  <div className="flex items-center gap-2 text-[0.6875rem]">
                    {hasNonDefaultLibraryFilter && (
                      <button
                        type="button"
                        onClick={onSelectOnlyDefaultLibrary}
                        className="font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                      >
                        Jen Pepeto (XLSX)
                      </button>
                    )}
                    {selectedLibraryIds.length < libraries.length && (
                      <button
                        type="button"
                        onClick={onSelectAllLibraries}
                        className="font-semibold text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                      >
                        Vybrat vše ({libraries.length})
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5">
                {libraries.map((lib) => {
                  const isChecked = selectedLibraryIds.includes(lib.id);
                  const isLastChecked = isChecked && selectedLibraryIds.length === 1;
                  return (
                    <button
                      key={lib.id}
                      type="button"
                      onClick={() => onToggleLibrary(lib.id)}
                      aria-pressed={isChecked}
                      title={
                        isLastChecked
                          ? 'Alespoň jedna knihovna musí zůstat vybraná'
                          : lib.usesXlsxSync
                          ? `${lib.name} — synchronizováno s ${lib.xlsxFileName || 'Seznam not Pepeta komplet.xlsx'}`
                          : `${lib.name} — samostatný MSS soubor (${lib.sourceFileName}) bez Excelu`
                      }
                      className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold border transition cursor-pointer ${
                        isChecked
                          ? 'bg-indigo-600 border-indigo-500 text-white shadow-xs'
                          : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      <span
                        className={`w-3.5 h-3.5 rounded flex items-center justify-center border shrink-0 ${
                          isChecked
                            ? 'bg-white text-indigo-700 border-white'
                            : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        {isChecked && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                      </span>
                      <span className="truncate max-w-[13rem]">{lib.name}</span>
                      <span className={isChecked ? 'text-indigo-100 font-mono' : 'text-slate-500 dark:text-slate-400 font-mono'}>
                        ({lib.songs.length})
                      </span>
                      <span
                        className={`rounded px-1 py-0.2 text-[0.5625rem] font-extrabold uppercase tracking-wider shrink-0 ${
                          lib.usesXlsxSync
                            ? isChecked
                              ? 'bg-emerald-400 text-slate-950'
                              : 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700'
                            : isChecked
                            ? 'bg-indigo-800 text-indigo-100'
                            : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {lib.usesXlsxSync ? 'XLSX' : 'MSS'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 1. Kategorie & typ */}
            <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 space-y-1.5">
              <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Kategorie &amp; typ
              </div>
              <div className="flex flex-wrap gap-1.5">
                {categoryOptions.map((opt) => {
                  const isActive = filter.selectedCategory === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() =>
                        onFilterChange((prev) => ({ ...prev, selectedCategory: opt.key }))
                      }
                      className={`rounded-lg px-2 py-1 text-xs font-semibold transition cursor-pointer ${
                        isActive
                          ? 'bg-indigo-600 text-white shadow-xs'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      {opt.label} ({opt.count})
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 2. Rychlé přepínače & Řazení */}
            <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="space-y-1.5">
                <label className="flex items-center gap-2 cursor-pointer select-none group">
                  <input
                    type="checkbox"
                    checked={libraryFilterUnassigned}
                    onChange={(e) => onToggleLibraryUnassigned(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                  />
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition">
                    Pouze nepoužité v setech{' '}
                    <span className="text-[0.6875rem] font-normal text-slate-500 dark:text-slate-400">
                      (jen knihovna)
                    </span>
                  </span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer select-none group">
                  <input
                    type="checkbox"
                    checked={filter.onlyCommonlyPlayed}
                    onChange={(e) =>
                      onFilterChange((prev) => ({
                        ...prev,
                        onlyCommonlyPlayed: e.target.checked,
                      }))
                    }
                    className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                  />
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition">
                    Pouze běžně hrané
                  </span>
                </label>
              </div>

              {/* Řazení */}
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="tcSortSelect"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-slate-800 dark:text-slate-200"
                >
                  <ArrowUpDown className="w-3.5 h-3.5 text-indigo-500" />
                  <span>Řazení skladeb</span>
                </label>
                <select
                  id="tcSortSelect"
                  value={filter.sortBy}
                  onChange={(e) =>
                    onFilterChange((prev) => ({
                      ...prev,
                      sortBy: e.target.value as SortOption,
                    }))
                  }
                  className="rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
                >
                  <option value="default">
                    {isActiveLibrary ? 'Výchozí (#ID)' : 'Pořadí v setlistu'}
                  </option>
                  <option value="title_asc">Název (A–Z)</option>
                  <option value="energy_desc">Energie (nejvyšší → nejnižší)</option>
                  <option value="energy_asc">Energie (nejnižší → nejvyšší)</option>
                  <option value="bpm_desc">Tempo BPM (nejrychlejší → nejpomalejší)</option>
                  <option value="bpm_asc">Tempo BPM (nejpomalejší → nejrychlejší)</option>
                </select>
              </div>

              {/* Zpěvák */}
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="tcSingerSelect"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-slate-800 dark:text-slate-200"
                >
                  <Mic className="w-3.5 h-3.5 text-indigo-500" />
                  <span>Zpěvák</span>
                </label>
                <select
                  id="tcSingerSelect"
                  value={filter.selectedSinger}
                  onChange={(e) =>
                    onFilterChange((prev) => ({ ...prev, selectedSinger: e.target.value }))
                  }
                  className="w-full rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
                >
                  <option value="all">Všichni zpěváci</option>
                  {singers.map((singer) => (
                    <option key={singer} value={singer}>
                      {singer}
                    </option>
                  ))}
                </select>
              </div>

              {/* Saxofon */}
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="tcSaxSelect"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-slate-800 dark:text-slate-200"
                >
                  <Music2 className="w-3.5 h-3.5 text-rose-500" />
                  <span>Saxofon</span>
                </label>
                <select
                  id="tcSaxSelect"
                  value={filter.selectedSax}
                  onChange={(e) =>
                    onFilterChange((prev) => ({
                      ...prev,
                      selectedSax: e.target.value as SaxFilterKey,
                    }))
                  }
                  className="w-full rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
                >
                  <option value="all">Vše (se saxem i bez)</option>
                  <option value="ALT Sax">ALT Sax</option>
                  <option value="TENOR Sax">TENOR Sax</option>
                  <option value="none">Bez saxofonu</option>
                </select>
              </div>
            </div>

            {/* 3. Tempo, Tanečnost, Jazyk */}
            <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 grid grid-cols-1 lg:grid-cols-3 gap-2.5">
              <div className="flex flex-wrap items-center gap-1">
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-800 dark:text-slate-200 mr-1">
                  <Gauge className="w-3.5 h-3.5 text-sky-500" />
                  <span>Tempo:</span>
                </span>
                {TEMPO_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() =>
                      onFilterChange((prev) => ({ ...prev, selectedTempo: opt.value }))
                    }
                    className={`rounded-lg px-2 py-0.5 text-xs font-semibold transition cursor-pointer ${
                      filter.selectedTempo === opt.value
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-800 dark:text-slate-200 mr-1">
                  <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
                  <span>Tanečnost:</span>
                </span>
                {DANCEABILITY_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() =>
                      onFilterChange((prev) => ({ ...prev, selectedDanceability: opt.value }))
                    }
                    className={`rounded-lg px-2 py-0.5 text-xs font-semibold transition cursor-pointer ${
                      filter.selectedDanceability === opt.value
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-800 dark:text-slate-200 mr-1">
                  <Globe className="w-3.5 h-3.5 text-violet-500" />
                  <span>Jazyk:</span>
                </span>
                {LANGUAGE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() =>
                      onFilterChange((prev) => ({ ...prev, selectedLanguage: opt.value }))
                    }
                    className={`rounded-lg px-2 py-0.5 text-xs font-semibold transition cursor-pointer ${
                      filter.selectedLanguage === opt.value
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 4. Energie (1–10) */}
            <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-800 dark:text-slate-200 mr-1">
                  <Zap className="w-3.5 h-3.5 text-amber-500" />
                  <span>Energie (1–10):</span>
                </span>

                <button
                  type="button"
                  onClick={() =>
                    onFilterChange((prev) => ({ ...prev, energyMin: null, energyMax: null }))
                  }
                  className={`rounded-lg px-2 py-1 text-xs font-semibold transition cursor-pointer ${
                    !isEnergyFilterActive
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  Vše
                </button>

                {ENERGY_PRESETS.map((preset) => {
                  const isActive =
                    filter.energyMin === preset.min && filter.energyMax === preset.max;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => handleEnergyPresetClick(preset.min, preset.max)}
                      className={`rounded-lg px-2 py-1 text-xs font-semibold transition cursor-pointer ${
                        isActive
                          ? preset.activeClass
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}

                <div className="flex items-center gap-1 ml-auto">
                  <select
                    aria-label="Minimální energie"
                    value={filter.energyMin ?? ''}
                    onChange={(e) => handleEnergyMinChange(e.target.value)}
                    className="rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium px-1.5 py-1 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
                  >
                    <option value="">Od</option>
                    {ENERGY_LEVELS.map((lvl) => (
                      <option key={lvl} value={lvl}>
                        {lvl}
                      </option>
                    ))}
                  </select>
                  <span className="text-slate-400">–</span>
                  <select
                    aria-label="Maximální energie"
                    value={filter.energyMax ?? ''}
                    onChange={(e) => handleEnergyMaxChange(e.target.value)}
                    className="rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium px-1.5 py-1 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
                  >
                    <option value="">Do</option>
                    {ENERGY_LEVELS.map((lvl) => (
                      <option key={lvl} value={lvl}>
                        {lvl}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export { DEFAULT_SONG_FILTER };
