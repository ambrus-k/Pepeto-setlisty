import { SetlistGroup, Song, getSongDisplayNumber } from '../types';
import { cleanTitleForPdf } from '../services/exportGenerator';

export const DEFAULT_LIDOVKY_SONG_IDS = [503, 518, 501, 506, 519, 514, 504, 523, 502];

export function isLidovkySetName(name: string): boolean {
  return name.toLowerCase().includes('lidovk');
}

export function isZbytekSetName(name: string): boolean {
  return name.toLowerCase().includes('zbytek');
}

export function isTrailingSpecialSet(set: Pick<SetlistGroup, 'name' | 'isFixed'>): boolean {
  return Boolean(set.isFixed || isLidovkySetName(set.name) || isZbytekSetName(set.name));
}

export function formatSetOrderNumber(index: number): string {
  return String(index + 1).padStart(2, '0');
}

export function extractSetCustomLabel(rawName: string): string {
  const trimmed = (rawName || '').trim();
  if (!trimmed) return '';
  if (/^\d+$/.test(trimmed) || /^(?:set(?:list)?|list)\s*\d+$/i.test(trimmed)) {
    return '';
  }

  const prefixMatch = trimmed.match(/^0*\d{1,3}(?:\s*[-–—]\s*|\s+)(.+)$/);
  if (prefixMatch) {
    const rest = prefixMatch[1].trim();
    if (!rest || /^\d+$/.test(rest) || /^(?:set(?:list)?|list)\s*\d+$/i.test(rest)) {
      return '';
    }
    return rest;
  }

  return trimmed;
}

export function composeNumberedSetName(index: number, customLabel?: string): string {
  const prefix = formatSetOrderNumber(index);
  const clean = (customLabel || '').trim();
  return clean ? `${prefix} ${clean}` : prefix;
}

export function renumberSets(sets: SetlistGroup[]): SetlistGroup[] {
  return sets.map((s, idx) => {
    const label = extractSetCustomLabel(s.name);
    const nextName = composeNumberedSetName(idx, label);
    if (s.name === nextName && s.isFixed === false) {
      return s;
    }
    return {
      ...s,
      name: nextName,
      isFixed: false,
    };
  });
}

export function resetSetNamesToDefault(sets: SetlistGroup[]): SetlistGroup[] {
  return sets.map((s, idx) => {
    const label = isLidovkySetName(s.name)
      ? 'Lidovky'
      : isZbytekSetName(s.name)
      ? 'Zbytek'
      : '';
    return {
      ...s,
      name: composeNumberedSetName(idx, label),
      isFixed: false,
    };
  });
}

/**
 * Creates the default setlist structure: 01..09, 10 Lidovky (with default folk songs), 11 Zbytek.
 * All sets have isFixed: false so any set (including Lidovky and Zbytek) can be deleted.
 */
export function createDefaultSets(isPepeto = true, idPrefix?: string): SetlistGroup[] {
  const makeId = (suffix: string) => (idPrefix ? `${idPrefix}-${suffix}` : `set-${suffix}`);

  const numbered: SetlistGroup[] = Array.from({ length: 9 }, (_, i) => ({
    id: makeId(String(i + 1)),
    name: formatSetOrderNumber(i),
    songIds: [],
    isFixed: false,
  }));

  if (!isPepeto) {
    return [
      ...numbered,
      {
        id: makeId('zbytek'),
        name: composeNumberedSetName(numbered.length, 'Zbytek'),
        isFixed: false,
        songIds: [],
        color: '#cbd5e1',
      },
    ];
  }

  return [
    ...numbered,
    {
      id: makeId('lidovky'),
      name: composeNumberedSetName(numbered.length, 'Lidovky'),
      isFixed: false,
      songIds: [...DEFAULT_LIDOVKY_SONG_IDS],
      color: '#fef08a',
    },
    {
      id: makeId('zbytek'),
      name: composeNumberedSetName(numbered.length + 1, 'Zbytek'),
      isFixed: false,
      songIds: [],
      color: '#cbd5e1',
    },
  ];
}

/**
 * Generates the next sequential 2-digit set name based on existing sets count.
 */
export function getNextSetName(sets: Pick<SetlistGroup, 'name'>[]): string {
  return formatSetOrderNumber(sets.length);
}

export interface DuplicateConflictItem {
  songId: number;
  songTitle: string;
  songNumberLabel: string;
  existingSetNames: string[];
}

export interface DuplicateCheckResult {
  conflicts: DuplicateConflictItem[];
  duplicateSongIdSet: Set<number>;
  uniqueSongIds: number[];
}

/**
 * Checks whether any song IDs being inserted already exist in any setlist across setsToCheck.
 */
export function findDuplicateSongConflicts(
  songIdsToInsert: number[],
  setsToCheck: SetlistGroup[],
  songsMap: Map<number, Song>
): DuplicateCheckResult {
  const songToSetNames = new Map<number, string[]>();

  for (const set of setsToCheck) {
    for (const id of set.songIds) {
      let list = songToSetNames.get(id);
      if (!list) {
        list = [];
        songToSetNames.set(id, list);
      }
      if (!list.includes(set.name)) {
        list.push(set.name);
      }
    }
  }

  const conflicts: DuplicateConflictItem[] = [];
  const seenConflictIds = new Set<number>();
  const duplicateSongIdSet = new Set<number>();
  const uniqueSongIds: number[] = [];

  for (const songId of songIdsToInsert) {
    const existingSetNames = songToSetNames.get(songId);
    if (existingSetNames && existingSetNames.length > 0) {
      duplicateSongIdSet.add(songId);
      if (!seenConflictIds.has(songId)) {
        seenConflictIds.add(songId);
        const song = songsMap.get(songId);
        const displayNumber = song ? getSongDisplayNumber(song) : songId;
        const songNumberLabel = displayNumber < 0 ? '?' : `#${displayNumber}`;
        const songTitle = song
          ? cleanTitleForPdf(song.pdf_title, displayNumber)
          : songId < 0
          ? 'Neznámá skladba'
          : `Skladba #${songId}`;

        conflicts.push({
          songId,
          songTitle,
          songNumberLabel,
          existingSetNames: [...existingSetNames],
        });
      }
    } else {
      uniqueSongIds.push(songId);
    }
  }

  return {
    conflicts,
    duplicateSongIdSet,
    uniqueSongIds,
  };
}
