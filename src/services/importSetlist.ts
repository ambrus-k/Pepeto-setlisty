import * as XLSX from 'xlsx';
import { DOMParser as XmlDomParser } from '@xmldom/xmldom';
import type { Song, SetlistGroup } from '../types/index.ts';
import {
  cleanSongTitle,
  calculateTitleSimilarity,
  extractTitleVariants,
  cleanDisplayTitle,
  normalizeHexColor,
} from './parser';
import { parseExcelAllStyles } from './excelStyleParser';
import { composeEventFileBaseName, splitEventNameAndDate } from '../utils/eventMetadata.ts';
import { composeNumberedSetName, extractSetCustomLabel } from '../utils/setlistHelpers.ts';
import { normalizeSearchText } from '../utils/songFilters.ts';

export interface UnmatchedSongItem {
  tempId: number;
  originalTitle: string;
  setName: string;
  setIndex: number;
}

export interface ImportResult {
  success: boolean;
  fileType: 'mss' | 'xlsx';
  fileName: string;
  eventName: string;
  eventDate?: string;
  sets: SetlistGroup[];
  newSongs: Song[];
  totalSongs: number;
  matchedCount: number;
  unmatchedCount: number;
  unmatchedList: UnmatchedSongItem[];
  warnings: string[];
}

// Known Czech Lidovky aliases in Pepeto repertoire (Excel visual name <-> Master MSS name)
const LIDOVKY_ALIASES: Record<number, { mssAlias: string; visualAlias: string }> = {
  501: { mssAlias: 'jetelíček u vody', visualAlias: 'jetelíček u vody' },
  502: { mssAlias: 'škodovka', visualAlias: 'škoda lásky' },
  503: { mssAlias: 'sova', visualAlias: 'sova' },
  504: { mssAlias: 'od tábora až k nám', visualAlias: 'od tábora' },
  505: { mssAlias: 'na břehu blanice', visualAlias: 'na břehu blanice' },
  506: { mssAlias: 'letěla husa', visualAlias: 'letěla husička' },
  507: { mssAlias: 'seděla pod borovic', visualAlias: 'seděla pod borovicí' },
  508: { mssAlias: 'včera jsem tě čeka', visualAlias: 'včera jsem tě čekal' },
  509: { mssAlias: 'co jste hasiči', visualAlias: 'co jste hasiči' },
  510: { mssAlias: 'sokolíci', visualAlias: 'sokolíci' },
  511: { mssAlias: 'nemelem', visualAlias: 'nemelem' },
  512: { mssAlias: 'šel dráteník', visualAlias: 'šel dráteník' },
  513: { mssAlias: 'chasa mladá', visualAlias: 'chasa mladá' },
  514: { mssAlias: 'zajíc', visualAlias: 'já jsem ten zajíček' },
  515: { mssAlias: 'slepice kropenatá', visualAlias: 'slepice kropenatá' },
  516: { mssAlias: 'když jsem šel včer', visualAlias: 'když jsem šel včera' },
  517: { mssAlias: 'hezky od podlahy', visualAlias: 'hezky od podlahy' },
  518: { mssAlias: 'moje česká vlast', visualAlias: 'moje česká vlast' },
  519: { mssAlias: 'ten večer', visualAlias: 'ten večer májový' },
  520: { mssAlias: 'u studánky + vezmi', visualAlias: 'u studánky' },
  521: { mssAlias: 'když jsem šel od v', visualAlias: 'když jsem šel od vás' },
  522: { mssAlias: 'na pankráci', visualAlias: 'na pankráci' },
  523: { mssAlias: 'včera jsem byl', visualAlias: 'včera jsem byl u muziky' },
  524: { mssAlias: 'na louce sedlák se', visualAlias: 'na louce sedlák' },
  525: { mssAlias: 'malý hošík', visualAlias: 'malý hošík' },
  526: { mssAlias: 'garnizon', visualAlias: 'garnizon' },
  527: { mssAlias: 'cikánka', visualAlias: 'cikánka' },
  528: { mssAlias: 'čtyři páry', visualAlias: 'čtyři páry' },
  550: { mssAlias: 'country směs', visualAlias: 'country směs' },
};

/**
 * Cleans an imported song title specifically removing extra instrumentation suffixes:
 * - Redundant trailing ellipsis ("...")
 * - Saxophone annotations ("- ALT Sax", "- TENOR Sax", "alt sax", "alto sax")
 * - Instrument tags (" - Guitar", "_kyt", " text", "_alt", "_tenor", "_vocal")
 * - Extra punctuation and duplicate whitespace
 */
export function cleanExcelTitle(raw: string): string {
  if (!raw) return '';
  let str = String(raw).trim();

  // 1. Remove trailing ellipsis e.g. "Shrek - It Is You ... - ALT Sax" -> "Shrek - It Is You"
  str = str.replace(/\s*\.{2,}\s*/g, ' ');

  // 2. Remove saxophone annotations
  str = str.replace(/[-_–—/]?\s*(?:alt|tenor|alto|sopran|bariton)?\s*(?:sax|saxophone|saxofon)[a-z0-9]*/gi, ' ');

  // 3. Remove common instrument & format suffixes
  str = str.replace(/[-_–—/]?\s*(?:electric\s*guitar|guitar|kytara|akustika|basa|bass|bicí|drums|klávesy|keys|vocal|vokál|vok|text)\b[a-z0-9]*/gi, ' ');
  str = str.replace(/_\w+/g, ' ');

  // 4. Collapse spaces
  return str.trim().replace(/\s+/g, ' ');
}

/**
 * Helper to get XML tag content case-insensitively
 */
function getTagText(parent: any, tagName: string): string {
  if (!parent) return '';
  const exact = parent.getElementsByTagName ? parent.getElementsByTagName(tagName)[0] : null;
  if (exact && exact.textContent) return exact.textContent.trim();

  // Case-insensitive search through children
  if (parent.children) {
    for (let i = 0; i < parent.children.length; i++) {
      const child = parent.children[i];
      if (child.tagName && child.tagName.toLowerCase() === tagName.toLowerCase()) {
        return child.textContent?.trim() || '';
      }
    }
  }
  return '';
}

/**
 * Matches a song (from ID and/or title) against the master song catalog.
 */
export function matchSongToMaster(
  rawId: number | undefined,
  rawTitle: string,
  masterSongs: Song[],
  usePepetoAliases: boolean = true
): {
  matchedSong?: Song;
  confidence: number;
  matchType: 'exact_id' | 'id_plus_title' | 'alias' | 'fuzzy_title' | 'none';
} {
  const cleanedInput = cleanSongTitle(cleanExcelTitle(rawTitle));
  const variants = extractTitleVariants(cleanExcelTitle(rawTitle));

  // 1. Check direct ID match if rawId is present
  if (rawId !== undefined && rawId > 0) {
    const idCandidate = masterSongs.find((s) => s.id === rawId);
    if (idCandidate) {
      // Check Lidovky alias dictionary (Pepeto repertoire only)
      const lidovkyInfo = usePepetoAliases ? LIDOVKY_ALIASES[rawId] : undefined;
      if (lidovkyInfo) {
        return { matchedSong: idCandidate, confidence: 1.0, matchType: 'alias' };
      }

      // Check title similarity with ID candidate
      const cleanMss = cleanSongTitle(idCandidate.mss_title);
      const cleanPdf = cleanSongTitle(idCandidate.pdf_title);
      const sim = Math.max(
        calculateTitleSimilarity(cleanedInput, cleanMss),
        calculateTitleSimilarity(cleanedInput, cleanPdf)
      );

      // If ID matches and title has reasonable similarity (or no conflict), accept!
      if (sim >= 0.20 || !cleanedInput) {
        return {
          matchedSong: idCandidate,
          confidence: 1.0,
          matchType: sim > 0.6 ? 'id_plus_title' : 'exact_id',
        };
      }
    }
  }

  // 2. High-confidence fuzzy title matching across the entire master database
  if (cleanedInput && masterSongs.length > 0) {
    let bestCandidate: Song | undefined;
    let highestScore = 0;

    for (const master of masterSongs) {
      const cleanMss = cleanSongTitle(master.mss_title);
      const cleanPdf = cleanSongTitle(master.pdf_title);
      const masterVariants = extractTitleVariants(master.mss_title);

      let score = Math.max(
        calculateTitleSimilarity(cleanedInput, cleanMss),
        calculateTitleSimilarity(cleanedInput, cleanPdf)
      );

      // Check title variants (e.g. segments around hyphens)
      for (const vIn of variants) {
        for (const vM of masterVariants) {
          const vScore = calculateTitleSimilarity(vIn, vM);
          if (vScore > score) {
            score = vScore;
          }
        }
      }

      // Check Lidovky aliases (Pepeto repertoire only)
      if (usePepetoAliases && LIDOVKY_ALIASES[master.id]) {
        const visualClean = cleanSongTitle(LIDOVKY_ALIASES[master.id].visualAlias);
        const aliasSim = calculateTitleSimilarity(cleanedInput, visualClean);
        if (aliasSim > score) score = aliasSim;
      }

      if (score > highestScore) {
        highestScore = score;
        bestCandidate = master;
      }
    }

    if (bestCandidate && highestScore >= 0.70) {
      return {
        matchedSong: bestCandidate,
        confidence: highestScore,
        matchType: 'fuzzy_title',
      };
    }
  }

  return { confidence: 0, matchType: 'none' };
}

/**
 * Detects an internal event name from MSS <Name> tags when the filename is missing/generic
 * or when all sets share the same event wrapper.
 */
function detectEventNameCandidateFromSetNames(rawSetNames: string[]): string {
  const plainCounts = new Map<string, { raw: string; count: number }>();

  for (const raw of rawSetNames) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    // 1. Legacy dashed format: "01 Oleško 22.08.2026 - Set 1" or "... - Lidovky"
    const dashMatch = trimmed.match(
      /^\d{1,3}\s+(.+?)\s*[-–—]\s*(?:Set(?:list)?\s*\d+|List\s*\d+|\d+|Lidovky|Zbytek)$/i
    );
    if (dashMatch && dashMatch[1] && dashMatch[1].trim().length > 2) {
      return dashMatch[1].trim();
    }

    // 2. New format with Lidovky/Zbytek prefix: "09 - Lidovky - Dobříň 13.02.2027" or "09 Lidovky Dobříň 13.02.2027"
    const specialPrefixMatch = trimmed.match(
      /^\d{1,3}(?:\s*[-–—]\s*|\s+)(?:Lidovky|Zbytek)(?:\s*[-–—]\s*|\s+)(.+)$/i
    );
    if (specialPrefixMatch && specialPrefixMatch[1] && specialPrefixMatch[1].trim().length > 2) {
      return specialPrefixMatch[1].trim();
    }

    // 3. Repeated plain suffix after leading set number: "01 - Dobříň 13.02.2027" or "01 Dobříň 13.02.2027"
    const stripped = trimmed.replace(/^\d{1,3}(?:\s*[-–—]\s*|\s+)/, '').trim();
    if (
      stripped.length > 2 &&
      !/^(?:set(?:list)?\s*\d+|list\s*\d+|\d+|lidovk[ay]?|zbytek)$/i.test(stripped)
    ) {
      const key = normalizeSearchText(stripped);
      const prev = plainCounts.get(key);
      if (prev) {
        prev.count += 1;
      } else {
        plainCounts.set(key, { raw: stripped, count: 1 });
      }
    }
  }

  for (const entry of plainCounts.values()) {
    if (entry.count >= 2) {
      return entry.raw;
    }
  }

  return '';
}

function normalizePhraseWhitespace(value: string): string {
  return normalizeSearchText(value).replace(/\s+/g, ' ').trim();
}

function matchesKnownEventPhrase(candidate: string, knownPhrases: string[]): boolean {
  const normCand = normalizePhraseWhitespace(candidate);
  if (!normCand) return false;

  const splitCand = splitEventNameAndDate(candidate);
  const normCandBase = normalizePhraseWhitespace(splitCand.eventName);

  for (const phrase of knownPhrases) {
    const normPhrase = normalizePhraseWhitespace(phrase);
    if (!normPhrase) continue;
    if (normCand === normPhrase) return true;

    const splitPhrase = splitEventNameAndDate(phrase);
    const normPhraseBase = normalizePhraseWhitespace(splitPhrase.eventName);
    if (normCandBase && normPhraseBase && normCandBase === normPhraseBase) {
      if (!splitCand.eventDate || !splitPhrase.eventDate || splitCand.eventDate === splitPhrase.eventDate) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Extracts only the genuine custom set label from a MobileSheets <Name> tag,
 * ensuring the main event/playlist name never leaks into individual set names.
 */
function extractImportedMssSetCustomLabel(rawSetName: string, knownPhrases: string[]): string {
  const trimmed = (rawSetName || '').trim();
  if (!trimmed || /^\d+$/.test(trimmed) || /^(?:set(?:list)?|list)\s*\d+$/i.test(trimmed)) {
    return '';
  }

  const leadMatch = trimmed.match(/^0*\d{1,3}(?:\s*[-–—]\s*|\s+)(.+)$/);
  const rest = leadMatch ? leadMatch[1].trim() : trimmed;
  if (!rest || /^\d+$/.test(rest) || /^(?:set(?:list)?|list)\s*\d+$/i.test(rest)) {
    return '';
  }

  // 1. Exact match with main event name -> pure numbered set (no custom label)
  if (matchesKnownEventPhrase(rest, knownPhrases)) {
    return '';
  }

  // 2. Dashed wrapper: "Event - Set 1" / "Event - Lidovky" / "Dechovka - Event"
  const dashSplitMatch = rest.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dashSplitMatch) {
    const leftPart = dashSplitMatch[1].trim();
    const rightPart = dashSplitMatch[2].trim();
    if (matchesKnownEventPhrase(leftPart, knownPhrases)) {
      return extractSetCustomLabel(rightPart);
    }
    if (matchesKnownEventPhrase(rightPart, knownPhrases)) {
      return extractSetCustomLabel(leftPart);
    }
  }

  // 3. Space-separated wrapper: "Dechovka Dobříň 13.02.2027" or "Lidovky Dobříň 13.02.2027"
  const words = rest.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    for (let i = 1; i < words.length; i++) {
      const prefix = words.slice(0, i).join(' ').replace(/[\s\-–—]+$/, '').trim();
      const suffix = words.slice(i).join(' ').replace(/^[\s\-–—]+/, '').trim();

      if (suffix && matchesKnownEventPhrase(suffix, knownPhrases)) {
        return extractSetCustomLabel(prefix);
      }
      if (prefix && matchesKnownEventPhrase(prefix, knownPhrases)) {
        return extractSetCustomLabel(suffix);
      }
    }
  }

  // 4. Genuine custom/foreign set name from the .mss file
  return extractSetCustomLabel(rest);
}

/**
 * Parses MobileSheets (.mss) XML file with full support for any number of <Setlist> and <Song> nodes.
 */
export function importMssText(
  xmlText: string,
  masterSongs: Song[],
  defaultFileName: string = 'Importovaný setlist',
  usePepetoAliases: boolean = true
): ImportResult {
  let parser: any;
  if (typeof window !== 'undefined' && typeof window.DOMParser !== 'undefined') {
    parser = new window.DOMParser();
  } else {
    parser = new XmlDomParser();
  }

  const xmlDoc = parser.parseFromString(xmlText, 'text/xml');
  const parserError = xmlDoc.getElementsByTagName('parsererror')[0];
  if (parserError) {
    throw new Error(`Chyba syntaxe XML: ${parserError.textContent?.trim() || 'Neplatný soubor .mss'}`);
  }

  // Find all <Setlist> nodes (case-insensitive)
  let setlistNodes = Array.from(xmlDoc.getElementsByTagName('Setlist'));
  if (setlistNodes.length === 0) {
    setlistNodes = Array.from(xmlDoc.getElementsByTagName('setlist'));
  }
  if (setlistNodes.length === 0 && xmlDoc.documentElement.tagName.toLowerCase() === 'setlist') {
    setlistNodes = [xmlDoc.documentElement];
  }

  if (setlistNodes.length === 0) {
    throw new Error('V souboru .mss nebyl nalezen žádný uzel <Setlist>.');
  }

  const rawSetNames = setlistNodes.map(
    (setNode: any, setIdx: number) => getTagText(setNode, 'Name') || String(setIdx + 1)
  );
  const fileStem = defaultFileName.replace(/\.(mss|xml)$/i, '').trim();
  const isGenericFileStem = !fileStem || /^importovan[yý]\s+setlist$/i.test(fileStem);
  const eventNameCandidate = detectEventNameCandidateFromSetNames(rawSetNames);

  const rawCleanEventName =
    (!isGenericFileStem ? fileStem : '') ||
    eventNameCandidate ||
    'Importovaný setlist';
  const splitFromPrimary = splitEventNameAndDate(rawCleanEventName);
  const splitFromCandidate = eventNameCandidate ? splitEventNameAndDate(eventNameCandidate) : { eventName: '' };
  const splitFromFile = splitEventNameAndDate(defaultFileName);
  const cleanEventName = splitFromPrimary.eventName || rawCleanEventName;
  const eventDate =
    splitFromPrimary.eventDate || splitFromFile.eventDate || splitFromCandidate.eventDate;

  const knownEventPhrases = Array.from(
    new Set(
      [
        !isGenericFileStem ? fileStem : '',
        eventNameCandidate,
        cleanEventName,
        composeEventFileBaseName(cleanEventName, eventDate, ''),
        splitFromCandidate.eventName,
      ]
        .map((p) => (p || '').trim())
        .filter((p) => p.length > 0)
    )
  );

  const newSets: SetlistGroup[] = [];
  const newSongs: Song[] = [];
  const unmatchedList: UnmatchedSongItem[] = [];
  const warnings: string[] = [];

  let tempIdCounter = -1001;
  let totalSongsCount = 0;
  let matchedCount = 0;

  setlistNodes.forEach((setNode: any, setIdx: number) => {
    const rawSetName = rawSetNames[setIdx];
    const customLabel = extractImportedMssSetCustomLabel(rawSetName, knownEventPhrases);
    const cleanSetName = composeNumberedSetName(setIdx, customLabel);

    const isLidovky = cleanSetName.toLowerCase().includes('lidovk');
    const isZbytek = cleanSetName.toLowerCase().includes('zbytek');
    const isFixed = false;
    const color = isLidovky ? '#fef08a' : isZbytek ? '#cbd5e1' : undefined;

    // Find all <Song> nodes inside this <Setlist>
    let songNodes = setNode.getElementsByTagName
      ? Array.from(setNode.getElementsByTagName('Song'))
      : [];
    if (songNodes.length === 0 && setNode.getElementsByTagName) {
      songNodes = Array.from(setNode.getElementsByTagName('song'));
    }

    const setSongIds: number[] = [];

    songNodes.forEach((songNode: any) => {
      totalSongsCount++;

      const title = getTagText(songNode, 'Title');
      const songIdStr = getTagText(songNode, 'SongId');
      const fileName = getTagText(songNode, 'FileName');
      const fileTypeStr = getTagText(songNode, 'FileType');

      const parsedId = songIdStr ? parseInt(songIdStr, 10) : undefined;
      const validId = parsedId !== undefined && !isNaN(parsedId) && parsedId >= 0 ? parsedId : undefined;

      // Match against master songs
      const match = matchSongToMaster(validId, title, masterSongs, usePepetoAliases);

      if (match.matchedSong) {
        matchedCount++;
        // If MSS title has saxophone markers (e.g. _alt, _tenor), preserve them in pdf_title
        const hasSax = /(_alt|_tenor|alt\s*sax|tenor\s*sax)/i.test(title);
        if (hasSax && title && !/(sax|alt|tenor)/i.test(match.matchedSong.pdf_title)) {
          const updatedSong = { ...match.matchedSong, pdf_title: title };
          if (!newSongs.some((s) => s.id === updatedSong.id)) {
            newSongs.push(updatedSong);
          }
        }
        setSongIds.push(match.matchedSong.id);
      } else {
        // Song is not in the master list -> create temporary song
        const finalId = validId !== undefined ? validId : tempIdCounter--;
        const tempSong: Song = {
          id: finalId,
          mss_title: title || `Skladba #${finalId}`,
          pdf_title: title || `Skladba #${finalId}`,
          textColor: '#000000',
          bgColor: isLidovky ? '#ffffcc' : '#ffffff',
          isUnmatched: true,
          originalImportTitle: title,
          fileName: fileName || (title ? `${title}.pdf` : undefined),
          fileType: fileTypeStr ? parseInt(fileTypeStr, 10) : 1,
        };

        newSongs.push(tempSong);
        setSongIds.push(finalId);
        unmatchedList.push({
          tempId: finalId,
          originalTitle: title || `Skladba #${finalId}`,
          setName: cleanSetName,
          setIndex: setIdx,
        });
      }
    });

    newSets.push({
      id: `set-${Date.now()}-${setIdx}-${Math.random().toString(36).substring(2, 5)}`,
      name: cleanSetName,
      isFixed,
      color,
      songIds: setSongIds,
    });
  });

  return {
    success: true,
    fileType: 'mss',
    fileName: defaultFileName,
    eventName: cleanEventName,
    eventDate,
    sets: newSets,
    newSongs,
    totalSongs: totalSongsCount,
    matchedCount,
    unmatchedCount: unmatchedList.length,
    unmatchedList,
    warnings,
  };
}

/**
 * Parses Excel (.xlsx) file with full variability handling:
 * - Iterates over all sheets (skips catalog / index sheet)
 * - Reads data from row 0 without table header (header: 1)
 * - Robust cleaning of song titles (removes sax notes, guitar suffixes)
 * - Matches with master songs and flags unmatched songs with temporary IDs
 */
export async function importXlsxBuffer(
  buffer: ArrayBuffer,
  masterSongs: Song[],
  defaultFileName: string = 'Oleško 22.08.2026.xlsx',
  usePepetoAliases: boolean = true
): Promise<ImportResult> {
  // 1. Read workbook with SheetJS
  const workbook = XLSX.read(buffer, { type: 'array' });

  if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
    throw new Error('Excel soubor neobsahuje žádné listy.');
  }

  // 2. Optional: parse OpenXML cell background styles if available
  let stylesInfo: Awaited<ReturnType<typeof parseExcelAllStyles>> | null = null;
  try {
    stylesInfo = await parseExcelAllStyles(buffer);
  } catch (styleErr) {
    console.warn('Could not parse OpenXML styles during setlist import:', styleErr);
  }

  const newSets: SetlistGroup[] = [];
  const newSongs: Song[] = [];
  const unmatchedList: UnmatchedSongItem[] = [];
  const warnings: string[] = [];

  let tempIdCounter = -2001;
  let totalSongsCount = 0;
  let matchedCount = 0;

  // Filter sheets: skip catalog/index sheets if there is more than 1 sheet
  const sheetsToProcess = workbook.SheetNames.filter((sheetName) => {
    if (workbook.SheetNames.length === 1) return true;
    const isCatalog = /^(seznam\s*komplet|seznam\s*-\s*vybarven[yý]|seznam|komplet|rejst[rř][ií]k|v[sš]e|index|reperto[aá]r|katalog)$/i.test(
      sheetName.trim()
    );
    return !isCatalog;
  });

  if (sheetsToProcess.length === 0) {
    throw new Error('Všechny listy v souboru byly vyhodnoceny jako seznamy repertoáru. Nebyly nalezeny sety.');
  }

  sheetsToProcess.forEach((sheetName, sheetIdx) => {
    const worksheet = workbook.Sheets[sheetName];
    if (!worksheet) return;

    const sheetStyle =
      stylesInfo?.sheets.get(sheetName) || stylesInfo?.sheetByIndex.get(sheetIdx);

    const isLidovky = sheetName.toLowerCase().includes('lidovk');
    const isZbytek = sheetName.toLowerCase().includes('zbytek');
    const isFixed = false;
    const color = isLidovky
      ? '#fef08a'
      : isZbytek
      ? '#cbd5e1'
      : sheetStyle?.tabColor || undefined;

    // ČTENÍ BEZ HLAVIČKY: data začínají rovnou na prvním řádku!
    // sheet_to_json s header: 1 produkuje pole polí (any[][]), takže se 1. řádek neztratí
    const rawRows: any[][] = XLSX.utils.sheet_to_json(worksheet, {
      header: 1,
      blankrows: false,
      defval: '',
    });

    const setSongIds: number[] = [];

    rawRows.forEach((row, rowIdx) => {
      if (!Array.isArray(row) || row.length === 0) return;

      // Ignore empty row (all cells empty)
      const hasContent = row.some((cell) => cell !== undefined && cell !== null && String(cell).trim() !== '');
      if (!hasContent) return;

      // Extract ID and Title from the row
      let rawId: number | undefined;
      let rawTitle = '';

      const cell0 = row[0];
      const cell1 = row[1];

      // Case A: Col 0 is number, Col 1 is Title (standard Oleško format: [44, "Baroko"])
      if (typeof cell0 === 'number' && Number.isInteger(cell0) && cell0 > 0) {
        rawId = cell0;
        rawTitle = String(cell1 || '').trim();
      } else if (cell0 && !isNaN(parseInt(String(cell0).trim(), 10)) && /^\d+$/.test(String(cell0).trim())) {
        rawId = parseInt(String(cell0).trim(), 10);
        rawTitle = String(cell1 || '').trim();
      } else if (typeof cell1 === 'number' && Number.isInteger(cell1) && cell1 > 0) {
        // Inverted: Col 1 is ID, Col 0 is Title
        rawId = cell1;
        rawTitle = String(cell0 || '').trim();
      } else if (typeof cell0 === 'string' && cell0.trim()) {
        const str0 = cell0.trim();
        // Check if Col 0 starts with ID like "44 Baroko" or "304 - Moje milá"
        const prefixMatch = str0.match(/^(\d{1,4})\s*[-–._\s]\s*(.*)$/);
        if (prefixMatch) {
          rawId = parseInt(prefixMatch[1], 10);
          rawTitle = prefixMatch[2].trim();
        } else {
          rawTitle = str0;
        }
      }

      // If title is still empty, scan row cells for text
      if (!rawTitle) {
        for (let c = 0; c < row.length; c++) {
          const val = String(row[c] || '').trim();
          if (val && isNaN(Number(val)) && val.length > 1) {
            rawTitle = val;
            break;
          }
        }
      }

      // Skip row if it has no meaningful title or is identical to sheet name header
      if (!rawTitle) return;
      if (rawId === undefined && rawTitle.toLowerCase() === sheetName.toLowerCase()) {
        return; // Header label row, skip
      }

      totalSongsCount++;

      // ROBUST PÁROVÁNÍ PROTI MASTER DATABÁZI
      const match = matchSongToMaster(rawId, rawTitle, masterSongs, usePepetoAliases);

      if (match.matchedSong) {
        matchedCount++;
        // If rawTitle in Excel contains saxophone info (e.g. "- ALT Sax", "- TENOR Sax"),
        // preserve it in matchedSong.pdf_title so it generates into the PDF!
        const hasSax = /(sax|alt|tenor|sopran|bariton)/i.test(rawTitle);
        if (hasSax && rawTitle) {
          const updatedSong = { ...match.matchedSong, pdf_title: rawTitle };
          if (!newSongs.some((s) => s.id === updatedSong.id)) {
            newSongs.push(updatedSong);
          }
        }
        setSongIds.push(match.matchedSong.id);
      } else {
        // Skladba se nepodařila 100% napárovat -> dočasné ID & označení isUnmatched
        const tempId = rawId !== undefined && rawId > 0 ? rawId : tempIdCounter--;

        // Check if this cell had authentic background color from Excel
        const excelRowNum = rowIdx + 1;
        const cellAddress = XLSX.utils.encode_cell({ r: rowIdx, c: 0 });
        const cellColor = sheetStyle?.cellColors.get(cellAddress)?.bgColor;
        const fallbackBg = isLidovky ? '#ffffcc' : cellColor || '#ffffff';

        const tempSong: Song = {
          id: tempId,
          mss_title: rawTitle,
          pdf_title: rawTitle,
          textColor: '#000000',
          bgColor: normalizeHexColor(fallbackBg, '#ffffff'),
          isUnmatched: true,
          originalImportTitle: rawTitle,
          fileName: `${rawTitle}.pdf`,
          fileType: 1,
        };

        newSongs.push(tempSong);
        setSongIds.push(tempId);
        unmatchedList.push({
          tempId,
          originalTitle: rawTitle,
          setName: sheetName,
          setIndex: sheetIdx,
        });
      }
    });

    const cleanSetName = composeNumberedSetName(sheetIdx, extractSetCustomLabel(sheetName));

    newSets.push({
      id: `set-${Date.now()}-${sheetIdx}-${Math.random().toString(36).substring(2, 5)}`,
      name: cleanSetName,
      isFixed,
      color,
      songIds: setSongIds,
    });
  });

  // Event name and optional date from filename (e.g. "Oleško 22.08.2026.xlsx" -> "Oleško" + "2026-08-22")
  const rawEventName = defaultFileName.replace(/\.(xlsx|xls)$/i, '').trim() || 'Oleško 22.08.2026';
  const { eventName: cleanEventName, eventDate } = splitEventNameAndDate(rawEventName);

  return {
    success: true,
    fileType: 'xlsx',
    fileName: defaultFileName,
    eventName: cleanEventName || rawEventName,
    eventDate,
    sets: newSets,
    newSongs,
    totalSongs: totalSongsCount,
    matchedCount,
    unmatchedCount: unmatchedList.length,
    unmatchedList,
    warnings,
  };
}
