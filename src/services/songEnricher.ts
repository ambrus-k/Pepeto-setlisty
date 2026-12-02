import bundledDbRaw from '../data/pepeto-songs-app-db.json';
import standaloneDbRaw from '../data/mss-libraries-metadata-db.json';
import type {
  PepetoSingerLegendItem,
  PepetoSongDatabase,
  Song,
  StandaloneLibrariesMetadataDatabase,
  StandaloneLibraryMetadataEntry,
} from '../types/index.ts';
import {
  extractSaxTag,
  isNotCommonlyPlayedLabel,
  matchColorToLegend,
  normalizeHexColor,
} from './parser.ts';

const bundledDb = bundledDbRaw as unknown as PepetoSongDatabase;
const standaloneDb = standaloneDbRaw as unknown as StandaloneLibrariesMetadataDatabase;
const GENERIC_SHEET_CATEGORY_RE = /^(seznam\b|list\s*\d+|sheet\s*\d+)/i;

function normalizeTitle(value?: string | null): string {
  if (!value) return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^\d{1,4}\s*[-–—.]?\s*/, '')
    .replace(/\s*[-–—]?\s*(?:alt|tenor|sopran|baryton)\s*sax.*$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function buildLookupMaps(dbSongs: Song[]) {
  const byId = new Map<number, Song>();
  const byMssTitle = new Map<string, Song>();
  const byCleanTitle = new Map<string, Song>();

  for (const entry of dbSongs) {
    if (typeof entry.id === 'number' && !byId.has(entry.id)) {
      byId.set(entry.id, entry);
    }
    if (entry.mss_title) {
      const key = entry.mss_title.trim().toLowerCase();
      if (!byMssTitle.has(key)) byMssTitle.set(key, entry);
    }
    const cleanKey = normalizeTitle(entry.cleanTitle || entry.pdf_title || entry.mss_title);
    if (cleanKey && !byCleanTitle.has(cleanKey)) {
      byCleanTitle.set(cleanKey, entry);
    }
  }

  return { byId, byMssTitle, byCleanTitle };
}

function findBestMatch(song: Song, maps: ReturnType<typeof buildLookupMaps>): Song | undefined {
  if (typeof song.id === 'number') {
    const byId = maps.byId.get(song.id);
    if (byId) return byId;
  }

  if (song.mss_title) {
    const byMss = maps.byMssTitle.get(song.mss_title.trim().toLowerCase());
    if (byMss) return byMss;
  }

  const normalized = normalizeTitle(song.cleanTitle || song.pdf_title || song.mss_title);
  if (normalized) {
    return maps.byCleanTitle.get(normalized);
  }

  return undefined;
}

/**
 * Merges live Drive/MSS/XLSX song records with rich metadata from the secondary database.
 * - Live Drive fields (id, mss_title, pdf_title, textColor, bgColor) stay authoritative.
 * - Singer & commonly-played status are dynamically derived from the song's live Excel bgColor
 *   against the live Excel legend (or bundled legend fallback), so any recoloring in Excel
 *   immediately updates badges and filters.
 * - Rich musical categories from the metadata DB are preserved (never replaced by Excel sheet names).
 */
export function enrichSongsWithDatabase(
  incomingSongs: Song[],
  externalDbSongs?: Song[],
  liveLegend?: PepetoSingerLegendItem[] | null
): Song[] {
  const bundledMaps = buildLookupMaps(bundledDb.songs || []);
  const externalMaps =
    externalDbSongs && externalDbSongs.length > 0
      ? buildLookupMaps(externalDbSongs)
      : null;

  const activeLegend =
    liveLegend && liveLegend.length > 0 ? liveLegend : bundledDb.singerLegend || [];

  return incomingSongs.map((song) => {
    const dbMatch =
      (externalMaps ? findBestMatch(song, externalMaps) : undefined) ||
      findBestMatch(song, bundledMaps);

    const liveBgColor = normalizeHexColor(song.bgColor || dbMatch?.bgColor, '#ffffff');
    const isUtility =
      song.isPlayableSong === false ||
      dbMatch?.isPlayableSong === false ||
      /^0+\s+seznam$/i.test((song.mss_title || '').trim()) ||
      song.id === 998 ||
      song.id === 999;

    const legendMatch = !isUtility ? matchColorToLegend(liveBgColor, activeLegend) : undefined;
    const liveSax =
      extractSaxTag(song.pdf_title) ||
      extractSaxTag(song.mss_title) ||
      song.pepeto?.sax ||
      dbMatch?.pepeto?.sax ||
      null;

    // Prefer rich musical category from DB over generic Excel sheet names ("Seznam - vybarvený")
    const incomingCat =
      song.category && !GENERIC_SHEET_CATEGORY_RE.test(song.category.trim())
        ? song.category
        : undefined;
    const resolvedCategory =
      dbMatch?.category ||
      incomingCat ||
      (legendMatch?.singer.toLowerCase().includes('lidovk') ? 'Lidovky' : undefined);

    const resolvedSinger = isUtility
      ? null
      : legendMatch?.singer || song.pepeto?.singer || dbMatch?.pepeto?.singer || null;

    const resolvedCommonlyPlayed = isUtility
      ? false
      : legendMatch
      ? !isNotCommonlyPlayedLabel(legendMatch.description || legendMatch.singer)
      : song.pepeto?.isCommonlyPlayed ?? dbMatch?.pepeto?.isCommonlyPlayed ?? true;

    const mergedPepeto = {
      ...(dbMatch?.pepeto || {}),
      ...(song.pepeto || {}),
      bgColor: liveBgColor,
      singer: resolvedSinger,
      isCommonlyPlayed: resolvedCommonlyPlayed,
      sax: liveSax,
    };

    if (!dbMatch) {
      return {
        ...song,
        bgColor: liveBgColor,
        category: resolvedCategory,
        isPlayableSong: !isUtility,
        pepeto: mergedPepeto,
      };
    }

    return {
      ...dbMatch,
      ...song,
      bgColor: liveBgColor,
      category: resolvedCategory,
      artist: song.artist || dbMatch.artist,
      musicAuthor: song.musicAuthor || dbMatch.musicAuthor || null,
      lyricsAuthor: song.lyricsAuthor || dbMatch.lyricsAuthor || null,
      arranger: song.arranger || dbMatch.arranger || null,
      note: song.note || dbMatch.note,
      fileName: song.fileName || dbMatch.mss_fileName || dbMatch.fileName,
      mss_fileName: song.mss_fileName || song.fileName || dbMatch.mss_fileName,
      mss_songId: song.mss_songId !== undefined ? song.mss_songId : dbMatch.mss_songId,
      isPlayableSong: !isUtility,
      pepeto: mergedPepeto,
    };
  });
}

export function getBundledDatabaseSongs(): Song[] {
  return bundledDb.songs || [];
}

export function getSingerLegend(): PepetoSingerLegendItem[] {
  return bundledDb.singerLegend || [];
}

export function hasRichMetadata(song: Song): boolean {
  return Boolean(
    song.aiDescription ||
      song.bpm ||
      song.energy ||
      song.tempoCategory ||
      (song.genres && song.genres.length > 0) ||
      (song.setlistRoles && song.setlistRoles.length > 0)
  );
}

interface StandaloneLibraryLookup {
  byMssTitle: Map<string, StandaloneLibraryMetadataEntry>;
  byFileName: Map<string, StandaloneLibraryMetadataEntry>;
  byCleanTitle: Map<string, StandaloneLibraryMetadataEntry>;
}

let cachedStandaloneIndex: {
  byLibrary: Map<string, StandaloneLibraryLookup>;
  globalByCleanTitle: Map<string, StandaloneLibraryMetadataEntry>;
  pepetoByCleanTitle: Map<string, StandaloneLibraryMetadataEntry>;
} | null = null;

const PEPETO_LEAK_RE = /pepeto|machys|kl[aá]rk|roudnice|vybarven[yý]|zp[ií]v[aá]\s+karel|zp[eě]v:/i;

function getStandaloneIndex() {
  if (cachedStandaloneIndex) return cachedStandaloneIndex;

  const byLibrary = new Map<string, StandaloneLibraryLookup>();
  const globalByCleanTitle = new Map<string, StandaloneLibraryMetadataEntry>();
  const pepetoByCleanTitle = new Map<string, StandaloneLibraryMetadataEntry>();

  for (const entry of standaloneDb.songs || []) {
    const libId = (entry.libraryId || '').trim();
    if (!libId) continue;
    let libMaps = byLibrary.get(libId);
    if (!libMaps) {
      libMaps = {
        byMssTitle: new Map(),
        byFileName: new Map(),
        byCleanTitle: new Map(),
      };
      byLibrary.set(libId, libMaps);
    }

    if (entry.mss_title) {
      const key = entry.mss_title.trim().toLowerCase();
      if (key && !libMaps.byMssTitle.has(key)) {
        libMaps.byMssTitle.set(key, entry);
      }
    }
    if (entry.mss_fileName) {
      const fnKey = entry.mss_fileName.trim().toLowerCase();
      if (fnKey && !libMaps.byFileName.has(fnKey)) {
        libMaps.byFileName.set(fnKey, entry);
      }
    }
    for (const titleCand of [entry.cleanTitle, entry.mss_title]) {
      const cleanKey = normalizeTitle(titleCand);
      if (cleanKey) {
        if (!libMaps.byCleanTitle.has(cleanKey)) {
          libMaps.byCleanTitle.set(cleanKey, entry);
        }
        if (entry.isPlayableSong !== false && !globalByCleanTitle.has(cleanKey)) {
          globalByCleanTitle.set(cleanKey, entry);
        }
      }
    }
  }

  for (const pep of bundledDb.songs || []) {
    if (pep.isPlayableSong === false) continue;
    const musicalNote =
      pep.tempoCategory && pep.bpm && pep.timeSignature && typeof pep.energy === 'number' && pep.danceability
        ? `${pep.originalArtist ? `Orig.: ${pep.originalArtist} | ` : ''}${pep.tempoCategory}, ${pep.bpm} BPM, ${pep.timeSignature}, energie ${pep.energy}/10 | Tanec: ${pep.danceability}`
        : undefined;
    const sanitizedEntry: StandaloneLibraryMetadataEntry = {
      libraryId: 'pepeto-musical-fallback',
      mss_title: pep.mss_title,
      cleanTitle: pep.cleanTitle ?? undefined,
      isPlayableSong: true,
      artist: pep.artist,
      originalArtist: pep.originalArtist ?? null,
      musicAuthor: pep.musicAuthor ?? null,
      lyricsAuthor: pep.lyricsAuthor ?? null,
      arranger: pep.arranger ?? null,
      year: pep.year ?? null,
      language: pep.language ?? null,
      songType: pep.songType ?? null,
      category: pep.category,
      genres: pep.genres,
      tempoCategory: pep.tempoCategory ?? null,
      bpm: pep.bpm ?? null,
      timeSignature: pep.timeSignature ?? null,
      energy: pep.energy ?? null,
      danceability: pep.danceability ?? null,
      danceStyles: pep.danceStyles,
      mood: pep.mood,
      vocalType: pep.vocalType ?? null,
      setlistRoles: pep.setlistRoles,
      audienceAppeal: pep.audienceAppeal ?? null,
      note: musicalNote,
      aiDescription:
        pep.aiDescription && !PEPETO_LEAK_RE.test(pep.aiDescription) ? pep.aiDescription : null,
      verifiedSource:
        pep.verifiedSource && !PEPETO_LEAK_RE.test(pep.verifiedSource) ? pep.verifiedSource : null,
      labelsCs: pep.labelsCs,
    };

    for (const cand of [pep.cleanTitle, pep.pdf_title, pep.mss_title]) {
      const cleanKey = normalizeTitle(cand);
      if (cleanKey && !pepetoByCleanTitle.has(cleanKey)) {
        pepetoByCleanTitle.set(cleanKey, sanitizedEntry);
      }
    }
  }

  cachedStandaloneIndex = { byLibrary, globalByCleanTitle, pepetoByCleanTitle };
  return cachedStandaloneIndex;
}

/**
 * Enriches standalone MobileSheets (.mss) library songs with verified musical metadata
 * without ever matching by ID/catalogNumber or injecting Pepeto Excel colors/singers.
 */
export function enrichStandaloneLibrarySongs(incomingSongs: Song[], libraryId?: string): Song[] {
  const { byLibrary, globalByCleanTitle, pepetoByCleanTitle } = getStandaloneIndex();

  return incomingSongs.map((song) => {
    const effectiveLibId = (libraryId || song.libraryId || '').trim();
    const libMaps = effectiveLibId ? byLibrary.get(effectiveLibId) : undefined;

    const mssKey = (song.mss_title || '').trim().toLowerCase();
    const fileKey = (song.mss_fileName || song.fileName || '').trim().toLowerCase();
    const cleanKey = normalizeTitle(song.cleanTitle || song.pdf_title || song.mss_title);

    const dbMatch =
      (mssKey ? libMaps?.byMssTitle.get(mssKey) : undefined) ||
      (fileKey ? libMaps?.byFileName.get(fileKey) : undefined) ||
      (cleanKey ? libMaps?.byCleanTitle.get(cleanKey) : undefined) ||
      (cleanKey ? globalByCleanTitle.get(cleanKey) : undefined) ||
      (cleanKey ? pepetoByCleanTitle.get(cleanKey) : undefined);

    const isUtilityByTitle = /^0+\s+(seznam|text\s+zah[aá]jen[ií])/i.test(
      (song.mss_title || '').trim()
    );
    const resolvedPlayable =
      dbMatch?.isPlayableSong !== undefined
        ? dbMatch.isPlayableSong
        : song.isPlayableSong !== undefined
        ? song.isPlayableSong && !isUtilityByTitle
        : !isUtilityByTitle;

    if (!dbMatch) {
      return {
        ...song,
        textColor: '#000000',
        bgColor: '#ffffff',
        isPlayableSong: resolvedPlayable,
      };
    }

    return {
      ...song,
      cleanTitle: dbMatch.cleanTitle ?? song.cleanTitle ?? null,
      artist: dbMatch.artist || song.artist,
      originalArtist:
        dbMatch.originalArtist !== undefined ? dbMatch.originalArtist : song.originalArtist ?? null,
      musicAuthor:
        dbMatch.musicAuthor !== undefined ? dbMatch.musicAuthor : song.musicAuthor ?? null,
      lyricsAuthor:
        dbMatch.lyricsAuthor !== undefined ? dbMatch.lyricsAuthor : song.lyricsAuthor ?? null,
      arranger: dbMatch.arranger !== undefined ? dbMatch.arranger : song.arranger ?? null,
      year: dbMatch.year !== undefined ? dbMatch.year : song.year ?? null,
      language: dbMatch.language !== undefined ? dbMatch.language : song.language ?? null,
      songType: dbMatch.songType !== undefined ? dbMatch.songType : song.songType ?? null,
      category: dbMatch.category || song.category,
      genres: dbMatch.genres && dbMatch.genres.length > 0 ? dbMatch.genres : song.genres,
      tempoCategory:
        dbMatch.tempoCategory !== undefined ? dbMatch.tempoCategory : song.tempoCategory ?? null,
      bpm: dbMatch.bpm !== undefined ? dbMatch.bpm : song.bpm ?? null,
      timeSignature:
        dbMatch.timeSignature !== undefined ? dbMatch.timeSignature : song.timeSignature ?? null,
      energy: dbMatch.energy !== undefined ? dbMatch.energy : song.energy ?? null,
      danceability:
        dbMatch.danceability !== undefined ? dbMatch.danceability : song.danceability ?? null,
      danceStyles:
        dbMatch.danceStyles && dbMatch.danceStyles.length > 0
          ? dbMatch.danceStyles
          : song.danceStyles,
      mood: dbMatch.mood && dbMatch.mood.length > 0 ? dbMatch.mood : song.mood,
      vocalType: dbMatch.vocalType !== undefined ? dbMatch.vocalType : song.vocalType ?? null,
      setlistRoles:
        dbMatch.setlistRoles && dbMatch.setlistRoles.length > 0
          ? dbMatch.setlistRoles
          : song.setlistRoles,
      audienceAppeal:
        dbMatch.audienceAppeal !== undefined ? dbMatch.audienceAppeal : song.audienceAppeal ?? null,
      note: dbMatch.note || song.note,
      aiDescription:
        dbMatch.aiDescription !== undefined ? dbMatch.aiDescription : song.aiDescription ?? null,
      verifiedSource:
        dbMatch.verifiedSource !== undefined ? dbMatch.verifiedSource : song.verifiedSource ?? null,
      labelsCs: dbMatch.labelsCs || song.labelsCs,
      textColor: '#000000',
      bgColor: '#ffffff',
      isPlayableSong: resolvedPlayable,
      pepeto: song.pepeto,
    };
  });
}
