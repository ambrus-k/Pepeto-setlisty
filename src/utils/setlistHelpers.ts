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

/**
 * Creates the default setlist structure: 1, 2, 3, 4, 5, 6, 7, 8, 9, Lidovky (with default folk songs), Zbytek.
 * All sets have isFixed: false so any set (including Lidovky and Zbytek) can be deleted.
 */
export function createDefaultSets(isPepeto = true, idPrefix?: string): SetlistGroup[] {
  const makeId = (suffix: string) => (idPrefix ? `${idPrefix}-${suffix}` : `set-${suffix}`);

  const numbered: SetlistGroup[] = Array.from({ length: 9 }, (_, i) => ({
    id: makeId(String(i + 1)),
    name: String(i + 1),
    songIds: [],
    isFixed: false,
  }));

  if (!isPepeto) {
    return [
      ...numbered,
      {
        id: makeId('zbytek'),
        name: 'Zbytek',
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
      name: 'Lidovky',
      isFixed: false,
      songIds: [...DEFAULT_LIDOVKY_SONG_IDS],
      color: '#fef08a',
    },
    {
      id: makeId('zbytek'),
      name: 'Zbytek',
      isFixed: false,
      songIds: [],
      color: '#cbd5e1',
    },
  ];
}

/**
 * Generates the next available numeric set name (e.g. "10") based on existing set names.
 */
export function getNextSetName(sets: Pick<SetlistGroup, 'name'>[]): string {
  const existingNames = new Set(sets.map((s) => s.name.trim()));
  let maxNum = 0;

  for (const s of sets) {
    const trimmed = s.name.trim();
    if (/^\d+$/.test(trimmed)) {
      const val = parseInt(trimmed, 10);
      if (val > maxNum) maxNum = val;
    } else {
      const legacyMatch = trimmed.match(/^set(?:list)?\s+(\d+)$/i);
      if (legacyMatch) {
        const val = parseInt(legacyMatch[1], 10);
        if (val > maxNum) maxNum = val;
      }
    }
  }

  let candidate = Math.max(1, maxNum + 1);
  while (existingNames.has(String(candidate))) {
    candidate++;
  }
  return String(candidate);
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
