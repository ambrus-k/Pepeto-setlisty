import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Song, SetlistGroup, EventProject, RepertoireLibrary, PRIMARY_PEPETO_LIBRARY_ID, getSongDisplayNumber } from './types';
import { storage } from './services/storage';
import {
  cleanTitleForPdf,
  generateMssXml,
  generatePdf,
  downloadFile,
  generateOsaPdf,
  buildOsaSongRows,
  buildOsaFileBaseName,
  OsaSongRow,
} from './services/exportGenerator';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { useAuth } from './context/AuthContext';
import { LoginScreen } from './components/LoginScreen';
import { Header } from './components/Header';
import { SetTabs, PaneSide } from './components/SetTabs';
import { CommanderToolbar, GlobalSearchResultItem } from './components/CommanderToolbar';
import { CommanderPane, PaneDisplayRow } from './components/CommanderPane';
import { ExportModal, ExportProgressState } from './components/ExportModal';
import { OsaExportModal, OsaDriveStatus } from './components/OsaExportModal';
import { AdminPanelModal } from './components/AdminPanelModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import { ToastProvider, useToast } from './components/Toast';
import { ImportModal } from './components/ImportModal';
import { ManualPairModal } from './components/ManualPairModal';
import { DisplaySettingsModal } from './components/DisplaySettingsModal';
import { SongDetailModal } from './components/SongDetailModal';
import { SetlistManagerModal } from './components/SetlistManagerModal';
import {
  DuplicateSongModal,
  PendingDuplicateConfirmation,
} from './components/DuplicateSongModal';
import { DeleteSetConfirmModal } from './components/DeleteSetConfirmModal';
import { importMssText, importXlsxBuffer, ImportResult } from './services/importSetlist';
import {
  createDefaultSets,
  findDuplicateSongConflicts,
  getNextSetName,
  isTrailingSpecialSet,
  renumberSets,
} from './utils/setlistHelpers';
import {
  enrichSongsWithDatabase,
  enrichStandaloneLibrarySongs,
  getBundledDatabaseSongs,
} from './services/songEnricher';
import {
  SongFilterState,
  DEFAULT_SONG_FILTER,
  buildCategoryOptions,
  extractSingers,
  hasAnySearchOrFilter,
  matchesSongFilter,
  matchesSongSearchQuery,
  normalizeSearchText,
  compareSongsBySort,
} from './utils/songFilters';
import { composeEventFileBaseName, resolveEventYear } from './utils/eventMetadata';

const MAX_HISTORY_STEPS = 5;

interface HistorySnapshot {
  eventName: string;
  eventDate: string;
  sets: SetlistGroup[];
  label: string;
}

function cloneSets(sets: SetlistGroup[]): SetlistGroup[] {
  return sets.map((s) => ({ ...s, songIds: [...s.songIds] }));
}

const DEFAULT_EXPORT_PROGRESS: ExportProgressState = {
  progress: 0,
  stepId: 'init',
  stepLabel: 'Připraveno',
  steps: [
    { id: 'prep', title: '1. Příprava dat listů a skladeb', desc: 'Kontrola pořadí, názvů a barevného kódování', status: 'pending' },
    { id: 'pdf', title: '2. Generování PDF archu', desc: 'Renderování tabulek, fontů a saxofonových tagů', status: 'pending' },
    { id: 'mss', title: '3. Tvorba MobileSheets XML', desc: 'Sestavení .mss struktury se SongId a názvy', status: 'pending' },
    { id: 'drive_auth', title: '4. Spojení s Google Cloud', desc: 'Autorizace a lokalizace exportní složky kapely', status: 'pending' },
    { id: 'drive_upload', title: '5. Synchronizace na Disk', desc: 'Zápis a uložení souborů na Google Disk', status: 'pending' },
  ],
  logs: [],
};

function formatCzechSongCount(count: number): string {
  if (count === 1) return '1 skladba';
  if (count >= 2 && count <= 4) return `${count} skladby`;
  return `${count} skladeb`;
}

function buildPaneData(
  sourceId: string,
  filter: SongFilterState,
  songs: Song[],
  sets: SetlistGroup[],
  songsMap: Map<number, Song>,
  assignedSongIds: Map<number, string>,
  libraryLabel: string = 'Knihovna skladeb'
): {
  isLibrary: boolean;
  setGroup?: SetlistGroup;
  sourceLabel: string;
  totalCount: number;
  rows: PaneDisplayRow[];
  hasFilter: boolean;
} {
  const isLibrary = sourceId === 'library';
  const hasFilter = hasAnySearchOrFilter(filter, isLibrary);

  if (isLibrary) {
    const matched = songs.filter((song) =>
      matchesSongFilter(song, song.id, filter, assignedSongIds, true)
    );
    const ordered =
      filter.sortBy === 'default'
        ? matched
        : [...matched].sort((a, b) => compareSongsBySort(a, a.id, b, b.id, filter.sortBy));

    return {
      isLibrary: true,
      sourceLabel: libraryLabel,
      totalCount: songs.length,
      rows: ordered.map((song) => ({
        rowKey: song.id,
        songId: song.id,
        song,
      })),
      hasFilter,
    };
  }

  const setGroup = sets.find((s) => s.id === sourceId) || sets[0] || { id: 'set-1', name: '01', songIds: [] };
  const entries: PaneDisplayRow[] = setGroup.songIds.map((songId, originalIndex) => ({
    rowKey: originalIndex,
    songId,
    song: songsMap.get(songId),
    originalIndex,
  }));

  const matched = hasFilter
    ? entries.filter((entry) =>
        matchesSongFilter(entry.song, entry.songId, filter, assignedSongIds, false)
      )
    : entries;

  const ordered =
    filter.sortBy === 'default'
      ? matched
      : [...matched].sort((a, b) =>
          compareSongsBySort(a.song, a.songId, b.song, b.songId, filter.sortBy)
        );

  return {
    isLibrary: false,
    setGroup,
    sourceLabel: setGroup.name,
    totalCount: setGroup.songIds.length,
    rows: ordered,
    hasFilter,
  };
}

function SetlistStudio() {
  const isOnline = useOnlineStatus();
  const { role, token, login, logout } = useAuth();
  const { showSuccess, showError, showWarning } = useToast();

  const buildExportHeaders = useCallback(
    (overrideToken?: string): Record<string, string> => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      const effectiveToken = overrideToken || token;
      if (effectiveToken) {
        headers.Authorization = `Bearer ${effectiveToken}`;
      }
      return headers;
    },
    [token]
  );

  // Instant synchronous hydration from localStorage mirror (survives Android pull-to-refresh without race condition)
  const initialSyncProjectRef = useRef<EventProject | null | undefined>(undefined);
  if (initialSyncProjectRef.current === undefined) {
    initialSyncProjectRef.current = storage.getCurrentProjectSync();
  }
  const initialUiRef = useRef(storage.getWorkspaceUiSync());

  // App State - loaded libraries, selected library filter IDs (default Pepeto synced with Excel), event metadata & sets
  const [libraries, setLibraries] = useState<RepertoireLibrary[]>([]);
  const [selectedLibraryIds, setSelectedLibraryIds] = useState<string[]>(
    () => storage.getSelectedLibraryIdsSync() || [PRIMARY_PEPETO_LIBRARY_ID]
  );
  const [eventName, setEventName] = useState<string>(
    () => initialSyncProjectRef.current?.eventName ?? ''
  );
  const [eventDate, setEventDate] = useState<string>(
    () => initialSyncProjectRef.current?.eventDate ?? ''
  );
  const [sets, setSets] = useState<SetlistGroup[]>(() =>
    initialSyncProjectRef.current?.sets && initialSyncProjectRef.current.sets.length > 0
      ? renumberSets(initialSyncProjectRef.current.sets)
      : createDefaultSets(true)
  );

  // Effective selected library IDs intersected with currently loaded libraries (defaulting to Pepeto)
  const effectiveSelectedLibraryIds = useMemo<string[]>(() => {
    if (libraries.length === 0) return selectedLibraryIds;
    const validSet = new Set(libraries.map((l) => l.id));
    const filtered = selectedLibraryIds.filter((id) => validSet.has(id));
    if (filtered.length > 0) return filtered;
    const defaultLib =
      libraries.find((l) => l.id === PRIMARY_PEPETO_LIBRARY_ID) || libraries[0];
    return defaultLib ? [defaultLib.id] : [];
  }, [libraries, selectedLibraryIds]);

  const selectedLibraries = useMemo<RepertoireLibrary[]>(() => {
    const selectedSet = new Set(effectiveSelectedLibraryIds);
    return libraries.filter((l) => selectedSet.has(l.id));
  }, [libraries, effectiveSelectedLibraryIds]);

  const filteredLibrarySongs = useMemo<Song[]>(() => {
    return selectedLibraries.flatMap((lib) => lib.songs);
  }, [selectedLibraries]);

  const allLibrarySongs = useMemo<Song[]>(() => {
    return libraries.flatMap((lib) => lib.songs);
  }, [libraries]);

  const libraryOptionLabel = useMemo<string>(() => {
    if (selectedLibraries.length === 0) return 'Pepeto komplet setlist';
    if (selectedLibraries.length === 1) return selectedLibraries[0].name;
    if (selectedLibraries.length === 2) {
      return `${selectedLibraries[0].name} + ${selectedLibraries[1].name}`;
    }
    return `Knihovny (${selectedLibraries.length}): ${selectedLibraries[0].name} + ${selectedLibraries.length - 1} další`;
  }, [selectedLibraries]);

  const showLibraryBadges =
    selectedLibraries.length > 1 ||
    selectedLibraries.some((l) => l.id !== PRIMARY_PEPETO_LIBRARY_ID);

  const appendOrRemoveLibrarySongs = useCallback(
    (updater: (prevSongs: Song[], targetLibId: string) => Song[], preferredLibId?: string) => {
      setLibraries((prevLibs) => {
        if (prevLibs.length === 0) {
          const libId = preferredLibId || PRIMARY_PEPETO_LIBRARY_ID;
          const nextSongs = updater([], libId);
          const created: RepertoireLibrary[] = [
            {
              id: libId,
              name: libId === PRIMARY_PEPETO_LIBRARY_ID ? 'Pepeto komplet setlist' : 'Knihovna',
              sourceFileName: `${libId}.mss`,
              usesXlsxSync: libId === PRIMARY_PEPETO_LIBRARY_ID,
              isDefault: libId === PRIMARY_PEPETO_LIBRARY_ID,
              songs: nextSongs,
            },
          ];
          storage.saveLibraries(created).catch(console.error);
          return created;
        }
        const targetId =
          (preferredLibId && prevLibs.some((l) => l.id === preferredLibId) && preferredLibId) ||
          (prevLibs.some((l) => l.id === PRIMARY_PEPETO_LIBRARY_ID)
            ? PRIMARY_PEPETO_LIBRARY_ID
            : prevLibs[0].id);
        const updatedLibs = prevLibs.map((lib) =>
          lib.id === targetId ? { ...lib, songs: updater(lib.songs, lib.id) } : lib
        );
        storage.saveLibraries(updatedLibs).catch(console.error);
        return updatedLibs;
      });
    },
    []
  );

  // Total Commander Dual-Pane State
  const [leftSourceId, setLeftSourceId] = useState<string>(
    () =>
      initialUiRef.current?.leftSourceId ||
      initialSyncProjectRef.current?.sets?.[0]?.id ||
      'set-1'
  );
  const [rightSourceId, setRightSourceId] = useState<string>(
    () => initialUiRef.current?.rightSourceId || 'library'
  );
  const [activePane, setActivePane] = useState<PaneSide>(
    () => initialUiRef.current?.activePane || 'right'
  );

  // Hydration & flush guards so mount NEVER overwrites saved IndexedDB/localStorage data
  const hasHydratedProjectRef = useRef<boolean>(false);
  const latestProjectRef = useRef<{ eventName: string; eventDate: string; sets: SetlistGroup[] }>({
    eventName,
    eventDate,
    sets,
  });
  latestProjectRef.current = { eventName, eventDate, sets };

  // Undo / Redo history stacks (up to 5 steps back & 5 steps forward)
  const [undoStack, setUndoStack] = useState<HistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<HistorySnapshot[]>([]);

  const recordHistory = useCallback((label: string) => {
    const snap: HistorySnapshot = {
      eventName: latestProjectRef.current.eventName,
      eventDate: latestProjectRef.current.eventDate,
      sets: cloneSets(latestProjectRef.current.sets),
      label,
    };
    setUndoStack((prev) => [...prev, snap].slice(-MAX_HISTORY_STEPS));
    setRedoStack([]);
  }, []);

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const prevSnap = undoStack[undoStack.length - 1];
    const currentSnap: HistorySnapshot = {
      eventName: latestProjectRef.current.eventName,
      eventDate: latestProjectRef.current.eventDate,
      sets: cloneSets(latestProjectRef.current.sets),
      label: prevSnap.label,
    };
    const nextUndo = undoStack.slice(0, -1);
    const nextRedo = [...redoStack, currentSnap].slice(-MAX_HISTORY_STEPS);

    setUndoStack(nextUndo);
    setRedoStack(nextRedo);
    setEventName(prevSnap.eventName);
    setEventDate(prevSnap.eventDate);
    setSets(cloneSets(prevSnap.sets));
    setLeftSelection(new Set());
    setRightSelection(new Set());
    showSuccess(`Zpět: ${prevSnap.label} (${nextUndo.length}/${MAX_HISTORY_STEPS})`);
  }, [undoStack, redoStack, showSuccess]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const nextSnap = redoStack[redoStack.length - 1];
    const currentSnap: HistorySnapshot = {
      eventName: latestProjectRef.current.eventName,
      eventDate: latestProjectRef.current.eventDate,
      sets: cloneSets(latestProjectRef.current.sets),
      label: nextSnap.label,
    };
    const nextRedo = redoStack.slice(0, -1);
    const nextUndo = [...undoStack, currentSnap].slice(-MAX_HISTORY_STEPS);

    setRedoStack(nextRedo);
    setUndoStack(nextUndo);
    setEventName(nextSnap.eventName);
    setEventDate(nextSnap.eventDate);
    setSets(cloneSets(nextSnap.sets));
    setLeftSelection(new Set());
    setRightSelection(new Set());
    showSuccess(`Vpřed: ${nextSnap.label} (${nextRedo.length}/${MAX_HISTORY_STEPS})`);
  }, [undoStack, redoStack, showSuccess]);

  // Per-pane selection (song.id for Library, originalIndex for Set)
  const [leftSelection, setLeftSelection] = useState<Set<number>>(() => new Set());
  const [rightSelection, setRightSelection] = useState<Set<number>>(() => new Set());
  const lastClickedVisibleIdxRef = useRef<{ left: number | null; right: number | null }>({
    left: null,
    right: null,
  });

  // Per-pane filter state controlled via unified top CommanderToolbar
  const [leftFilter, setLeftFilter] = useState<SongFilterState>(DEFAULT_SONG_FILTER);
  const [rightFilter, setRightFilter] = useState<SongFilterState>(DEFAULT_SONG_FILTER);

  // Global search (Lupa + Windows-style results popup) & scroll-to-row reveal requests
  const [searchDraft, setSearchDraft] = useState<string>('');
  const [submittedSearchQuery, setSubmittedSearchQuery] = useState<string>('');
  const [isSearchPopupOpen, setIsSearchPopupOpen] = useState<boolean>(false);
  const [leftRevealRequest, setLeftRevealRequest] = useState<{ rowKey: number; nonce: number } | null>(null);
  const [rightRevealRequest, setRightRevealRequest] = useState<{ rowKey: number; nonce: number } | null>(null);

  // Sync state
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  // Modals state
  const [isAdminPanelOpen, setIsAdminPanelOpen] = useState<boolean>(false);
  const [isExportOpen, setIsExportOpen] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState<boolean>(false);
  const [isDisplaySettingsOpen, setIsDisplaySettingsOpen] = useState<boolean>(false);
  const [isSetlistManagerOpen, setIsSetlistManagerOpen] = useState<boolean>(false);
  const [pairingSong, setPairingSong] = useState<Song | null>(null);
  const [inspectedSong, setInspectedSong] = useState<Song | null>(null);
  const [pendingDuplicate, setPendingDuplicate] = useState<PendingDuplicateConfirmation | null>(null);
  const [pendingDeleteSetId, setPendingDeleteSetId] = useState<string | null>(null);
  const [exportProgress, setExportProgress] = useState<ExportProgressState>(DEFAULT_EXPORT_PROGRESS);

  const pendingDeleteSet = useMemo(
    () => sets.find((s) => s.id === pendingDeleteSetId) || null,
    [sets, pendingDeleteSetId]
  );

  // Generated artifacts for Export Modal
  const [exportedPdfBlob, setExportedPdfBlob] = useState<Blob | null>(null);
  const [exportedPdfDataUrl, setExportedPdfDataUrl] = useState<string | null>(null);
  const [exportedMssXml, setExportedMssXml] = useState<string | null>(null);
  const [driveExportStatus, setDriveExportStatus] = useState<{
    state: 'idle' | 'uploading' | 'success' | 'offline_queued' | 'error' | 'conflict';
    message?: string;
    existingFiles?: string[];
    folderName?: string;
    mssFolderName?: string;
    resolvedYear?: number;
    canOverwrite?: boolean;
  }>({ state: 'idle' });

  const resolvedYearInfo = useMemo(
    () => resolveEventYear({ eventDate, eventName }),
    [eventDate, eventName]
  );

  // OSA export state (uploads exclusively to Google Drive export folder)
  const [isOsaExportOpen, setIsOsaExportOpen] = useState<boolean>(false);
  const [osaExportRows, setOsaExportRows] = useState<OsaSongRow[]>([]);
  const [osaFileName, setOsaFileName] = useState<string>('');
  const [osaDriveStatus, setOsaDriveStatus] = useState<OsaDriveStatus>({ state: 'idle' });

  // Map of songs by ID across ALL loaded libraries (so sets & exports resolve songs regardless of active filter)
  const songsMap = useMemo(() => {
    const map = new Map<number, Song>();
    for (const song of allLibrarySongs) {
      map.set(song.id, song);
    }
    return map;
  }, [allLibrarySongs]);

  // Map of all song IDs assigned across all sets (songId -> comma-separated set names)
  const assignedSongIds = useMemo(() => {
    const namesBySong = new Map<number, string[]>();
    for (const set of sets) {
      for (const id of set.songIds) {
        let list = namesBySong.get(id);
        if (!list) {
          list = [];
          namesBySong.set(id, list);
        }
        if (!list.includes(set.name)) {
          list.push(set.name);
        }
      }
    }
    const map = new Map<number, string>();
    namesBySong.forEach((list, id) => {
      map.set(id, list.join(', '));
    });
    return map;
  }, [sets]);

  const activeLibrarySongIdSet = useMemo(
    () => new Set(filteredLibrarySongs.map((s) => s.id)),
    [filteredLibrarySongs]
  );

  // Global search results across all project sets + currently active repertoire library (accent-insensitive)
  const globalSearchResults = useMemo<GlobalSearchResultItem[]>(() => {
    const normalizedQuery = normalizeSearchText(submittedSearchQuery);
    if (!normalizedQuery) return [];

    const getRank = (song: Song | undefined, songId: number): number => {
      const displayNum = song ? getSongDisplayNumber(song) : songId;
      const numStr = String(displayNum);
      if (numStr === normalizedQuery || String(songId) === normalizedQuery) return 0;
      const cleanTitle = normalizeSearchText(
        song ? cleanTitleForPdf(song.pdf_title, displayNum) : `Skladba #${songId}`
      );
      if (cleanTitle.startsWith(normalizedQuery)) return 1;
      if (cleanTitle.includes(normalizedQuery)) return 2;
      return 3;
    };

    const results: GlobalSearchResultItem[] = [];

    for (const set of sets) {
      set.songIds.forEach((songId, idx) => {
        const song = songsMap.get(songId);
        if (matchesSongSearchQuery(song, songId, submittedSearchQuery)) {
          results.push({
            id: `set-${set.id}-${idx}-${songId}`,
            kind: 'set',
            songId,
            song,
            setId: set.id,
            setName: set.name,
            songPosition: idx + 1,
            isInActiveLibrary: activeLibrarySongIdSet.has(songId),
            rank: getRank(song, songId),
          });
        }
      });
    }

    for (const song of filteredLibrarySongs) {
      if (assignedSongIds.has(song.id)) continue;
      if (matchesSongSearchQuery(song, song.id, submittedSearchQuery)) {
        results.push({
          id: `lib-${song.id}`,
          kind: 'library',
          songId: song.id,
          song,
          libraryName: song.libraryName || libraryOptionLabel,
          isInActiveLibrary: true,
          rank: getRank(song, song.id),
        });
      }
    }

    results.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      const kindOrderA = a.kind === 'set' ? 0 : 1;
      const kindOrderB = b.kind === 'set' ? 0 : 1;
      if (kindOrderA !== kindOrderB) return kindOrderA - kindOrderB;
      const titleA = a.song
        ? cleanTitleForPdf(a.song.pdf_title, getSongDisplayNumber(a.song))
        : `Skladba #${a.songId}`;
      const titleB = b.song
        ? cleanTitleForPdf(b.song.pdf_title, getSongDisplayNumber(b.song))
        : `Skladba #${b.songId}`;
      return titleA.localeCompare(titleB, 'cs');
    });

    return results.slice(0, 150);
  }, [
    submittedSearchQuery,
    sets,
    songsMap,
    filteredLibrarySongs,
    assignedSongIds,
    activeLibrarySongIdSet,
    libraryOptionLabel,
  ]);

  // Distinct singers and category options for the currently filtered libraries
  const singers = useMemo(() => extractSingers(filteredLibrarySongs), [filteredLibrarySongs]);
  const categoryOptions = useMemo(() => buildCategoryOptions(filteredLibrarySongs), [filteredLibrarySongs]);

  // Total songs in active sets
  const totalSetSongs = useMemo(() => {
    return sets.reduce((sum, s) => sum + s.songIds.length, 0);
  }, [sets]);

  // Ensure pane source IDs always stay valid if sets change
  const resolvedLeftSourceId = useMemo(() => {
    if (leftSourceId === 'library') return 'library';
    return sets.some((s) => s.id === leftSourceId) ? leftSourceId : sets[0]?.id || 'library';
  }, [leftSourceId, sets]);

  const resolvedRightSourceId = useMemo(() => {
    if (rightSourceId === 'library') return 'library';
    return sets.some((s) => s.id === rightSourceId) ? rightSourceId : 'library';
  }, [rightSourceId, sets]);

  // Build pane display data
  const leftPaneData = useMemo(
    () =>
      buildPaneData(
        resolvedLeftSourceId,
        leftFilter,
        filteredLibrarySongs,
        sets,
        songsMap,
        assignedSongIds,
        libraryOptionLabel
      ),
    [resolvedLeftSourceId, leftFilter, filteredLibrarySongs, sets, songsMap, assignedSongIds, libraryOptionLabel]
  );

  const rightPaneData = useMemo(
    () =>
      buildPaneData(
        resolvedRightSourceId,
        rightFilter,
        filteredLibrarySongs,
        sets,
        songsMap,
        assignedSongIds,
        libraryOptionLabel
      ),
    [resolvedRightSourceId, rightFilter, filteredLibrarySongs, sets, songsMap, assignedSongIds, libraryOptionLabel]
  );

  const activeData = activePane === 'left' ? leftPaneData : rightPaneData;
  const targetData = activePane === 'left' ? rightPaneData : leftPaneData;
  const activeSourceId = activePane === 'left' ? resolvedLeftSourceId : resolvedRightSourceId;
  const targetSourceId = activePane === 'left' ? resolvedRightSourceId : resolvedLeftSourceId;
  const activeSelection = activePane === 'left' ? leftSelection : rightSelection;
  const setActiveSelection = activePane === 'left' ? setLeftSelection : setRightSelection;
  const activeFilter = activePane === 'left' ? leftFilter : rightFilter;
  const setActiveFilter = activePane === 'left' ? setLeftFilter : setRightFilter;

  // Target set song IDs lookup (for showing "in target set" badge in Library panes)
  const leftTargetSetSongIds = useMemo(() => {
    return rightPaneData.setGroup ? new Set(rightPaneData.setGroup.songIds) : undefined;
  }, [rightPaneData.setGroup]);

  const rightTargetSetSongIds = useMemo(() => {
    return leftPaneData.setGroup ? new Set(leftPaneData.setGroup.songIds) : undefined;
  }, [leftPaneData.setGroup]);

  // 1. Initial Load from IndexedDB (reconciles current project + multi-library catalog) + automatic background Drive refresh
  useEffect(() => {
    let isCancelled = false;

    const loadSavedData = async () => {
      try {
        // Load saved project FIRST before awaiting libraries so there is never a delay or race condition
        const savedProject = await storage.getCurrentProject();
        if (!isCancelled && savedProject) {
          const syncUpdatedAt = initialSyncProjectRef.current?.updatedAt || 0;
          const idbUpdatedAt = savedProject.updatedAt || 0;
          if (!initialSyncProjectRef.current || idbUpdatedAt > syncUpdatedAt) {
            setEventName(savedProject.eventName || '');
            setEventDate(savedProject.eventDate || '');
            if (savedProject.sets && savedProject.sets.length > 0) {
              const normalizedSets = renumberSets(savedProject.sets);
              setSets(normalizedSets);
              if (!initialUiRef.current) {
                setLeftSourceId(normalizedSets[0].id);
              }
            }
            storage.saveCurrentProjectSync(savedProject);
          }
        }
      } catch (err) {
        console.error('Failed to load project from IndexedDB:', err);
      } finally {
        if (!isCancelled) {
          hasHydratedProjectRef.current = true;
        }
      }

      try {
        const [savedLibraries, savedSongs, savedLegend] = await Promise.all([
          storage.getLibraries(),
          storage.getSongs(),
          storage.getSingerLegend(),
        ]);

        if (isCancelled) return;

        if (savedLibraries && savedLibraries.length > 0) {
          const hydratedLibs = savedLibraries.map((lib) =>
            lib.usesXlsxSync || lib.id === PRIMARY_PEPETO_LIBRARY_ID
              ? {
                  ...lib,
                  songs: enrichSongsWithDatabase(lib.songs, undefined, lib.singerLegend || savedLegend),
                }
              : {
                  ...lib,
                  songs: enrichStandaloneLibrarySongs(lib.songs, lib.id),
                }
          );
          setLibraries(hydratedLibs);
          if (typeof navigator === 'undefined' || navigator.onLine) {
            handleSyncDatabase(true, true);
          }
        } else if (savedSongs && savedSongs.length > 0) {
          const enrichedLocal = enrichSongsWithDatabase(savedSongs, undefined, savedLegend);
          const migratedLib: RepertoireLibrary = {
            id: PRIMARY_PEPETO_LIBRARY_ID,
            name: 'Pepeto komplet setlist',
            sourceFileName: 'PEPETO_KOMPLET_SETLIST.mss',
            usesXlsxSync: true,
            isDefault: true,
            songs: enrichedLocal,
            singerLegend: savedLegend && savedLegend.length > 0 ? savedLegend : undefined,
          };
          setLibraries([migratedLib]);
          if (typeof navigator === 'undefined' || navigator.onLine) {
            handleSyncDatabase(true, true);
          }
        } else {
          const bundled = getBundledDatabaseSongs();
          if (bundled.length > 0) {
            setLibraries([
              {
                id: PRIMARY_PEPETO_LIBRARY_ID,
                name: 'Pepeto komplet setlist',
                sourceFileName: 'PEPETO_KOMPLET_SETLIST.mss',
                usesXlsxSync: true,
                isDefault: true,
                songs: bundled,
              },
            ]);
          }
          handleSyncDatabase(true, false);
        }
      } catch (err) {
        console.error('Failed to load libraries from IndexedDB:', err);
      }
    };

    loadSavedData();
    return () => {
      isCancelled = true;
    };
  }, []);

  // 2. Auto-save current project (synchronous localStorage mirror + IndexedDB), guarded until hydration completes
  useEffect(() => {
    if (!hasHydratedProjectRef.current) return;
    const project: EventProject = {
      id: 'current-session',
      eventName,
      eventDate: eventDate || undefined,
      sets,
      updatedAt: Date.now(),
    };
    storage.saveCurrentProject(project).catch(console.error);
  }, [eventName, eventDate, sets]);

  // 2b. Persist pane layout state (which sources are open in Left/Right panes)
  useEffect(() => {
    storage.saveWorkspaceUiSync({
      leftSourceId: resolvedLeftSourceId,
      rightSourceId: resolvedRightSourceId,
      activePane,
    });
  }, [resolvedLeftSourceId, resolvedRightSourceId, activePane]);

  // 2c. Synchronous safety flush on pagehide / visibilitychange (protects against Android pull-to-refresh & app kill)
  useEffect(() => {
    const flushNow = () => {
      if (!hasHydratedProjectRef.current) return;
      storage.saveCurrentProjectSync({
        id: 'current-session',
        eventName: latestProjectRef.current.eventName,
        eventDate: latestProjectRef.current.eventDate || undefined,
        sets: latestProjectRef.current.sets,
        updatedAt: Date.now(),
      });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushNow();
      }
    };

    window.addEventListener('pagehide', flushNow);
    window.addEventListener('beforeunload', flushNow);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushNow);
      window.removeEventListener('beforeunload', flushNow);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // 3. Sync Libraries & Database from Backend API (/api/drive/sync)
  const handleSyncDatabase = async (force = true, silent = false) => {
    setIsSyncing(true);
    if (!silent) {
      setSyncMessage(null);
    }
    try {
      const url = force ? `/api/drive/sync?force=true&t=${Date.now()}` : '/api/drive/sync';
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Chyba serveru (${res.status})`);
      }

      const data = await res.json();
      if (data.success === false) {
        const rawMsg = String(data.message || data.error || 'Synchronizace z Google Disku selhala.');
        const friendlyMsg = rawMsg.includes('invalid_grant')
          ? 'Vypršelo přihlášení ke Google Disku (invalid_grant). Obnovte GOOGLE_REFRESH_TOKEN ve Vercelu a přepněte OAuth aplikaci v Google Cloud z „Testing“ na „In production“.'
          : rawMsg;
        throw new Error(friendlyMsg);
      }

      const liveLegend =
        Array.isArray(data.singerLegend) && data.singerLegend.length > 0
          ? data.singerLegend
          : await storage.getSingerLegend();

      const incomingRawLibs: RepertoireLibrary[] =
        Array.isArray(data.libraries) && data.libraries.length > 0
          ? data.libraries
          : data.songs && Array.isArray(data.songs) && data.songs.length > 0
          ? [
              {
                id: PRIMARY_PEPETO_LIBRARY_ID,
                name: 'Pepeto komplet setlist',
                sourceFileName: 'PEPETO_KOMPLET_SETLIST.mss',
                usesXlsxSync: true,
                isDefault: true,
                songs: data.songs,
                singerLegend: liveLegend && liveLegend.length > 0 ? liveLegend : undefined,
              },
            ]
          : [];

      if (incomingRawLibs.length > 0) {
        // Enrich Pepeto XLSX-paired library with Pepeto DB + Excel colors; enrich standalone MSS libraries with standalone metadata DB
        const finalLibraries = incomingRawLibs.map((lib) => {
          if (!lib.usesXlsxSync && lib.id !== PRIMARY_PEPETO_LIBRARY_ID) {
            return {
              ...lib,
              songs: enrichStandaloneLibrarySongs(lib.songs, lib.id),
            };
          }
          const libLegend =
            lib.singerLegend && lib.singerLegend.length > 0 ? lib.singerLegend : liveLegend;
          return {
            ...lib,
            songs: enrichSongsWithDatabase(lib.songs, data.dbSongs, libLegend),
            singerLegend: libLegend && libLegend.length > 0 ? libLegend : undefined,
          };
        });

        setLibraries(finalLibraries);
        await storage.saveLibraries(finalLibraries);

        const defaultLib =
          finalLibraries.find((l) => l.id === (data.defaultLibraryId || PRIMARY_PEPETO_LIBRARY_ID)) ||
          finalLibraries[0];

        if (defaultLib) {
          await storage.saveSongs(defaultLib.songs);
          if (defaultLib.singerLegend && defaultLib.singerLegend.length > 0) {
            await storage.saveSingerLegend(defaultLib.singerLegend);
          } else if (Array.isArray(data.singerLegend) && data.singerLegend.length > 0) {
            await storage.saveSingerLegend(data.singerLegend);
          }
        }

        // Preserve valid user filter selection; fallback to default Pepeto library if none match
        setSelectedLibraryIds((prevIds) => {
          const validIds = new Set(finalLibraries.map((l) => l.id));
          const kept = prevIds.filter((id) => validIds.has(id));
          const next = kept.length > 0 ? kept : defaultLib ? [defaultLib.id] : [];
          storage.saveSelectedLibraryIdsSync(next);
          return next;
        });

        if (!silent) {
          const sourceNote = data.source === 'google-drive' ? 'z Google Disku' : 'z centrální databáze';
          if (finalLibraries.length > 1) {
            setSyncMessage(
              `Načteno ${finalLibraries.length} knihoven ${sourceNote} (${finalLibraries
                .map((l) => `${l.name}: ${l.songs.length}`)
                .join(' • ')})`
            );
          } else if (defaultLib) {
            const legendNote =
              Array.isArray(data.singerLegend) && data.singerLegend.length > 0
                ? ` (legenda: ${data.singerLegend.length} barev)`
                : '';
            setSyncMessage(
              `Úspěšně načteno ${defaultLib.songs.length} skladeb ${sourceNote}${legendNote}!`
            );
          }
          setTimeout(() => setSyncMessage(null), 5000);
        }
      }
    } catch (err: any) {
      console.error('Sync failed:', err);
      const [savedLibs, localSongs, savedLegend] = await Promise.all([
        storage.getLibraries(),
        storage.getSongs(),
        storage.getSingerLegend(),
      ]);
      if (savedLibs && savedLibs.length > 0) {
        setLibraries(
          savedLibs.map((lib) =>
            lib.usesXlsxSync || lib.id === PRIMARY_PEPETO_LIBRARY_ID
              ? {
                  ...lib,
                  songs: enrichSongsWithDatabase(lib.songs, undefined, lib.singerLegend || savedLegend),
                }
              : {
                  ...lib,
                  songs: enrichStandaloneLibrarySongs(lib.songs, lib.id),
                }
          )
        );
      } else if (localSongs && localSongs.length > 0) {
        setLibraries([
          {
            id: PRIMARY_PEPETO_LIBRARY_ID,
            name: 'Pepeto komplet setlist',
            sourceFileName: 'PEPETO_KOMPLET_SETLIST.mss',
            usesXlsxSync: true,
            isDefault: true,
            songs: enrichSongsWithDatabase(localSongs, undefined, savedLegend),
          },
        ]);
      } else {
        const bundled = getBundledDatabaseSongs();
        if (bundled.length > 0) {
          setLibraries([
            {
              id: PRIMARY_PEPETO_LIBRARY_ID,
              name: 'Pepeto komplet setlist',
              sourceFileName: 'PEPETO_KOMPLET_SETLIST.mss',
              usesXlsxSync: true,
              isDefault: true,
              songs: bundled,
            },
          ]);
        }
      }
      if (!silent) {
        setSyncMessage(`Chyba při synchronizaci: ${err.message}`);
        setTimeout(() => setSyncMessage(null), 5000);
      }
    } finally {
      setIsSyncing(false);
    }
  };

  // 3b. Multi-select library filter handlers (1, 2, 3+ libraries can be enabled at once)
  const handleToggleLibrary = useCallback(
    (libraryId: string) => {
      setSelectedLibraryIds((prev) => {
        const validSet = new Set(libraries.map((l) => l.id));
        const current = prev.filter((id) => validSet.has(id));
        const isSelected = current.includes(libraryId);

        if (isSelected && current.length <= 1) {
          showWarning('Alespoň jedna knihovna musí zůstat zapnutá ve filtru.');
          return current;
        }

        const next = isSelected
          ? current.filter((id) => id !== libraryId)
          : [...current, libraryId];
        storage.saveSelectedLibraryIdsSync(next);
        return next;
      });
      if (resolvedLeftSourceId === 'library') setLeftSelection(new Set());
      if (resolvedRightSourceId === 'library') setRightSelection(new Set());
    },
    [libraries, resolvedLeftSourceId, resolvedRightSourceId, showWarning]
  );

  const handleSelectOnlyDefaultLibrary = useCallback(() => {
    const defaultLib =
      libraries.find((l) => l.id === PRIMARY_PEPETO_LIBRARY_ID) || libraries[0];
    const next = defaultLib ? [defaultLib.id] : [PRIMARY_PEPETO_LIBRARY_ID];
    setSelectedLibraryIds(next);
    storage.saveSelectedLibraryIdsSync(next);
    if (resolvedLeftSourceId === 'library') setLeftSelection(new Set());
    if (resolvedRightSourceId === 'library') setRightSelection(new Set());
  }, [libraries, resolvedLeftSourceId, resolvedRightSourceId]);

  const handleSelectAllLibraries = useCallback(() => {
    const next = libraries.map((l) => l.id);
    if (next.length === 0) return;
    setSelectedLibraryIds(next);
    storage.saveSelectedLibraryIdsSync(next);
    if (resolvedLeftSourceId === 'library') setLeftSelection(new Set());
    if (resolvedRightSourceId === 'library') setRightSelection(new Set());
  }, [libraries, resolvedLeftSourceId, resolvedRightSourceId]);

  // 4. Process offline export queue automatically when back online
  useEffect(() => {
    if (!isOnline) return;

    const blobToDataUrl = (blob: Blob): Promise<string> =>
      new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });

    const processQueue = async () => {
      try {
        const pending = await storage.getPendingUploads();
        if (!pending || pending.length === 0) return;

        let syncedCount = 0;
        for (const item of pending) {
          try {
            if (item.fileType === 'pdf') {
              await storage.removePendingUpload(item.id);
              continue;
            }

            if (item.fileType === 'osa-pdf') {
              const pdfBase64 = await blobToDataUrl(item.blobData);
              const res = await fetch('/api/drive/export', {
                method: 'POST',
                headers: buildExportHeaders(),
                body: JSON.stringify({
                  fileName: item.fileName,
                  pdfBase64,
                  pdfOnly: true,
                  eventName: item.eventName,
                  eventDate: item.eventDate,
                }),
              });
              if (res.ok) {
                await storage.removePendingUpload(item.id);
                syncedCount++;
              } else if (res.status === 409) {
                const errData = await res.json().catch(() => ({}));
                await storage.removePendingUpload(item.id);
                showWarning(
                  errData.message ||
                    errData.error ||
                    (errData.canOverwrite
                      ? `Soubor „${item.fileName}“ už na Google Disku existuje. Spusťte export znovu a vyberte, zda jej chcete přepsat nebo přejmenovat.`
                      : `Soubor „${item.fileName}“ už na Google Disku existuje a nelze jej přepsat. Změňte název a exportujte znovu.`),
                  errData.canOverwrite ? 'Soubor už na Disku existuje' : 'Existující setlist nelze přepsat'
                );
              }
              continue;
            }

            const mssXml = await item.blobData.text();
            const pdfBase64 = item.pdfBlobData ? await blobToDataUrl(item.pdfBlobData) : undefined;

            const res = await fetch('/api/drive/export', {
              method: 'POST',
              headers: buildExportHeaders(),
              body: JSON.stringify({
                fileName: item.fileName,
                mssXml: mssXml || undefined,
                pdfBase64,
                eventName: item.eventName,
                eventDate: item.eventDate,
              }),
            });
            if (res.ok) {
              await storage.removePendingUpload(item.id);
              syncedCount++;
            } else if (res.status === 409) {
              const errData = await res.json().catch(() => ({}));
              await storage.removePendingUpload(item.id);
              showWarning(
                errData.message ||
                  errData.error ||
                  (errData.canOverwrite
                    ? `Setlist „${item.fileName}“ už na Google Disku existuje. Spusťte export znovu a vyberte, zda jej chcete přepsat nebo přejmenovat.`
                    : `Setlist „${item.fileName}“ už na Google Disku existuje a nelze jej přepsat. Změňte název a exportujte znovu.`),
                errData.canOverwrite ? 'Soubor už na Disku existuje' : 'Existující setlist nelze přepsat'
              );
            }
          } catch (itemErr) {
            console.warn('Could not sync offline item:', itemErr);
          }
        }

        if (syncedCount > 0) {
          setSyncMessage(`Připojení obnoveno: ${syncedCount} offline export(y) byly automaticky uloženy na Google Disk!`);
          setTimeout(() => setSyncMessage(null), 5000);
        }
      } catch (qErr) {
        console.warn('Queue processing error:', qErr);
      }
    };

    processQueue();
  }, [isOnline, buildExportHeaders, showWarning]);

  // Pane Source & Set Tabs Operations
  const handleChangePaneSource = (side: PaneSide, newSourceId: string) => {
    if (side === 'left') {
      setLeftSourceId(newSourceId);
      setLeftSelection(new Set());
      lastClickedVisibleIdxRef.current.left = null;
    } else {
      setRightSourceId(newSourceId);
      setRightSelection(new Set());
      lastClickedVisibleIdxRef.current.right = null;
    }
  };

  const handleSelectSetFromTabs = (setId: string) => {
    handleChangePaneSource(activePane, setId);
  };

  const handleAddSet = () => {
    recordHistory('Přidání setlistu');
    const newSet: SetlistGroup = {
      id: `set-${Date.now()}`,
      name: getNextSetName(sets),
      songIds: [],
      isFixed: false,
    };

    // Preserve custom user ordering: insert right before trailing special sets (Lidovky/Zbytek) if any, else append
    let insertIdx = sets.length;
    while (insertIdx > 0 && isTrailingSpecialSet(sets[insertIdx - 1])) {
      insertIdx--;
    }
    const updated = renumberSets([...sets.slice(0, insertIdx), newSet, ...sets.slice(insertIdx)]);
    setSets(updated);

    // Open new set in the active pane if it's already showing a set,
    // or in the opposite pane if active pane is Library (so user can immediately copy from Library!)
    if (activeSourceId !== 'library') {
      handleChangePaneSource(activePane, newSet.id);
    } else if (targetSourceId !== 'library') {
      handleChangePaneSource(activePane === 'left' ? 'right' : 'left', newSet.id);
    } else {
      handleChangePaneSource('left', newSet.id);
    }
  };

  const handleRequestDeleteSet = (id: string) => {
    if (sets.length <= 1) return;
    setPendingDeleteSetId(id);
  };

  const handleConfirmDeleteSet = () => {
    if (!pendingDeleteSet || sets.length <= 1) {
      setPendingDeleteSetId(null);
      return;
    }
    const id = pendingDeleteSet.id;
    const deletedName = pendingDeleteSet.name;
    setPendingDeleteSetId(null);
    recordHistory('Smazání setlistu');
    const updated = renumberSets(sets.filter((s) => s.id !== id));
    setSets(updated);
    const fallbackId = updated[0]?.id || 'library';
    if (leftSourceId === id) {
      handleChangePaneSource('left', fallbackId);
    }
    if (rightSourceId === id) {
      handleChangePaneSource('right', fallbackId);
    }
    showSuccess(`Set „${deletedName}“ byl odstraněn.`);
  };

  // Multi-selection toggle (Click = toggle, Shift+Click = range select)
  const handleToggleRow = (
    side: PaneSide,
    rowKey: number,
    visibleIndex: number,
    isShiftKey: boolean
  ) => {
    setActivePane(side);
    const rows = side === 'left' ? leftPaneData.rows : rightPaneData.rows;
    const setSelection = side === 'left' ? setLeftSelection : setRightSelection;
    const prevIdx = lastClickedVisibleIdxRef.current[side];

    setSelection((prev) => {
      const next = new Set(prev);
      if (isShiftKey && prevIdx !== null && prevIdx >= 0 && prevIdx < rows.length) {
        const start = Math.min(prevIdx, visibleIndex);
        const end = Math.max(prevIdx, visibleIndex);
        for (let i = start; i <= end; i++) {
          next.add(rows[i].rowKey);
        }
      } else {
        if (next.has(rowKey)) {
          next.delete(rowKey);
        } else {
          next.add(rowKey);
        }
      }
      return next;
    });

    lastClickedVisibleIdxRef.current[side] = visibleIndex;
  };

  // Reorder via Drag & Drop inside a Set pane
  const handlePaneReorder = (side: PaneSide, oldIndex: number, newIndex: number) => {
    const paneData = side === 'left' ? leftPaneData : rightPaneData;
    const targetSet = paneData.setGroup;
    if (!targetSet || paneData.isLibrary || paneData.hasFilter) return;

    recordHistory('Změna pořadí');
    setSets((prevSets) =>
      prevSets.map((s) => {
        if (s.id !== targetSet.id) return s;
        const list = [...s.songIds];
        const [dragged] = list.splice(oldIndex, 1);
        list.splice(newIndex, 0, dragged);
        return { ...s, songIds: list };
      })
    );

    // Remap selected indices in that pane so selection follows the reordered items
    const remapSelection = (prev: Set<number>) => {
      if (prev.size === 0) return prev;
      const next = new Set<number>();
      prev.forEach((idx) => {
        if (idx === oldIndex) {
          next.add(newIndex);
        } else if (oldIndex < newIndex && idx > oldIndex && idx <= newIndex) {
          next.add(idx - 1);
        } else if (oldIndex > newIndex && idx >= newIndex && idx < oldIndex) {
          next.add(idx + 1);
        } else {
          next.add(idx);
        }
      });
      return next;
    };

    if (side === 'left') {
      setLeftSelection(remapSelection);
      if (resolvedRightSourceId === targetSet.id) {
        setRightSelection(remapSelection);
      }
    } else {
      setRightSelection(remapSelection);
      if (resolvedLeftSourceId === targetSet.id) {
        setLeftSelection(remapSelection);
      }
    }
  };

  // Determine capabilities for the unified CommanderToolbar
  const selectedCount = activeSelection.size;
  const allVisibleSelected =
    activeData.rows.length > 0 &&
    activeData.rows.every((row) => activeSelection.has(row.rowKey));

  const sameSourceInBothPanes = activeSourceId === targetSourceId;

  const canCopy =
    selectedCount > 0 && !targetData.isLibrary && !sameSourceInBothPanes && Boolean(targetData.setGroup);

  const copyDisabledReason =
    selectedCount === 0
      ? 'Nejprve kliknutím označte jednu nebo více skladeb v aktivním okně'
      : targetData.isLibrary
      ? 'Cílový panel je Knihovna – pro kopírování vyberte v druhém okně setlist'
      : sameSourceInBothPanes
      ? 'Oba panely zobrazují stejný setlist'
      : undefined;

  const canMove =
    selectedCount > 0 &&
    !activeData.isLibrary &&
    !targetData.isLibrary &&
    !sameSourceInBothPanes &&
    Boolean(activeData.setGroup) &&
    Boolean(targetData.setGroup);

  const moveDisabledReason =
    selectedCount === 0
      ? 'Nejprve označte skladby v aktivním setlistu'
      : activeData.isLibrary
      ? 'Z Knihovny nelze přesouvat – použijte Kopírovat'
      : targetData.isLibrary
      ? 'Do Knihovny nelze přesouvat – v druhém okně zvolte cílový setlist'
      : sameSourceInBothPanes
      ? 'Oba panely zobrazují stejný setlist'
      : undefined;

  const canReorderActiveSet = !activeData.isLibrary && !activeData.hasFilter && Boolean(activeData.setGroup);

  const canMoveUp = useMemo(() => {
    if (!canReorderActiveSet || selectedCount === 0 || !activeData.setGroup) return false;
    const n = activeData.setGroup.songIds.length;
    for (let i = 1; i < n; i++) {
      if (activeSelection.has(i) && !activeSelection.has(i - 1)) return true;
    }
    return false;
  }, [canReorderActiveSet, selectedCount, activeData.setGroup, activeSelection]);

  const canMoveDown = useMemo(() => {
    if (!canReorderActiveSet || selectedCount === 0 || !activeData.setGroup) return false;
    const n = activeData.setGroup.songIds.length;
    for (let i = 0; i < n - 1; i++) {
      if (activeSelection.has(i) && !activeSelection.has(i + 1)) return true;
    }
    return false;
  }, [canReorderActiveSet, selectedCount, activeData.setGroup, activeSelection]);

  const reorderDisabledReason = activeData.isLibrary
    ? 'Pořadí lze měnit pouze v setlistech'
    : activeData.hasFilter
    ? 'Pro změnu pořadí nejprve zrušte filtr/řazení v aktivním okně'
    : selectedCount === 0
    ? 'Označte skladby pro posun nahoru nebo dolů'
    : undefined;

  const canRemove = selectedCount > 0 && !activeData.isLibrary && Boolean(activeData.setGroup);

  // Selected song for Detail (?) & Manual Pairing
  const selectedSingleSong = useMemo<Song | null>(() => {
    if (selectedCount !== 1) return null;
    const onlyKey = Array.from(activeSelection)[0];
    if (activeData.isLibrary) {
      return songsMap.get(onlyKey) || null;
    }
    const songId = activeData.setGroup?.songIds[onlyKey];
    if (songId === undefined) return null;
    return (
      songsMap.get(songId) || {
        id: songId,
        pdf_title: songId < 0 ? 'Neznámá skladba' : `Skladba #${songId}`,
        mss_title: songId < 0 ? 'Neznámá skladba' : `Skladba #${songId}`,
        textColor: '#000000',
        bgColor: '#ffffff',
        isUnmatched: songId < 0,
      }
    );
  }, [selectedCount, activeSelection, activeData.isLibrary, activeData.setGroup, songsMap]);

  const unmatchedSelectedSong =
    selectedSingleSong && (selectedSingleSong.isUnmatched || selectedSingleSong.id < 0)
      ? selectedSingleSong
      : null;

  // Commander Action Handlers
  const handleCopySelected = useCallback(() => {
    if (!canCopy || !targetData.setGroup) return;
    const targetSet = targetData.setGroup;

    let songIdsToCopy: number[] = [];
    if (activeData.isLibrary) {
      // Preserve current visible order when copying from Library
      const visibleSelected = activeData.rows
        .filter((r) => activeSelection.has(r.rowKey))
        .map((r) => r.songId);
      const visibleSet = new Set(visibleSelected);
      const hiddenSelected = Array.from(activeSelection).filter((id) => !visibleSet.has(id));
      songIdsToCopy = [...visibleSelected, ...hiddenSelected];
    } else if (activeData.setGroup) {
      const sortedIndices = Array.from(activeSelection).sort((a, b) => a - b);
      songIdsToCopy = sortedIndices
        .map((idx) => activeData.setGroup!.songIds[idx])
        .filter((id): id is number => id !== undefined);
    }

    if (songIdsToCopy.length === 0) return;

    const executeCopy = (idsToAppend: number[]) => {
      if (idsToAppend.length === 0) return;
      recordHistory('Kopírování skladeb');
      setSets((prevSets) =>
        prevSets.map((s) =>
          s.id === targetSet.id ? { ...s, songIds: [...s.songIds, ...idsToAppend] } : s
        )
      );
      setActiveSelection(new Set());
      showSuccess(`Zkopírováno ${formatCzechSongCount(idsToAppend.length)} do „${targetSet.name}“.`);
    };

    const { conflicts, uniqueSongIds } = findDuplicateSongConflicts(songIdsToCopy, sets, songsMap);

    if (conflicts.length === 0) {
      executeCopy(songIdsToCopy);
      return;
    }

    setPendingDuplicate({
      actionType: 'copy',
      targetSetName: targetSet.name,
      conflicts,
      totalRequestedCount: songIdsToCopy.length,
      uniqueCount: uniqueSongIds.length,
      onConfirmAll: () => {
        setPendingDuplicate(null);
        executeCopy(songIdsToCopy);
      },
      onConfirmUniqueOnly:
        uniqueSongIds.length > 0
          ? () => {
              setPendingDuplicate(null);
              executeCopy(uniqueSongIds);
            }
          : undefined,
    });
  }, [
    canCopy,
    targetData.setGroup,
    activeData.isLibrary,
    activeData.rows,
    activeData.setGroup,
    activeSelection,
    sets,
    songsMap,
    recordHistory,
    setActiveSelection,
    showSuccess,
  ]);

  const handleMoveSelected = useCallback(() => {
    if (!canMove || !activeData.setGroup || !targetData.setGroup) return;
    const sourceSet = activeData.setGroup;
    const targetSet = targetData.setGroup;

    const indicesToRemove = new Set(activeSelection);
    const sortedIndices = Array.from(indicesToRemove).sort((a, b) => a - b);
    const selectedEntries = sortedIndices
      .map((idx) => ({ idx, songId: sourceSet.songIds[idx] }))
      .filter((entry): entry is { idx: number; songId: number } => entry.songId !== undefined);

    if (selectedEntries.length === 0) return;

    const songIdsToMove = selectedEntries.map((e) => e.songId);

    // Check duplicates against all remaining sets AFTER removing the selected entries from sourceSet
    const remainingSetsAfterRemoval = sets.map((s) =>
      s.id === sourceSet.id
        ? { ...s, songIds: s.songIds.filter((_, idx) => !indicesToRemove.has(idx)) }
        : s
    );

    const executeMove = (entriesToMove: { idx: number; songId: number }[]) => {
      if (entriesToMove.length === 0) return;
      const moveIndicesSet = new Set(entriesToMove.map((e) => e.idx));
      const idsToAdd = entriesToMove.map((e) => e.songId);

      recordHistory('Přesun skladeb');
      setSets((prevSets) =>
        prevSets.map((s) => {
          if (s.id === sourceSet.id) {
            return {
              ...s,
              songIds: s.songIds.filter((_, idx) => !moveIndicesSet.has(idx)),
            };
          }
          if (s.id === targetSet.id) {
            return { ...s, songIds: [...s.songIds, ...idsToAdd] };
          }
          return s;
        })
      );

      setActiveSelection(new Set());
      showSuccess(
        `Přesunuto ${formatCzechSongCount(idsToAdd.length)} z „${sourceSet.name}“ do „${targetSet.name}“.`
      );
    };

    const { conflicts, duplicateSongIdSet, uniqueSongIds } = findDuplicateSongConflicts(
      songIdsToMove,
      remainingSetsAfterRemoval,
      songsMap
    );

    if (conflicts.length === 0) {
      executeMove(selectedEntries);
      return;
    }

    const uniqueEntries = selectedEntries.filter((e) => !duplicateSongIdSet.has(e.songId));

    setPendingDuplicate({
      actionType: 'move',
      targetSetName: targetSet.name,
      conflicts,
      totalRequestedCount: selectedEntries.length,
      uniqueCount: uniqueSongIds.length,
      onConfirmAll: () => {
        setPendingDuplicate(null);
        executeMove(selectedEntries);
      },
      onConfirmUniqueOnly:
        uniqueEntries.length > 0
          ? () => {
              setPendingDuplicate(null);
              executeMove(uniqueEntries);
            }
          : undefined,
    });
  }, [
    canMove,
    activeData.setGroup,
    targetData.setGroup,
    activeSelection,
    sets,
    songsMap,
    recordHistory,
    setActiveSelection,
    showSuccess,
  ]);

  const handleMoveSelectedUp = useCallback(() => {
    if (!canMoveUp || !activeData.setGroup) return;
    const sourceSet = activeData.setGroup;
    const list = [...sourceSet.songIds];
    const nextSel = new Set(activeSelection);

    for (let i = 1; i < list.length; i++) {
      if (nextSel.has(i) && !nextSel.has(i - 1)) {
        const temp = list[i];
        list[i] = list[i - 1];
        list[i - 1] = temp;
        nextSel.delete(i);
        nextSel.add(i - 1);
      }
    }

    recordHistory('Posun nahoru');
    setSets((prevSets) =>
      prevSets.map((s) => (s.id === sourceSet.id ? { ...s, songIds: list } : s))
    );
    setActiveSelection(nextSel);
    if (sameSourceInBothPanes) {
      if (activePane === 'left') setRightSelection(new Set());
      else setLeftSelection(new Set());
    }
  }, [canMoveUp, activeData.setGroup, activeSelection, setActiveSelection, sameSourceInBothPanes, activePane, recordHistory]);

  const handleMoveSelectedDown = useCallback(() => {
    if (!canMoveDown || !activeData.setGroup) return;
    const sourceSet = activeData.setGroup;
    const list = [...sourceSet.songIds];
    const nextSel = new Set(activeSelection);

    for (let i = list.length - 2; i >= 0; i--) {
      if (nextSel.has(i) && !nextSel.has(i + 1)) {
        const temp = list[i];
        list[i] = list[i + 1];
        list[i + 1] = temp;
        nextSel.delete(i);
        nextSel.add(i + 1);
      }
    }

    recordHistory('Posun dolů');
    setSets((prevSets) =>
      prevSets.map((s) => (s.id === sourceSet.id ? { ...s, songIds: list } : s))
    );
    setActiveSelection(nextSel);
    if (sameSourceInBothPanes) {
      if (activePane === 'left') setRightSelection(new Set());
      else setLeftSelection(new Set());
    }
  }, [canMoveDown, activeData.setGroup, activeSelection, setActiveSelection, sameSourceInBothPanes, activePane, recordHistory]);

  const handleRemoveSelected = useCallback(() => {
    if (!canRemove || !activeData.setGroup) return;
    const sourceSet = activeData.setGroup;
    const indicesToRemove = new Set(activeSelection);
    const removedCount = indicesToRemove.size;

    recordHistory('Odstranění skladeb');
    setSets((prevSets) =>
      prevSets.map((s) =>
        s.id === sourceSet.id
          ? { ...s, songIds: s.songIds.filter((_, idx) => !indicesToRemove.has(idx)) }
          : s
      )
    );
    setActiveSelection(new Set());
    if (sameSourceInBothPanes) {
      if (activePane === 'left') setRightSelection(new Set());
      else setLeftSelection(new Set());
    }
    showSuccess(`Odebráno ${formatCzechSongCount(removedCount)} z „${sourceSet.name}“.`);
  }, [canRemove, activeData.setGroup, activeSelection, setActiveSelection, sameSourceInBothPanes, activePane, showSuccess, recordHistory]);

  const handleToggleSelectAll = useCallback(() => {
    setActiveSelection(new Set(activeData.rows.map((r) => r.rowKey)));
  }, [activeData.rows, setActiveSelection]);

  const handleClearSelection = useCallback(() => {
    setActiveSelection(new Set());
  }, [setActiveSelection]);

  const handleSwapPanes = useCallback(() => {
    setLeftSourceId(resolvedRightSourceId);
    setRightSourceId(resolvedLeftSourceId);
    setLeftSelection(rightSelection);
    setRightSelection(leftSelection);
    setLeftFilter(rightFilter);
    setRightFilter(leftFilter);
    lastClickedVisibleIdxRef.current = { left: null, right: null };
  }, [
    resolvedLeftSourceId,
    resolvedRightSourceId,
    leftSelection,
    rightSelection,
    leftFilter,
    rightFilter,
  ]);

  // Add single song from SongDetailModal into target (or active) set
  const detailTargetSet = useMemo(() => {
    if (targetData.setGroup) return targetData.setGroup;
    if (activeData.setGroup) return activeData.setGroup;
    return sets[0] || { id: 'set-1', name: '1', songIds: [] };
  }, [targetData.setGroup, activeData.setGroup, sets]);

  const handleAddSongFromDetailModal = (song: Song) => {
    const executeAdd = () => {
      recordHistory('Přidání skladby');
      setSets((prevSets) =>
        prevSets.map((s) =>
          s.id === detailTargetSet.id ? { ...s, songIds: [...s.songIds, song.id] } : s
        )
      );
      showSuccess(`Skladba přidána do „${detailTargetSet.name}“.`);
    };

    const { conflicts } = findDuplicateSongConflicts([song.id], sets, songsMap);
    if (conflicts.length === 0) {
      executeAdd();
      return;
    }

    setPendingDuplicate({
      actionType: 'add_from_detail',
      targetSetName: detailTargetSet.name,
      conflicts,
      totalRequestedCount: 1,
      uniqueCount: 0,
      onConfirmAll: () => {
        setPendingDuplicate(null);
        executeAdd();
      },
    });
  };

  // Save updated setlist names, order, colors, or additions from SetlistManagerModal
  const handleSaveManagedSets = (updatedSets: SetlistGroup[]) => {
    if (updatedSets.length === 0) return;
    recordHistory('Úprava setlistů');
    const normalized = renumberSets(updatedSets);
    setSets(normalized);

    // Clear selections on panes whose set was deleted or cleared
    const validIds = new Set(normalized.map((s) => s.id));
    const fallbackId = normalized[0].id;
    if (leftSourceId !== 'library' && !validIds.has(leftSourceId)) {
      setLeftSourceId(fallbackId);
      setLeftSelection(new Set());
    }
    if (rightSourceId !== 'library' && !validIds.has(rightSourceId)) {
      setRightSourceId(fallbackId);
      setRightSelection(new Set());
    }
    // Clean any stale indices in case a set was emptied in the manager
    setLeftSelection((prev) => {
      if (leftSourceId === 'library') return prev;
      const target = normalized.find((s) => s.id === leftSourceId);
      if (!target) return new Set();
      return new Set(Array.from(prev).filter((idx) => idx < target.songIds.length));
    });
    setRightSelection((prev) => {
      if (rightSourceId === 'library') return prev;
      const target = normalized.find((s) => s.id === rightSourceId);
      if (!target) return new Set();
      return new Set(Array.from(prev).filter((idx) => idx < target.songIds.length));
    });

    showSuccess('Změny setlistů byly uloženy.');
  };

  // Library-only "Pouze nepoužité v setech" toggle (synced across filters, ignored in sets)
  const libraryFilterUnassigned = leftFilter.filterUnassigned || rightFilter.filterUnassigned;

  const handleToggleLibraryUnassigned = useCallback((checked: boolean) => {
    setLeftFilter((prev) => ({ ...prev, filterUnassigned: checked }));
    setRightFilter((prev) => ({ ...prev, filterUnassigned: checked }));
  }, []);

  // Global Search handlers (Lupa button + Windows-style results popup + click-to-open)
  const handleSubmitGlobalSearch = useCallback(() => {
    const q = searchDraft.trim();
    setSubmittedSearchQuery(q);
    setIsSearchPopupOpen(true);
  }, [searchDraft]);

  const handleClearGlobalSearch = useCallback(() => {
    setSearchDraft('');
    setSubmittedSearchQuery('');
    setIsSearchPopupOpen(false);
  }, []);

  const handleCloseSearchPopup = useCallback(() => {
    setIsSearchPopupOpen(false);
  }, []);

  const handleSelectSearchResult = useCallback(
    (item: GlobalSearchResultItem, openInLibrary: boolean = false) => {
      setIsSearchPopupOpen(false);
      const nonce = Date.now();

      if (!openInLibrary && item.kind === 'set' && item.setId && typeof item.songPosition === 'number') {
        const rowIndex = item.songPosition - 1;
        const targetSide: PaneSide =
          activePane === 'left' && resolvedLeftSourceId !== 'library'
            ? 'left'
            : activePane === 'right' && resolvedRightSourceId !== 'library'
            ? 'right'
            : resolvedLeftSourceId !== 'library'
            ? 'left'
            : resolvedRightSourceId !== 'library'
            ? 'right'
            : activePane;

        setActivePane(targetSide);
        if (targetSide === 'left') {
          setLeftSourceId(item.setId);
          setLeftFilter((prev) => ({ ...DEFAULT_SONG_FILTER, filterUnassigned: prev.filterUnassigned }));
          setLeftSelection(new Set([rowIndex]));
          setLeftRevealRequest({ rowKey: rowIndex, nonce });
          lastClickedVisibleIdxRef.current.left = rowIndex;
        } else {
          setRightSourceId(item.setId);
          setRightFilter((prev) => ({ ...DEFAULT_SONG_FILTER, filterUnassigned: prev.filterUnassigned }));
          setRightSelection(new Set([rowIndex]));
          setRightRevealRequest({ rowKey: rowIndex, nonce });
          lastClickedVisibleIdxRef.current.right = rowIndex;
        }
        return;
      }

      const targetSide: PaneSide =
        activePane === 'left' && resolvedLeftSourceId === 'library'
          ? 'left'
          : activePane === 'right' && resolvedRightSourceId === 'library'
          ? 'right'
          : resolvedRightSourceId === 'library'
          ? 'right'
          : resolvedLeftSourceId === 'library'
          ? 'left'
          : activePane;

      const currentPaneFilter = targetSide === 'left' ? leftFilter : rightFilter;
      const wouldHideUnassigned =
        libraryFilterUnassigned && assignedSongIds.has(item.songId);
      const needsFilterReset =
        wouldHideUnassigned ||
        !matchesSongFilter(item.song, item.songId, currentPaneFilter, assignedSongIds, true);

      setActivePane(targetSide);
      if (needsFilterReset) {
        if (wouldHideUnassigned) {
          setLeftFilter((prev) => ({ ...prev, filterUnassigned: false }));
          setRightFilter((prev) => ({ ...prev, filterUnassigned: false }));
        }
        if (targetSide === 'left') {
          setLeftFilter(DEFAULT_SONG_FILTER);
        } else {
          setRightFilter(DEFAULT_SONG_FILTER);
        }
      }

      if (targetSide === 'left') {
        setLeftSourceId('library');
        setLeftSelection(new Set([item.songId]));
        setLeftRevealRequest({ rowKey: item.songId, nonce });
        lastClickedVisibleIdxRef.current.left = null;
      } else {
        setRightSourceId('library');
        setRightSelection(new Set([item.songId]));
        setRightRevealRequest({ rowKey: item.songId, nonce });
        lastClickedVisibleIdxRef.current.right = null;
      }
    },
    [
      activePane,
      resolvedLeftSourceId,
      resolvedRightSourceId,
      leftFilter,
      rightFilter,
      libraryFilterUnassigned,
      assignedSongIds,
    ]
  );

  // Start fresh: clear main event name & date and create 1..9 + Lidovky + Zbytek
  const handleStartFresh = () => {
    recordHistory('Začít znovu');
    const freshSets = createDefaultSets(true, `set-${Date.now()}`);
    setEventName('');
    setEventDate('');
    setSets(freshSets);
    setLeftSourceId(freshSets[0].id);
    setRightSourceId('library');
    setLeftSelection(new Set());
    setRightSelection(new Set());
    lastClickedVisibleIdxRef.current = { left: null, right: null };
    showSuccess('Nový projekt připraven (1–9, Lidovky, Zbytek). Změnu lze vrátit šipkou Zpět.');
  };

  // Total Commander Keyboard Shortcuts (when no modal is open & focus not in an input)
  const anyModalOpen =
    isAdminPanelOpen ||
    isExportOpen ||
    isOsaExportOpen ||
    isImportModalOpen ||
    isDisplaySettingsOpen ||
    isSetlistManagerOpen ||
    pairingSong !== null ||
    inspectedSong !== null ||
    pendingDuplicate !== null ||
    pendingDeleteSet !== null;

  useEffect(() => {
    if (anyModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }

      if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        setActivePane((prev) => (prev === 'left' ? 'right' : 'left'));
      } else if (e.key === 'F5') {
        e.preventDefault();
        handleCopySelected();
      } else if (e.key === 'F6') {
        e.preventDefault();
        handleMoveSelected();
      } else if (e.key === 'F8' || e.key === 'Delete') {
        if (canRemove) {
          e.preventDefault();
          handleRemoveSelected();
        }
      } else if (e.key === 'Escape') {
        if (activeSelection.size > 0) {
          handleClearSelection();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        handleToggleSelectAll();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      } else if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))
      ) {
        e.preventDefault();
        handleRedo();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    anyModalOpen,
    handleCopySelected,
    handleMoveSelected,
    handleRemoveSelected,
    handleClearSelection,
    handleToggleSelectAll,
    handleUndo,
    handleRedo,
    canRemove,
    activeSelection.size,
  ]);

  // 5. Import Handlers for .mss and .xlsx files (100% preserved)
  const handleApplyImport = async (result: ImportResult) => {
    if ((result.sets && result.sets.length > 0) || result.eventName) {
      recordHistory('Import setlistu');
    }
    if (result.sets && result.sets.length > 0) {
      const normalizedSets = renumberSets(result.sets);
      setSets(normalizedSets);
      setLeftSourceId(normalizedSets[0].id);
      setRightSourceId('library');
      setLeftSelection(new Set());
      setRightSelection(new Set());
    }

    if (result.eventName) {
      setEventName(result.eventName);
    }
    setEventDate(result.eventDate || '');

    if (result.newSongs && result.newSongs.length > 0) {
      appendOrRemoveLibrarySongs((prevSongs) => {
        const songMap = new Map(prevSongs.map((s) => [s.id, s]));
        for (const s of result.newSongs) {
          songMap.set(s.id, s);
        }
        return Array.from(songMap.values());
      }, effectiveSelectedLibraryIds[0]);
    }

    if (result.unmatchedCount > 0) {
      showWarning(
        `Importováno ${result.sets.length} setů. ${result.matchedCount} skladeb napárováno, ${result.unmatchedCount} označeno v setu ke kontrole.`,
        'Import dokončen s upozorněním'
      );
    } else {
      showSuccess(
        `Úspěšně importováno ${result.sets.length} setů s ${result.totalSongs} skladbami (100% napárováno)!`,
        'Setlist byl načten'
      );
    }
  };

  const handleDirectFileImport = async (file: File) => {
    try {
      const fileName = file.name;
      const lower = fileName.toLowerCase();
      const usePepetoAliases = effectiveSelectedLibraryIds.includes(PRIMARY_PEPETO_LIBRARY_ID);

      let currentSongs = filteredLibrarySongs.length > 0 ? filteredLibrarySongs : allLibrarySongs;
      if (currentSongs.length === 0) {
        const saved = await storage.getSongs();
        if (saved && saved.length > 0 && usePepetoAliases) {
          currentSongs = saved;
        }
      }

      let result: ImportResult;
      if (lower.endsWith('.mss') || lower.endsWith('.xml')) {
        const text = await file.text();
        result = importMssText(text, currentSongs, fileName, usePepetoAliases);
      } else if (
        lower.endsWith('.xlsx') ||
        lower.endsWith('.xls') ||
        file.type.includes('spreadsheet') ||
        file.type.includes('excel')
      ) {
        const buffer = await file.arrayBuffer();
        result = await importXlsxBuffer(buffer, currentSongs, fileName, usePepetoAliases);
      } else {
        throw new Error('Nepodporovaný typ souboru. Zvolte soubor .mss (XML) nebo .xlsx (Excel).');
      }

      await handleApplyImport(result);
    } catch (err: any) {
      console.error('Direct file import error:', err);
      showError(err.message || 'Nastala chyba při importu souboru.', 'Chyba importu');
    }
  };

  // 5b. Load an existing .mss setlist from Google Drive for Admin editing & overwrite
  const handleLoadDriveSetlist = async (mssXml: string, fileName: string) => {
    try {
      const usePepetoAliases = effectiveSelectedLibraryIds.includes(PRIMARY_PEPETO_LIBRARY_ID);
      let currentSongs = allLibrarySongs.length > 0 ? allLibrarySongs : filteredLibrarySongs;
      if (currentSongs.length === 0 && usePepetoAliases) {
        const saved = await storage.getSongs();
        if (saved && saved.length > 0) {
          currentSongs = saved;
        } else {
          const bundled = getBundledDatabaseSongs();
          if (bundled.length > 0) {
            currentSongs = bundled;
          }
        }
      }

      const result = importMssText(mssXml, currentSongs, fileName, usePepetoAliases);
      await handleApplyImport(result);
      showSuccess(
        `Setlist „${fileName}“ byl načten z Google Disku. Po úpravě jej můžete přes Export MSS na Disk přepsat.`,
        'Načteno k opravě'
      );
    } catch (err: any) {
      showError(err?.message || 'Nepodařilo se načíst setlist z Google Disku.', 'Chyba načtení');
    }
  };

  // 6. Manual Song Pairing handler (100% preserved, with duplicate check)
  const handlePairSong = (tempId: number, targetMasterId: number) => {
    const targetSong = songsMap.get(targetMasterId);

    const executePair = () => {
      recordHistory('Spárování skladby');
      setSets((prevSets) =>
        prevSets.map((s) => ({
          ...s,
          songIds: s.songIds.map((id) => (id === tempId ? targetMasterId : id)),
        }))
      );

      if (tempId < 0) {
        setLibraries((prevLibs) => {
          const updatedLibs = prevLibs.map((lib) => ({
            ...lib,
            songs: lib.songs.filter((s) => s.id !== tempId),
          }));
          storage.saveLibraries(updatedLibs).catch(console.error);
          return updatedLibs;
        });
      }

      showSuccess(
        `Skladba byla úspěšně spárována s "${targetSong ? targetSong.pdf_title : `#${targetMasterId}`}".`,
        'Spárováno'
      );
    };

    const { conflicts } = findDuplicateSongConflicts([targetMasterId], sets, songsMap);
    if (conflicts.length === 0) {
      executePair();
      return;
    }

    const affectedSetNames = sets
      .filter((s) => s.songIds.includes(tempId))
      .map((s) => s.name);

    setPendingDuplicate({
      actionType: 'pair',
      targetSetName: affectedSetNames.join(', ') || detailTargetSet.name,
      conflicts,
      totalRequestedCount: 1,
      uniqueCount: 0,
      onConfirmAll: () => {
        setPendingDuplicate(null);
        executePair();
      },
    });
  };

  // 7. Export Generator & Silent Backend Drive Export
  const handleGenerateAndSave = async (
    overrideEventName?: string,
    overrideEventDate?: string,
    options?: { confirmOverwrite?: boolean; overrideToken?: string }
  ) => {
    const confirmOverwrite = options?.confirmOverwrite === true;
    const overrideToken = options?.overrideToken;
    const nextEventName = typeof overrideEventName === 'string' ? overrideEventName : eventName;
    const nextEventDate = typeof overrideEventDate === 'string' ? overrideEventDate : eventDate;
    if (typeof overrideEventName === 'string') {
      setEventName(overrideEventName);
    }
    if (typeof overrideEventDate === 'string') {
      setEventDate(overrideEventDate);
    }

    const yearResolution = resolveEventYear({
      eventDate: nextEventDate,
      eventName: nextEventName,
    });
    const safeName = composeEventFileBaseName(nextEventName, nextEventDate, 'Setlist');
    const pdfFileName = `${safeName}.pdf`;
    const mssFileName = `${safeName}.mss`;

    setIsExporting(true);
    setIsExportOpen(true);
    setDriveExportStatus({
      state: 'uploading',
      folderName: yearResolution.targetFolderName,
      mssFolderName: yearResolution.targetMssSubfolderName,
      resolvedYear: yearResolution.year,
    });

    const formatTime = () => `[${new Date().toLocaleTimeString('cs-CZ')}]`;

    const pushLog = (msg: string) => {
      setExportProgress((prev) => ({
        ...prev,
        logs: [...prev.logs, `${formatTime()} ${msg}`],
      }));
    };

    const updateStep = (
      stepId: string,
      status: 'in_progress' | 'done' | 'error',
      progress: number,
      label: string,
      desc?: string
    ) => {
      setExportProgress((prev) => ({
        ...prev,
        progress,
        stepId,
        stepLabel: label,
        steps: prev.steps.map((st) =>
          st.id === stepId ? { ...st, status, desc: desc || st.desc } : st
        ),
      }));
    };

    try {
      setExportProgress({
        progress: 5,
        stepId: 'prep',
        stepLabel: 'Zahajuji proces exportu...',
        steps: DEFAULT_EXPORT_PROGRESS.steps.map((s) => ({ ...s, status: 'pending' })),
        logs: [
          `${formatTime()} Zahájeno generování exportních souborů pro: ${safeName} → PDF: Playlisty / ${yearResolution.targetFolderName}, MSS: Playlisty / ${yearResolution.targetFolderName} / ${yearResolution.targetMssSubfolderName}`,
        ],
      });

      updateStep('prep', 'in_progress', 15, 'Příprava listů a ověřování skladeb...');
      const activeSets = sets.filter((s) => s.songIds.length > 0);
      pushLog(`Načteno ${activeSets.length} listů k exportu (celkem ${totalSetSongs} zařazených skladeb).`);
      await new Promise((r) => setTimeout(r, 220));
      updateStep('prep', 'done', 25, 'Data listů připravena');

      updateStep('pdf', 'in_progress', 35, 'Generuji barevné PDF pro pódium...');
      pushLog('Vykresluji tiskové stránky s českým fontem (CzechFont) a autentickými barvami...');
      const { blob: pdfBlob, dataUrl } = await generatePdf(
        nextEventName,
        sets,
        songsMap,
        nextEventDate
      );
      setExportedPdfBlob(pdfBlob);
      setExportedPdfDataUrl(dataUrl);
      pushLog(`✓ PDF arch vytvořen (${(pdfBlob.size / 1024).toFixed(1)} kB, A4 tabulkový formát).`);
      updateStep('pdf', 'done', 55, 'PDF arch vygenerován');
      await new Promise((r) => setTimeout(r, 200));

      updateStep('mss', 'in_progress', 65, 'Sestavuji MobileSheets XML strukturu...');
      pushLog('Generuji uzly <Setlist> a <Song> pro aplikaci MobileSheets...');
      const mssXml = generateMssXml(nextEventName, sets, songsMap, nextEventDate);
      setExportedMssXml(mssXml);
      const mssSize = new Blob([mssXml]).size;
      pushLog(`✓ XML kód (.mss) zkompilován (${(mssSize / 1024).toFixed(1)} kB, UTF-8).`);
      updateStep('mss', 'done', 75, 'MobileSheets XML hotovo');
      await new Promise((r) => setTimeout(r, 200));

      if (isOnline) {
        updateStep('drive_auth', 'in_progress', 82, 'Připojuji se ke Google Disku...');
        pushLog(
          `Ověřuji spojení a vyhledávám roční složku „Playlisty / ${yearResolution.targetFolderName}“ a podsložku „${yearResolution.targetMssSubfolderName}“...`
        );

        const reader = new FileReader();
        const base64Promise = new Promise<string>((resolve) => {
          reader.onloadend = () => resolve(reader.result as string);
          reader.readAsDataURL(pdfBlob);
        });
        const pdfBase64 = await base64Promise;

        updateStep('drive_auth', 'done', 88, 'Google Drive API připojeno');
        updateStep('drive_upload', 'in_progress', 92, `Ukládám do ${yearResolution.targetFolderName}...`);
        pushLog(
          `Odesílám PDF "${pdfFileName}" do „Playlisty / ${yearResolution.targetFolderName}“ a MSS "${mssFileName}" do „Playlisty / ${yearResolution.targetFolderName} / ${yearResolution.targetMssSubfolderName}“...`
        );

        const res = await fetch('/api/drive/export', {
          method: 'POST',
          headers: buildExportHeaders(overrideToken),
          body: JSON.stringify({
            fileName: mssFileName,
            mssXml,
            pdfBase64,
            eventName: nextEventName.trim() || safeName,
            eventDate: nextEventDate || undefined,
            confirmOverwrite,
          }),
        });

        const data = await res.json().catch(() => ({}));
        const resolvedFolder = data.folderName || yearResolution.targetFolderName;
        const resolvedMssFolder = data.mssFolderName || `${resolvedFolder}_mss`;
        const resolvedYear = data.resolvedYear || yearResolution.year;

        if (res.ok && data.success !== false) {
          pushLog(
            `✓ Úspěšně nahráno: PDF → „Playlisty / ${resolvedFolder}“, MSS → „Playlisty / ${resolvedFolder} / ${resolvedMssFolder}“ (ID souboru: ${data.mssFileId || 'export_ok'}).`
          );
          updateStep('drive_upload', 'done', 100, `Uloženo do ${resolvedFolder} (+ _mss)`);
          setDriveExportStatus({
            state: 'success',
            folderName: resolvedFolder,
            mssFolderName: resolvedMssFolder,
            resolvedYear,
            message:
              data.message ||
              `Setlist "${safeName}" byl uložen: PDF → „Playlisty / ${resolvedFolder}“, MSS → „Playlisty / ${resolvedFolder} / ${resolvedMssFolder}“!`,
          });
        } else if (
          res.status === 409 ||
          data.code === 'FILE_ALREADY_EXISTS' ||
          data.code === 'OVERWRITE_CONFIRMATION_REQUIRED'
        ) {
          const canOverwrite =
            data.canOverwrite === true || data.code === 'OVERWRITE_CONFIRMATION_REQUIRED';
          const conflictMsg =
            data.error ||
            data.message ||
            (canOverwrite
              ? `Setlist „${safeName}“ už ve složce „${resolvedFolder}“ na Google Disku existuje. Chcete stávající soubory přepsat, nebo setlist přejmenovat?`
              : `Setlist „${safeName}“ už ve složce „${resolvedFolder}“ na Google Disku existuje. S vaším PINem nelze existující soubory přepisovat – změňte název setlistu a zkuste export znovu.`);
          pushLog(`⚠️ ${conflictMsg}`);
          updateStep(
            'drive_upload',
            'error',
            100,
            'Setlist s tímto názvem už existuje',
            canOverwrite
              ? 'Vyberte, zda stávající soubory přepsat, nebo setlist přejmenovat'
              : 'Změňte název setlistu a zkuste export znovu'
          );
          setDriveExportStatus({
            state: 'conflict',
            folderName: resolvedFolder,
            mssFolderName: resolvedMssFolder,
            resolvedYear,
            message: conflictMsg,
            existingFiles: Array.isArray(data.existingFiles) ? data.existingFiles : undefined,
            canOverwrite,
          });
          return;
        } else {
          throw new Error(data.error || data.message || 'Server vrátil chybu při exportu.');
        }
      } else {
        updateStep('drive_auth', 'done', 88, 'Offline režim');
        updateStep('drive_upload', 'done', 100, 'Uloženo do lokální paměti');
        pushLog(
          `Offline režim: Export zařazen do lokální IndexedDB fronty (cíl po připojení: PDF → Playlisty / ${yearResolution.targetFolderName}, MSS → Playlisty / ${yearResolution.targetFolderName} / ${yearResolution.targetMssSubfolderName}).`
        );

        await storage.addPendingUpload({
          id: `upload-${Date.now()}-bundle`,
          eventName: nextEventName,
          eventDate: nextEventDate || undefined,
          targetFolderName: yearResolution.targetFolderName,
          fileName: mssFileName,
          fileType: 'bundle',
          blobData: new Blob([mssXml], { type: 'text/xml' }),
          pdfBlobData: pdfBlob,
          createdAt: Date.now(),
          status: 'pending',
        });

        setDriveExportStatus({
          state: 'offline_queued',
          folderName: yearResolution.targetFolderName,
          mssFolderName: yearResolution.targetMssSubfolderName,
          resolvedYear: yearResolution.year,
        });
      }
    } catch (err: any) {
      console.error('Export failed:', err);
      pushLog(`❌ Chyba: ${err.message || 'Chyba při exportu'}`);
      updateStep('drive_upload', 'error', 100, 'Chyba při exportu');
      setDriveExportStatus({
        state: 'error',
        folderName: yearResolution.targetFolderName,
        mssFolderName: yearResolution.targetMssSubfolderName,
        resolvedYear: yearResolution.year,
        message: err.message || 'Chyba při ukládání na Google Disk.',
      });
    } finally {
      setIsExporting(false);
    }
  };

  // Quick downloads
  const handleQuickDownloadPdf = async () => {
    const { blob } = await generatePdf(eventName, sets, songsMap, eventDate);
    const safeName = composeEventFileBaseName(eventName, eventDate, 'Setlist');
    downloadFile(blob, `${safeName}.pdf`, 'application/pdf');
  };

  const handleQuickDownloadMss = () => {
    const xml = generateMssXml(eventName, sets, songsMap, eventDate);
    const safeName = composeEventFileBaseName(eventName, eventDate, 'Setlist');
    downloadFile(xml, `${safeName}.mss`, 'text/xml');
  };

  // 8. OSA Playlist PDF Export (exclusively to Google Drive "Playlisty / Osa seznam" folder)
  const handleGenerateOsaList = async (
    overrideEventName?: string,
    overrideEventDate?: string,
    options?: { confirmOverwrite?: boolean; overrideToken?: string }
  ) => {
    const confirmOverwrite = options?.confirmOverwrite === true;
    const overrideToken = options?.overrideToken;
    const rawEventName = typeof overrideEventName === 'string' ? overrideEventName : eventName;
    const nextEventDate = typeof overrideEventDate === 'string' ? overrideEventDate : eventDate;
    if (typeof overrideEventName === 'string') {
      setEventName(overrideEventName);
    }
    if (typeof overrideEventDate === 'string') {
      setEventDate(overrideEventDate);
    }

    const trimmedEvent = rawEventName.trim();
    if (!trimmedEvent) {
      showWarning(
        'Nejprve vyplňte název akce (pole Setlist v horní liště), aby se soubor pojmenoval „Seznam pro OSA - název akce“.',
        'Chybí název akce'
      );
      document.getElementById('eventNameInput')?.focus();
      return;
    }

    const previewRows = buildOsaSongRows(sets, songsMap);
    if (previewRows.length === 0) {
      showWarning(
        'Aktuální setlist neobsahuje žádné skladby pro vygenerování seznamu pro OSA.',
        'Prázdný setlist'
      );
      return;
    }

    const targetBaseName = buildOsaFileBaseName(trimmedEvent, nextEventDate);
    setIsExporting(true);
    setOsaExportRows(previewRows);
    setOsaFileName(`${targetBaseName}.pdf`);
    setIsOsaExportOpen(true);
    setOsaDriveStatus({ state: 'generating', folderName: 'Osa seznam' });

    try {
      const { blob, fileBaseName, fileName, rows } = await generateOsaPdf(
        trimmedEvent,
        sets,
        songsMap,
        nextEventDate
      );
      setOsaExportRows(rows);
      setOsaFileName(fileName);

      if (isOnline) {
        setOsaDriveStatus({ state: 'uploading', folderName: 'Osa seznam' });

        const pdfBase64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(reader.error || new Error('Nepodařilo se načíst PDF data.'));
          reader.readAsDataURL(blob);
        });

        const res = await fetch('/api/drive/export', {
          method: 'POST',
          headers: buildExportHeaders(overrideToken),
          body: JSON.stringify({
            fileName: fileBaseName,
            pdfBase64,
            pdfOnly: true,
            eventName: trimmedEvent,
            eventDate: nextEventDate || undefined,
            confirmOverwrite,
          }),
        });

        const data = await res.json().catch(() => ({}));
        const resolvedOsaFolder = data.folderName || 'Osa seznam';
        if (
          res.status === 409 ||
          data.code === 'FILE_ALREADY_EXISTS' ||
          data.code === 'OVERWRITE_CONFIRMATION_REQUIRED'
        ) {
          const canOverwrite =
            data.canOverwrite === true || data.code === 'OVERWRITE_CONFIRMATION_REQUIRED';
          const conflictMsg =
            data.error ||
            data.message ||
            (canOverwrite
              ? `Soubor „${fileName}“ už ve složce „${resolvedOsaFolder}“ na Google Disku existuje. Chcete jej přepsat, nebo změnit název / datum akce?`
              : `Soubor „${fileName}“ už ve složce „${resolvedOsaFolder}“ na Google Disku existuje. Změňte prosím název akce a zkuste export znovu.`);
          setOsaDriveStatus({
            state: 'conflict',
            folderName: resolvedOsaFolder,
            message: conflictMsg,
            existingFiles: Array.isArray(data.existingFiles) ? data.existingFiles : undefined,
            canOverwrite,
          });
          return;
        }

        if (!res.ok || data.success === false) {
          throw new Error(
            data.error ||
              data.message ||
              'Server vrátil chybu při ukládání seznamu pro OSA na Google Disk.'
          );
        }

        setOsaDriveStatus({
          state: 'success',
          folderName: resolvedOsaFolder,
          message: data.message,
          updatedExisting: data.updatedExisting,
        });
        showSuccess(`Seznam „${fileName}“ byl uložen na Google Disk (${resolvedOsaFolder}).`, 'OSA seznam uložen');
      } else {
        await storage.addPendingUpload({
          id: `upload-${Date.now()}-osa`,
          eventName: trimmedEvent,
          eventDate: nextEventDate || undefined,
          targetFolderName: 'Osa seznam',
          fileName: fileBaseName,
          fileType: 'osa-pdf',
          blobData: blob,
          createdAt: Date.now(),
          status: 'pending',
        });

        setOsaDriveStatus({
          state: 'offline_queued',
          folderName: 'Osa seznam',
          message:
            'Jste offline. Seznam pro OSA byl zařazen do fronty a automaticky se uloží do složky Playlisty / Osa seznam po obnovení připojení.',
        });
      }
    } catch (err: any) {
      console.error('OSA export failed:', err);
      setOsaDriveStatus({
        state: 'error',
        folderName: 'Osa seznam',
        message: err?.message || 'Chyba při ukládání seznamu pro OSA na Google Disk.',
      });
    } finally {
      setIsExporting(false);
    }
  };

  // Re-verify Admin PIN inline when an older/offline Admin session lacks a verified server token
  const handleReverifyAdminAndOverwrite = async (
    pin: string,
    kind: 'bundle' | 'osa'
  ): Promise<{ success: boolean; error?: string }> => {
    const res = await login(pin);
    if (!res.success || res.role !== 'admin' || !res.token) {
      return {
        success: false,
        error: res.error || 'Zadaný PIN nemá práva administrátora pro přepis souborů.',
      };
    }

    if (kind === 'bundle') {
      void handleGenerateAndSave(undefined, undefined, {
        confirmOverwrite: true,
        overrideToken: res.token,
      });
    } else {
      void handleGenerateOsaList(undefined, undefined, {
        confirmOverwrite: true,
        overrideToken: res.token,
      });
    }

    return { success: true };
  };

  return (
    <div className="tc-app-shell bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col font-sans selection:bg-indigo-500/30 selection:text-indigo-900 dark:selection:text-indigo-200 transition-colors">
      {/* Row 1: Compact Header (Logo + Setlist Name & Date + Upravit sety + Combined Import/Export + Settings + Logout) */}
      <Header
        eventName={eventName}
        onEventNameChange={setEventName}
        eventDate={eventDate}
        onEventDateChange={setEventDate}
        role={role || 'user'}
        onLogout={logout}
        onGenerateAndSave={() => handleGenerateAndSave()}
        onGenerateOsaList={() => handleGenerateOsaList()}
        onQuickDownloadPdf={handleQuickDownloadPdf}
        onQuickDownloadMss={handleQuickDownloadMss}
        isExporting={isExporting}
        onDirectFileImport={handleDirectFileImport}
        onOpenImportModal={() => setIsImportModalOpen(true)}
        onOpenDisplaySettings={() => setIsDisplaySettingsOpen(true)}
        onOpenSetlistManager={() => setIsSetlistManagerOpen(true)}
      />

      {/* Sync feedback notification banner if any */}
      {syncMessage && (
        <div className="shrink-0 bg-indigo-100 dark:bg-indigo-900/80 border-b border-indigo-200 dark:border-indigo-700/50 py-1 px-4 text-center text-xs text-indigo-800 dark:text-indigo-200 font-semibold animate-fadeIn">
          {syncMessage}
        </div>
      )}

      {/* Row 2: Horizontally Scrollable Single-Line Setlist Tabs */}
      <SetTabs
        sets={sets}
        leftSourceId={resolvedLeftSourceId}
        rightSourceId={resolvedRightSourceId}
        activePane={activePane}
        onSelectSet={handleSelectSetFromTabs}
        onAddSet={handleAddSet}
        onDeleteSet={handleRequestDeleteSet}
      />

      {/* Row 3: Unified Total Commander Action, Search & Filter Bar (for Active Pane) */}
      <CommanderToolbar
        activePane={activePane}
        activeSourceLabel={activeData.sourceLabel}
        targetSourceLabel={targetData.sourceLabel}
        isActiveLibrary={activeData.isLibrary}
        selectedCount={selectedCount}
        visibleCount={activeData.rows.length}
        allVisibleSelected={allVisibleSelected}
        canCopy={canCopy}
        copyDisabledReason={copyDisabledReason}
        canMove={canMove}
        moveDisabledReason={moveDisabledReason}
        canMoveUp={canMoveUp}
        canMoveDown={canMoveDown}
        reorderDisabledReason={reorderDisabledReason}
        canRemove={canRemove}
        canInspect={selectedSingleSong !== null}
        unmatchedSelectedSong={unmatchedSelectedSong}
        undoCount={undoStack.length}
        redoCount={redoStack.length}
        lastUndoLabel={undoStack[undoStack.length - 1]?.label}
        lastRedoLabel={redoStack[redoStack.length - 1]?.label}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onCopy={handleCopySelected}
        onMove={handleMoveSelected}
        onMoveUp={handleMoveSelectedUp}
        onMoveDown={handleMoveSelectedDown}
        onRemove={handleRemoveSelected}
        onToggleSelectAll={handleToggleSelectAll}
        onClearSelection={handleClearSelection}
        onInspectSelected={() => {
          if (selectedSingleSong) setInspectedSong(selectedSingleSong);
        }}
        onPairSelected={(song) => setPairingSong(song)}
        onSwapPanes={handleSwapPanes}
        filter={activeFilter}
        onFilterChange={setActiveFilter}
        onResetFilters={() => {
          setLeftFilter((prev) => ({ ...prev, filterUnassigned: false }));
          setRightFilter((prev) => ({ ...prev, filterUnassigned: false }));
          setActiveFilter(DEFAULT_SONG_FILTER);
          handleSelectOnlyDefaultLibrary();
        }}
        libraryFilterUnassigned={libraryFilterUnassigned}
        onToggleLibraryUnassigned={handleToggleLibraryUnassigned}
        categoryOptions={categoryOptions}
        singers={singers}
        searchDraft={searchDraft}
        onSearchDraftChange={setSearchDraft}
        submittedSearchQuery={submittedSearchQuery}
        isSearchPopupOpen={isSearchPopupOpen}
        onSubmitGlobalSearch={handleSubmitGlobalSearch}
        onClearGlobalSearch={handleClearGlobalSearch}
        onCloseSearchPopup={handleCloseSearchPopup}
        globalSearchResults={globalSearchResults}
        onSelectSearchResult={handleSelectSearchResult}
        activeLibraryLabel={libraryOptionLabel}
        libraries={libraries}
        selectedLibraryIds={effectiveSelectedLibraryIds}
        onToggleLibrary={handleToggleLibrary}
        onSelectOnlyDefaultLibrary={handleSelectOnlyDefaultLibrary}
        onSelectAllLibraries={handleSelectAllLibraries}
      />

      {/* Main Dual-Pane Total Commander Workspace (side-by-side on Desktop & Tablet Landscape) */}
      <main className="tc-main-area flex-1 min-h-0 max-w-[1600px] w-full mx-auto p-2 sm:p-3">
        <div className="tc-panes-grid">
          {/* LEFT COMMANDER PANE */}
          <CommanderPane
            side="left"
            isActive={activePane === 'left'}
            sourceId={resolvedLeftSourceId}
            libraryOptionLabel={libraryOptionLabel}
            showLibraryBadges={showLibraryBadges}
            allSets={sets}
            totalLibraryCount={filteredLibrarySongs.length}
            totalSourceCount={leftPaneData.totalCount}
            rows={leftPaneData.rows}
            selectedKeys={leftSelection}
            hasFilter={leftPaneData.hasFilter}
            canDragReorder={!leftPaneData.isLibrary && !leftPaneData.hasFilter}
            targetSetSongIds={leftTargetSetSongIds}
            targetSetName={rightPaneData.setGroup?.name}
            assignedSongIds={assignedSongIds}
            revealRequest={leftRevealRequest}
            onActivate={() => setActivePane('left')}
            onChangeSource={(id) => handleChangePaneSource('left', id)}
            onToggleRow={(rowKey, visibleIndex, isShiftKey) =>
              handleToggleRow('left', rowKey, visibleIndex, isShiftKey)
            }
            onReorderSong={(oldIdx, newIdx) => handlePaneReorder('left', oldIdx, newIdx)}
            onOpenManualPair={setPairingSong}
            onClearFilter={() => {
              if (resolvedLeftSourceId === 'library') {
                setLeftFilter(DEFAULT_SONG_FILTER);
                setRightFilter((prev) => ({ ...prev, filterUnassigned: false }));
              } else {
                setLeftFilter((prev) => ({
                  ...DEFAULT_SONG_FILTER,
                  filterUnassigned: prev.filterUnassigned,
                }));
              }
            }}
            onSyncDatabase={() => handleSyncDatabase(true)}
          />

          {/* RIGHT COMMANDER PANE */}
          <CommanderPane
            side="right"
            isActive={activePane === 'right'}
            sourceId={resolvedRightSourceId}
            libraryOptionLabel={libraryOptionLabel}
            showLibraryBadges={showLibraryBadges}
            allSets={sets}
            totalLibraryCount={filteredLibrarySongs.length}
            totalSourceCount={rightPaneData.totalCount}
            rows={rightPaneData.rows}
            selectedKeys={rightSelection}
            hasFilter={rightPaneData.hasFilter}
            canDragReorder={!rightPaneData.isLibrary && !rightPaneData.hasFilter}
            targetSetSongIds={rightTargetSetSongIds}
            targetSetName={leftPaneData.setGroup?.name}
            assignedSongIds={assignedSongIds}
            revealRequest={rightRevealRequest}
            onActivate={() => setActivePane('right')}
            onChangeSource={(id) => handleChangePaneSource('right', id)}
            onToggleRow={(rowKey, visibleIndex, isShiftKey) =>
              handleToggleRow('right', rowKey, visibleIndex, isShiftKey)
            }
            onReorderSong={(oldIdx, newIdx) => handlePaneReorder('right', oldIdx, newIdx)}
            onOpenManualPair={setPairingSong}
            onClearFilter={() => {
              if (resolvedRightSourceId === 'library') {
                setRightFilter(DEFAULT_SONG_FILTER);
                setLeftFilter((prev) => ({ ...prev, filterUnassigned: false }));
              } else {
                setRightFilter((prev) => ({
                  ...DEFAULT_SONG_FILTER,
                  filterUnassigned: prev.filterUnassigned,
                }));
              }
            }}
            onSyncDatabase={() => handleSyncDatabase(true)}
          />
        </div>
      </main>

      {/* Offline Status Badge */}
      <OfflineIndicator />

      {/* Admin Panel Modal (Admin role only) */}
      {role === 'admin' && (
        <AdminPanelModal
          isOpen={isAdminPanelOpen}
          onClose={() => setIsAdminPanelOpen(false)}
          onTriggerSync={handleSyncDatabase}
          isSyncing={isSyncing}
          totalSongs={filteredLibrarySongs.length}
          libraries={libraries}
          selectedLibraryIds={effectiveSelectedLibraryIds}
          onLoadDriveSetlist={handleLoadDriveSetlist}
        />
      )}

      {/* Export & Drive Results Modal */}
      <ExportModal
        isOpen={isExportOpen}
        onClose={() => setIsExportOpen(false)}
        eventName={eventName}
        eventDate={eventDate}
        resolvedYearInfo={resolvedYearInfo}
        pdfBlob={exportedPdfBlob}
        pdfDataUrl={exportedPdfDataUrl}
        mssXml={exportedMssXml}
        sets={sets}
        songsMap={songsMap}
        isExporting={isExporting}
        exportProgress={exportProgress}
        driveStatus={driveExportStatus}
        role={role || 'user'}
        onRenameAndRetry={(newName, newDate) =>
          handleGenerateAndSave(newName, newDate, { confirmOverwrite: false })
        }
        onConfirmOverwrite={() =>
          handleGenerateAndSave(undefined, undefined, { confirmOverwrite: true })
        }
        onReverifyAdminAndOverwrite={(pin) => handleReverifyAdminAndOverwrite(pin, 'bundle')}
      />

      {/* OSA Export Modal (Drive-only export) */}
      <OsaExportModal
        isOpen={isOsaExportOpen}
        onClose={() => setIsOsaExportOpen(false)}
        onRetryUpload={() => handleGenerateOsaList()}
        onRenameAndRetry={(newName, newDate) =>
          handleGenerateOsaList(newName, newDate, { confirmOverwrite: false })
        }
        onConfirmOverwrite={() =>
          handleGenerateOsaList(undefined, undefined, { confirmOverwrite: true })
        }
        onReverifyAdminAndOverwrite={(pin) => handleReverifyAdminAndOverwrite(pin, 'osa')}
        role={role || 'user'}
        eventName={eventName}
        eventDate={eventDate}
        fileName={osaFileName}
        rows={osaExportRows}
        status={osaDriveStatus}
      />

      {/* Import Setlist Modal */}
      <ImportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        masterSongs={allLibrarySongs}
        usePepetoAliases={effectiveSelectedLibraryIds.includes(PRIMARY_PEPETO_LIBRARY_ID)}
        onApplyImport={handleApplyImport}
      />

      {/* Manual Song Pairing Modal */}
      <ManualPairModal
        isOpen={pairingSong !== null}
        onClose={() => setPairingSong(null)}
        unmatchedSong={pairingSong}
        masterSongs={allLibrarySongs}
        onPairSong={handlePairSong}
      />

      {/* Display Settings Modal (accessible to all users) */}
      <DisplaySettingsModal
        isOpen={isDisplaySettingsOpen}
        onClose={() => setIsDisplaySettingsOpen(false)}
        role={role || 'user'}
        totalMasterSongs={filteredLibrarySongs.length}
        isSyncing={isSyncing}
        onSyncDatabase={() => handleSyncDatabase(true)}
        onOpenAdminPanel={() => setIsAdminPanelOpen(true)}
      />

      {/* Song Detail (?) Modal */}
      <SongDetailModal
        song={inspectedSong}
        activeSetName={detailTargetSet.name}
        isInActiveSet={inspectedSong ? detailTargetSet.songIds.includes(inspectedSong.id) : false}
        onClose={() => setInspectedSong(null)}
        onAddSongToActiveSet={handleAddSongFromDetailModal}
      />

      {/* Setlist Manager Modal (Rename, Reorder, Color, Duplicate, Clear, Delete) */}
      <SetlistManagerModal
        isOpen={isSetlistManagerOpen}
        sets={sets}
        onClose={() => setIsSetlistManagerOpen(false)}
        onSaveSets={handleSaveManagedSets}
        onStartFresh={handleStartFresh}
      />

      {/* Duplicate Song Confirmation Modal */}
      <DuplicateSongModal
        confirmation={pendingDuplicate}
        onCancel={() => setPendingDuplicate(null)}
      />

      {/* Delete Set Confirmation Modal */}
      <DeleteSetConfirmModal
        targetSet={
          pendingDeleteSet
            ? {
                id: pendingDeleteSet.id,
                name: pendingDeleteSet.name,
                songCount: pendingDeleteSet.songIds.length,
              }
            : null
        }
        onConfirm={handleConfirmDeleteSet}
        onCancel={() => setPendingDeleteSetId(null)}
      />
    </div>
  );
}

export default function App() {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center text-slate-600 dark:text-slate-400 text-xs">
        <span className="w-5 h-5 rounded-full border-2 border-indigo-500 border-t-transparent animate-spin mr-2" />
        Načítám zabezpečení aplikace...
      </div>
    );
  }

  if (!isAuthenticated) {
    return <LoginScreen />;
  }

  return (
    <ToastProvider>
      <SetlistStudio />
    </ToastProvider>
  );
}
