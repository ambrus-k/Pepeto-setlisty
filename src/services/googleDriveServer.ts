/**
 * Google Drive Server Service
 * ----------------------------------------------------------------------------
 * VŠECHNA KOMUNIKACE S GOOGLE DRIVE PROBÍHÁ POUZE ZDE NA BACKENDU!
 *
 * POSTUP PRO MAJITELE KAPELY - VYTVOŘENÍ SERVICE ACCOUNTU V GOOGLE CLOUD:
 * 1. Otevřete Google Cloud Console (https://console.cloud.google.com).
 * 2. Vytvořte nový projekt (např. "MobileSheets-Setlist-Studio").
 * 3. V menu "APIs & Services > Library" vyhledejte a povolte "Google Drive API".
 * 4. V menu "IAM & Admin > Service Accounts" klikněte na "+ Create Service Account".
 *    Zadejte jméno (např. "setlist-bot") a klikněte na "Create and Continue" -> "Done".
 * 5. Rozklikněte vytvořený účet, přejděte do záložky "Keys > Add Key > Create new key"
 *    a zvolte JSON. Soubor se stáhne do vašeho počítače.
 * 6. Z JSON souboru zkopírujte:
 *    - client_email -> GOOGLE_CLIENT_EMAIL v souboru .env
 *    - private_key  -> GOOGLE_PRIVATE_KEY v souboru .env
 * 7. DŮLEŽITÉ: Na svém Google Disku nasdílejte složku s daty (DRIVE_DATA_FOLDER_ID)
 *    a exportní složku (DRIVE_EXPORT_FOLDER_ID) na e-mail servisního účtu s právy "Editor"!
 * ----------------------------------------------------------------------------
 */

import { JWT, OAuth2Client } from 'google-auth-library';
import ExcelJS from 'exceljs';
import fs from 'fs';
import path from 'path';
import type {
  Song,
  AdminLogEntry,
  ServerDriveStatus,
  PepetoSingerLegendItem,
  RepertoireLibrary,
  RepertoireLibrarySummary,
} from '../types/index.ts';
import { PRIMARY_PEPETO_LIBRARY_ID } from '../types/index.ts';
import {
  parseMssXml,
  parseXlsxWithLegend,
  pairMssAndXlsx,
  convertStandaloneMssToSongs,
  normalizeLegendSingerName,
  normalizeHexColor,
} from './parser.ts';
import { parseExcelAllStyles } from './excelStyleParser.ts';
import { resolveEventYear, type EventYearSource } from '../utils/eventMetadata.ts';

// In-memory admin logs (last 50 events)
const adminLogs: AdminLogEntry[] = [
  {
    id: `log-${Date.now()}-init`,
    timestamp: Date.now(),
    type: 'info',
    action: 'SERVER_BOOT',
    details: 'Backend Google Drive & Setlist Studio služba nastartována.',
  },
];

function addLog(type: AdminLogEntry['type'], action: string, details: string) {
  const entry: AdminLogEntry = {
    id: `log-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    timestamp: Date.now(),
    type,
    action,
    details,
  };
  adminLogs.unshift(entry);
  if (adminLogs.length > 60) {
    adminLogs.pop();
  }
}

export function getAdminLogs(): AdminLogEntry[] {
  return [...adminLogs];
}

// In-memory songs, libraries & legend cache
let cachedSongs: Song[] = [];
let cachedLibraries: RepertoireLibrary[] = [];
let cachedDbSongs: Song[] = [];
let cachedLegend: PepetoSingerLegendItem[] = [];
let lastSyncedAt: number | undefined;
let lastExportedAt: number | undefined;
export let lastParsedXlsx: any[] = [];
export let lastParsedLegend: PepetoSingerLegendItem[] = [];

// Persisted folder settings file (use /tmp on Vercel read-only filesystem)
const SETTINGS_FILE = process.env.VERCEL
  ? path.join('/tmp', '.drive-settings.json')
  : path.resolve(process.cwd(), '.drive-settings.json');

interface PersistedFolderSettings {
  rootFolderId?: string;
  dataFolderId?: string;
  osaFolderId?: string;
  exportFolderId?: string;
}

function loadPersistedFolderSettings(): PersistedFolderSettings {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const raw = fs.readFileSync(SETTINGS_FILE, 'utf-8');
      return JSON.parse(raw);
    }
  } catch (e) {
    console.warn('Failed to read persisted folder settings:', e);
  }
  return {};
}

function savePersistedFolderSettings(settings: PersistedFolderSettings) {
  try {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2), 'utf-8');
  } catch (e) {
    console.warn('Failed to write persisted folder settings:', e);
  }
}

// Permanent default Google Drive folder IDs for Pepeto band ("Playlisty" hierarchy)
export const PERMANENT_ROOT_FOLDER_ID = '148l9d_0G8INqEVa6RZa_Lo8vyH5RrUqJ'; // Playlisty
export const PERMANENT_DATA_FOLDER_ID = '1pZuDqPX6OVbGoYdfOg_p3DqJ0cEhAiq2'; // Play listy MobileSheets_data
export const PERMANENT_OSA_FOLDER_ID = '1t-ZPYsLBE8RxsOk4hA8H8x0mmPyfyyR6'; // Osa seznam
export const PERMANENT_EXPORT_FOLDER_ID = PERMANENT_ROOT_FOLDER_ID; // Legacy alias pointing to Playlisty root

export const PERMANENT_YEAR_FOLDER_IDS: Record<number, string> = {
  2024: '1V2WbfFLKaB91W-DkowqVUTKFhFuDsOkp',
  2025: '1nINytoukUs_7rfeRGxaEtYTxQTvU9Zej',
  2026: '1JyJjA2QcmrRuOOHUOfP-h3wcQUOcpMZE',
  2027: '1kMezB4Azw-L_4nGC7I7jrfA6RVM6FdRo',
  2028: '1Jr3J6FzZsPsmAmbNlkL_usmitzlMHXD3',
  2029: '1UwG5zLUzeYDDqVrk7YzbVShHoZwaynKe',
};

// Default OAuth2 credentials read from environment variables (.env / Vercel Environment Variables)
export const PERMANENT_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
export const PERMANENT_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
export const PERMANENT_REFRESH_TOKEN = process.env.GOOGLE_REFRESH_TOKEN || '';
export const PERMANENT_CLIENT_EMAIL = process.env.GOOGLE_CLIENT_EMAIL || '';

/**
 * Extracts a Google Drive Folder ID from a raw ID or full URL
 */
export function extractFolderId(input?: string): string {
  if (!input) return '';
  const trimmed = input.trim();
  const match = trimmed.match(/folders\/([a-zA-Z0-9_-]+)/);
  if (match) return match[1];
  const matchId = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (matchId) return matchId[1];
  return trimmed;
}

/**
 * Returns current active folder IDs (persisted in JSON, from .env, or permanent defaults)
 * Always guarantees valid permanent IDs for Vercel and Android deployments.
 */
export function getActiveFolderIds(): {
  rootFolderId: string;
  dataFolderId: string;
  osaFolderId: string;
  exportFolderId: string;
} {
  const persisted = loadPersistedFolderSettings();
  const root = (
    persisted.rootFolderId ||
    process.env.DRIVE_ROOT_FOLDER_ID ||
    process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID ||
    PERMANENT_ROOT_FOLDER_ID
  ).trim();
  const data = (
    persisted.dataFolderId ||
    process.env.DRIVE_DATA_FOLDER_ID ||
    process.env.GOOGLE_DRIVE_DATA_FOLDER_ID ||
    PERMANENT_DATA_FOLDER_ID
  ).trim();
  const osa = (
    persisted.osaFolderId ||
    process.env.DRIVE_OSA_FOLDER_ID ||
    process.env.GOOGLE_DRIVE_OSA_FOLDER_ID ||
    PERMANENT_OSA_FOLDER_ID
  ).trim();

  const resolvedRoot = extractFolderId(root) || PERMANENT_ROOT_FOLDER_ID;
  const resolvedData = extractFolderId(data) || PERMANENT_DATA_FOLDER_ID;
  const resolvedOsa = extractFolderId(osa) || PERMANENT_OSA_FOLDER_ID;

  return {
    rootFolderId: resolvedRoot,
    dataFolderId: resolvedData,
    osaFolderId: resolvedOsa,
    exportFolderId: resolvedRoot,
  };
}

/**
 * Saves updated folder IDs configured in the Admin UI
 */
export function saveFolderSettings(
  inputOrDataFolder:
    | string
    | { rootFolderId?: string; dataFolderId?: string; osaFolderId?: string; exportFolderId?: string },
  legacyExportFolder?: string
): {
  rootFolderId: string;
  dataFolderId: string;
  osaFolderId: string;
  exportFolderId: string;
} {
  const isObj = typeof inputOrDataFolder === 'object' && inputOrDataFolder !== null;
  const rawRoot = isObj
    ? inputOrDataFolder.rootFolderId ?? inputOrDataFolder.exportFolderId
    : legacyExportFolder;
  const rawData = isObj ? inputOrDataFolder.dataFolderId : inputOrDataFolder;
  const rawOsa = isObj ? inputOrDataFolder.osaFolderId : undefined;

  const current = getActiveFolderIds();
  const cleanRoot =
    rawRoot !== undefined ? extractFolderId(rawRoot) || PERMANENT_ROOT_FOLDER_ID : current.rootFolderId;
  const cleanData =
    rawData !== undefined ? extractFolderId(rawData) || PERMANENT_DATA_FOLDER_ID : current.dataFolderId;
  const cleanOsa =
    rawOsa !== undefined ? extractFolderId(rawOsa) || PERMANENT_OSA_FOLDER_ID : current.osaFolderId;

  savePersistedFolderSettings({
    rootFolderId: cleanRoot,
    dataFolderId: cleanData,
    osaFolderId: cleanOsa,
  });
  addLog(
    'info',
    'FOLDERS_UPDATED',
    `Složky Disku aktualizovány v nastavení: Playlisty=${cleanRoot}, Data=${cleanData}, OSA=${cleanOsa}`
  );
  return {
    rootFolderId: cleanRoot,
    dataFolderId: cleanData,
    osaFolderId: cleanOsa,
    exportFolderId: cleanRoot,
  };
}

// Žádná vzorová / demo data. Skladby se načítají výhradně synchronizací ze souboru .mss na Google Disku.

/**
 * Creates an authorized OAuth2Client or JWT client for Google Drive API
 * Priority: OAuth2 (Client ID, Secret, Refresh Token) saves files directly to user's Drive without quota issues.
 * Fallback: Service Account JWT (Client Email, Private Key).
 */
export function getGoogleAuthClient(): OAuth2Client | JWT | null {
  const cleanEnv = (v?: string) => (v || '').trim().replace(/^["']|["']$/g, '').trim();
  const clientId = cleanEnv(process.env.GOOGLE_CLIENT_ID || PERMANENT_CLIENT_ID);
  const clientSecret = cleanEnv(process.env.GOOGLE_CLIENT_SECRET || PERMANENT_CLIENT_SECRET);
  const refreshToken = cleanEnv(process.env.GOOGLE_REFRESH_TOKEN || PERMANENT_REFRESH_TOKEN);

  if (clientId && clientSecret && refreshToken) {
    try {
      const oauth2Client = new OAuth2Client(clientId, clientSecret);
      oauth2Client.setCredentials({ refresh_token: refreshToken });
      return oauth2Client;
    } catch (err) {
      console.warn('Could not initialize Google OAuth2 Client:', err);
    }
  }

  const clientEmail = (process.env.GOOGLE_CLIENT_EMAIL || PERMANENT_CLIENT_EMAIL).trim();
  let privateKey = (process.env.GOOGLE_PRIVATE_KEY || '').trim();

  // Validate that clientEmail is valid and privateKey is an authentic PEM private key
  if (
    !clientEmail ||
    !clientEmail.includes('@') ||
    !privateKey ||
    privateKey.length < 100 ||
    !privateKey.includes('PRIVATE KEY')
  ) {
    return null;
  }

  // Handle wrapping quotes
  if (
    (privateKey.startsWith('"') && privateKey.endsWith('"')) ||
    (privateKey.startsWith("'") && privateKey.endsWith("'"))
  ) {
    privateKey = privateKey.slice(1, -1);
  }

  // Handle escaped newlines in .env
  privateKey = privateKey.replace(/\\n/g, '\n');

  try {
    return new JWT({
      email: clientEmail,
      key: privateKey,
      scopes: ['https://www.googleapis.com/auth/drive'],
    });
  } catch (err) {
    console.warn('Could not initialize Google Service Account JWT:', err);
    return null;
  }
}

/**
 * Gets a fresh access token from the authorized client (OAuth2 or Service Account)
 */
export async function getDriveAccessToken(): Promise<string> {
  const auth = getGoogleAuthClient();
  if (!auth) {
    throw new Error(
      'Google Drive přihlášení není nakonfigurováno. Nastavte OAuth2 (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN) nebo Service Account (GOOGLE_CLIENT_EMAIL, GOOGLE_PRIVATE_KEY) v .env.'
    );
  }
  const tokenResponse = await auth.getAccessToken();
  const token = typeof tokenResponse === 'string' ? tokenResponse : tokenResponse?.token;
  if (!token) {
    throw new Error('Nepodařilo se získat přístupový token pro Google Drive.');
  }
  return token;
}

// Backward-compatible alias for existing callers
async function getServiceAccountAccessToken(): Promise<string> {
  return getDriveAccessToken();
}

/**
 * Formats Google Drive API HTTP error payload into a readable Czech message.
 */
async function buildDriveApiError(res: Response): Promise<Error> {
  const errText = await res.text();
  let cleanMsg = errText;
  try {
    const errObj = JSON.parse(errText);
    if (errObj.error?.message?.includes('Google Drive API has not been used')) {
      const link = errObj.error.message.match(/https:\/\/[^\s]+/)?.[0] || 'https://console.cloud.google.com';
      cleanMsg = `V Google Cloud projektu není aktivováno Google Drive API. Povolte ho kliknutím na: ${link}`;
    } else if (errObj.error?.message) {
      cleanMsg = errObj.error.message;
    }
  } catch {
    // ignore non-JSON error body
  }
  return new Error(`Google Drive API (${res.status}): ${cleanMsg}`);
}

/**
 * Searches files on Google Drive using Service Account / OAuth2 token
 */
async function searchDrive(query: string, token: string): Promise<any[]> {
  const url = new URL('https://www.googleapis.com/drive/v3/files');
  url.searchParams.set('q', query);
  url.searchParams.set('fields', 'files(id, name, mimeType, size, modifiedTime)');
  url.searchParams.set('pageSize', '100');
  url.searchParams.set('supportsAllDrives', 'true');
  url.searchParams.set('includeItemsFromAllDrives', 'true');

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok) {
    throw await buildDriveApiError(res);
  }

  const data = await res.json();
  return data.files || [];
}

/**
 * Normalizes a Drive file name for case- and Unicode-normalization-insensitive comparisons.
 */
export function normalizeDriveFileName(name: string): string {
  return name.trim().normalize('NFC').toLocaleLowerCase('cs-CZ');
}

/**
 * Strips extension, removes Czech diacritics, replaces separators with spaces, and lowercases.
 */
export function normalizeDriveBaseName(fileName: string): string {
  return String(fileName || '')
    .trim()
    .replace(/\.(mss|xlsx|xls|xml)$/i, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[_\-.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Identifies the ONLY primary MSS file ("Pepeto komplet setlist") that pairs with XLSX & Pepeto DB.
 */
export function isPrimaryPepetoMssFile(fileName: string): boolean {
  const trimmed = String(fileName || '').trim();
  if (!trimmed || trimmed.startsWith('~$') || !trimmed.toLowerCase().endsWith('.mss')) {
    return false;
  }
  const base = normalizeDriveBaseName(trimmed);
  return (
    base === 'pepeto komplet setlist' ||
    base === 'pepeto komplet' ||
    (base.includes('pepeto') && base.includes('komplet') && base.includes('setlist'))
  );
}

/**
 * Identifies the ONLY authoritative XLSX file ("Seznam not Pepeta komplet") paired with Pepeto komplet setlist.
 */
export function isPrimaryPepetoXlsxFile(fileName: string): boolean {
  const trimmed = String(fileName || '').trim();
  if (!trimmed || trimmed.startsWith('~$') || !trimmed.toLowerCase().endsWith('.xlsx')) {
    return false;
  }
  const base = normalizeDriveBaseName(trimmed);
  return (
    (base.includes('seznam') && base.includes('pepeta') && base.includes('komplet')) ||
    (base.includes('pepeta') && base.includes('komplet')) ||
    (base.includes('seznam') && base.includes('pepeto') && base.includes('komplet'))
  );
}

/**
 * Formats a human-readable library name from a Drive .mss filename.
 */
export function formatLibraryDisplayName(fileName: string, isPrimaryPepeto: boolean): string {
  if (isPrimaryPepeto) return 'Pepeto komplet setlist';
  const cleaned = String(fileName || '')
    .trim()
    .replace(/\.(mss|xml)$/i, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || String(fileName || '').trim() || 'Knihovna';
}

/**
 * Builds a stable library identifier from a Drive .mss filename.
 */
export function buildLibraryId(fileName: string, isPrimaryPepeto: boolean): string {
  if (isPrimaryPepeto) return PRIMARY_PEPETO_LIBRARY_ID;
  const slug = normalizeDriveBaseName(fileName)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `mss-${slug || 'library'}`;
}

function sortFilesNewestFirst<T extends { modifiedTime?: string }>(files: T[]): T[] {
  return [...files].sort((a, b) => {
    const timeA = a.modifiedTime ? Date.parse(a.modifiedTime) : 0;
    const timeB = b.modifiedTime ? Date.parse(b.modifiedTime) : 0;
    return (Number.isFinite(timeB) ? timeB : 0) - (Number.isFinite(timeA) ? timeA : 0);
  });
}

function selectPrimaryPepetoXlsxFile(files: any[]): any | undefined {
  const candidates = files.filter(
    (f) => f?.mimeType !== 'application/vnd.google-apps.folder' && isPrimaryPepetoXlsxFile(f?.name || '')
  );
  if (candidates.length <= 1) return candidates[0];
  return [...candidates].sort((a, b) => {
    const baseA = normalizeDriveBaseName(a.name || '');
    const baseB = normalizeDriveBaseName(b.name || '');
    const prefA = baseA.includes('seznam') && baseA.includes('pepeta') && baseA.includes('komplet') ? 1 : 0;
    const prefB = baseB.includes('seznam') && baseB.includes('pepeta') && baseB.includes('komplet') ? 1 : 0;
    if (prefA !== prefB) return prefB - prefA;
    const timeA = a.modifiedTime ? Date.parse(a.modifiedTime) : 0;
    const timeB = b.modifiedTime ? Date.parse(b.modifiedTime) : 0;
    return (Number.isFinite(timeB) ? timeB : 0) - (Number.isFinite(timeA) ? timeA : 0);
  })[0];
}

function deduplicateMssFilesByLibraryId(files: any[]): any[] {
  const sorted = sortFilesNewestFirst(
    files.filter((f) => {
      const name = String(f?.name || '').trim();
      return (
        f?.mimeType !== 'application/vnd.google-apps.folder' &&
        !name.startsWith('~$') &&
        name.toLowerCase().endsWith('.mss')
      );
    })
  );
  const byLibId = new Map<string, any>();
  for (const file of sorted) {
    const libId = buildLibraryId(file.name, isPrimaryPepetoMssFile(file.name));
    if (!byLibId.has(libId)) {
      byLibId.set(libId, file);
    }
  }
  return Array.from(byLibId.values());
}

/**
 * Finds the newest matching file by normalized name (sorted by modifiedTime descending).
 */
function findNewestMatchingFile(files: any[], targetName: string): any | undefined {
  const normalizedTarget = normalizeDriveFileName(targetName);
  const matches = files.filter((f) => normalizeDriveFileName(f.name || '') === normalizedTarget);
  if (matches.length <= 1) return matches[0];
  return sortFilesNewestFirst(matches)[0];
}

/**
 * Lists all non-trashed files inside a Google Drive folder (paginated up to 10 pages).
 */
async function listFilesInFolder(folderId: string, token: string): Promise<any[]> {
  const files: any[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < 10; page++) {
    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.set('q', `'${folderId}' in parents and trashed = false`);
    url.searchParams.set('fields', 'nextPageToken,files(id,name,mimeType,size,modifiedTime)');
    url.searchParams.set('pageSize', '1000');
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('includeItemsFromAllDrives', 'true');
    if (pageToken) {
      url.searchParams.set('pageToken', pageToken);
    }

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!res.ok) {
      throw await buildDriveApiError(res);
    }

    const data = await res.json();
    if (Array.isArray(data.files)) {
      files.push(...data.files);
    }

    pageToken = typeof data.nextPageToken === 'string' && data.nextPageToken ? data.nextPageToken : undefined;
    if (!pageToken) {
      break;
    }
  }

  return files;
}

/**
 * Lists all non-trashed subfolders inside a Google Drive parent folder.
 */
async function listSubfoldersInFolder(parentFolderId: string, token: string): Promise<any[]> {
  const folders: any[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < 10; page++) {
    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.set(
      'q',
      `'${parentFolderId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
    );
    url.searchParams.set('fields', 'nextPageToken,files(id,name,mimeType,modifiedTime)');
    url.searchParams.set('pageSize', '200');
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('includeItemsFromAllDrives', 'true');
    if (pageToken) {
      url.searchParams.set('pageToken', pageToken);
    }

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!res.ok) {
      throw await buildDriveApiError(res);
    }

    const data = await res.json();
    if (Array.isArray(data.files)) {
      folders.push(...data.files);
    }

    pageToken = typeof data.nextPageToken === 'string' && data.nextPageToken ? data.nextPageToken : undefined;
    if (!pageToken) {
      break;
    }
  }

  return folders;
}

/**
 * Resolves the target yearly playlist folder (e.g. "Playlisty 2027") inside the root "Playlisty" folder.
 */
async function resolveYearlyPlaylistFolder(
  year: number,
  token: string
): Promise<{ folderId: string; folderName: string; availableYears: string[] }> {
  const envOverride = (
    process.env[`GOOGLE_DRIVE_YEAR_${year}_FOLDER_ID`] ||
    process.env[`DRIVE_YEAR_${year}_FOLDER_ID`] ||
    ''
  ).trim();
  if (envOverride) {
    return {
      folderId: extractFolderId(envOverride),
      folderName: `Playlisty ${year}`,
      availableYears: [`Playlisty ${year}`],
    };
  }

  const { rootFolderId } = getActiveFolderIds();
  const discoveredByYear = new Map<number, { id: string; name: string }>();

  try {
    const subfolders = await listSubfoldersInFolder(rootFolderId, token);
    for (const folder of subfolders) {
      const match = String(folder.name || '')
        .trim()
        .match(/^play\s*list[ys]?\s*[-_]?\s*(\d{4})$/i);
      if (match) {
        const parsedYear = parseInt(match[1], 10);
        if (!discoveredByYear.has(parsedYear)) {
          discoveredByYear.set(parsedYear, { id: folder.id, name: folder.name });
        }
      }
    }
  } catch (err) {
    console.warn(`Could not list subfolders of root Playlisty (${rootFolderId}):`, err);
  }

  const availableYears = Array.from(discoveredByYear.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, info]) => info.name);

  const matched = discoveredByYear.get(year);
  if (matched) {
    return {
      folderId: matched.id,
      folderName: matched.name,
      availableYears,
    };
  }

  const permanentFallbackId = PERMANENT_YEAR_FOLDER_IDS[year];
  if (permanentFallbackId) {
    const fallbackNames =
      availableYears.length > 0
        ? availableYears
        : Object.keys(PERMANENT_YEAR_FOLDER_IDS).map((y) => `Playlisty ${y}`);
    return {
      folderId: permanentFallbackId,
      folderName: `Playlisty ${year}`,
      availableYears: fallbackNames,
    };
  }

  throw new Error(
    `Na Google Disku ve složce Playlisty nebyla nalezena složka „Playlisty ${year}“. ` +
      `Dostupné roční složky: ${availableYears.length > 0 ? availableYears.join(', ') : 'žádné'}. ` +
      `Vytvořte prosím ve složce Playlisty podsložku „Playlisty ${year}“ (oprávnění Editor se zdědí automaticky).`
  );
}

/**
 * Returns the canonical yearly MSS subfolder name (e.g. "Playlisty 2027_mss").
 */
export function getYearlyMssSubfolderName(yearFolderName: string, year?: number): string {
  const baseName = (yearFolderName || (year ? `Playlisty ${year}` : 'Playlisty')).trim();
  return `${baseName}_mss`;
}

/**
 * Finds an existing yearly MSS subfolder (e.g. "Playlisty 2027_mss") from a folder listing.
 */
function findYearlyMssSubfolderFromEntries(
  entries: any[],
  yearFolderName: string,
  year: number
): { id: string; name: string } | undefined {
  const folders = entries.filter(
    (f) => f?.mimeType === 'application/vnd.google-apps.folder' && Boolean(f?.id)
  );
  if (folders.length === 0) return undefined;

  const expectedNormalized = normalizeDriveFileName(
    getYearlyMssSubfolderName(yearFolderName, year)
  );
  const exactMatch = folders.find(
    (f) => normalizeDriveFileName(String(f.name || '')) === expectedNormalized
  );
  if (exactMatch) {
    return { id: exactMatch.id, name: exactMatch.name };
  }

  const flexiblePattern = new RegExp(
    `^(?:play\\s*list[ys]?\\s*[-_]?\\s*)?${year}\\s*[_-]?\\s*mss$`,
    'i'
  );
  const flexMatch = folders.find((f) => flexiblePattern.test(String(f.name || '').trim()));
  if (flexMatch) {
    return { id: flexMatch.id, name: flexMatch.name };
  }

  return undefined;
}

/**
 * Creates a subfolder inside a Google Drive parent folder.
 */
async function createDriveSubfolder(
  parentFolderId: string,
  folderName: string,
  token: string
): Promise<{ folderId: string; folderName: string }> {
  const res = await fetch(
    'https://www.googleapis.com/drive/v3/files?fields=id,name&supportsAllDrives=true',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify({
        name: folderName,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentFolderId],
      }),
    }
  );

  if (!res.ok) {
    throw await buildDriveApiError(res);
  }

  const created = await res.json();
  if (!created?.id) {
    throw new Error(`Nepodařilo se vytvořit podsložku „${folderName}“ na Google Disku.`);
  }

  return {
    folderId: created.id,
    folderName: created.name || folderName,
  };
}

/**
 * Resolves (and optionally creates) the yearly MSS subfolder (e.g. "Playlisty 2027_mss")
 * inside a yearly playlist folder.
 */
async function resolveYearlyMssSubfolder(
  yearFolderId: string,
  yearFolderName: string,
  year: number,
  token: string,
  options?: { createIfMissing?: boolean; prelistedEntries?: any[] }
): Promise<{ folderId: string | null; folderName: string; created: boolean }> {
  const expectedName = getYearlyMssSubfolderName(yearFolderName, year);
  const envOverride = (
    process.env[`GOOGLE_DRIVE_YEAR_${year}_MSS_FOLDER_ID`] ||
    process.env[`DRIVE_YEAR_${year}_MSS_FOLDER_ID`] ||
    ''
  ).trim();
  if (envOverride) {
    return {
      folderId: extractFolderId(envOverride),
      folderName: expectedName,
      created: false,
    };
  }

  const entries = options?.prelistedEntries ?? (await listSubfoldersInFolder(yearFolderId, token));
  const matched = findYearlyMssSubfolderFromEntries(entries, yearFolderName, year);
  if (matched) {
    return {
      folderId: matched.id,
      folderName: matched.name,
      created: false,
    };
  }

  if (options?.createIfMissing) {
    const created = await createDriveSubfolder(yearFolderId, expectedName, token);
    addLog(
      'info',
      'MSS_SUBFOLDER_CREATED',
      `Vytvořena podsložka pro MSS soubory „${created.folderName}“ (${created.folderId}) uvnitř složky „${yearFolderName}“ (${yearFolderId}).`
    );
    return {
      folderId: created.folderId,
      folderName: created.folderName,
      created: true,
    };
  }

  return {
    folderId: null,
    folderName: expectedName,
    created: false,
  };
}

/**
 * Resolves the "Osa seznam" folder inside the root "Playlisty" folder.
 */
async function resolveOsaFolder(token: string): Promise<{ folderId: string; folderName: string }> {
  const { rootFolderId, osaFolderId } = getActiveFolderIds();
  const isCustomOsaOverride = Boolean(osaFolderId && osaFolderId !== PERMANENT_OSA_FOLDER_ID);

  if (isCustomOsaOverride) {
    return { folderId: osaFolderId, folderName: 'Osa seznam' };
  }

  try {
    const subfolders = await listSubfoldersInFolder(rootFolderId, token);
    const osaMatch = subfolders.find((f) =>
      /^osa\s*[-_]?\s*seznam$/i.test(String(f.name || '').trim())
    );
    if (osaMatch?.id) {
      return {
        folderId: osaMatch.id,
        folderName: osaMatch.name || 'Osa seznam',
      };
    }
  } catch (err) {
    console.warn(`Could not resolve Osa seznam inside Playlisty (${rootFolderId}):`, err);
  }

  return {
    folderId: osaFolderId || PERMANENT_OSA_FOLDER_ID,
    folderName: 'Osa seznam',
  };
}

/**
 * Downloads binary content from Google Drive
 */
async function downloadFileFromDrive(fileId: string, token: string): Promise<ArrayBuffer> {
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media&supportsAllDrives=true`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok) {
    throw new Error(`Chyba stahování souboru ${fileId} (${res.status}): ${await res.text()}`);
  }

  return await res.arrayBuffer();
}

/**
 * Parse Excel file using ExcelJS + OpenXML theme/indexed color resolver on the server.
 * Extracts:
 * - songs (id, pdf_title, textColor, bgColor strictly from the number cell, category, isPrimarySheet)
 * - dynamic color legend from the "Legenda:" section below the song list
 */
export async function parseXlsxWithExcelJsAndLegend(buffer: ArrayBuffer): Promise<{
  items: any[];
  legend: PepetoSingerLegendItem[];
}> {
  try {
    const workbook = new ExcelJS.Workbook();
    const nodeBuf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    await workbook.xlsx.load(nodeBuf as any);

    // Also parse OpenXML styles/themes so Theme colors (+tint) and Indexed colors resolve accurately
    let openXmlStyles: Awaited<ReturnType<typeof parseExcelAllStyles>> | null = null;
    try {
      const arrayBuf = nodeBuf.buffer.slice(
        nodeBuf.byteOffset,
        nodeBuf.byteOffset + nodeBuf.byteLength
      ) as ArrayBuffer;
      openXmlStyles = await parseExcelAllStyles(arrayBuf);
    } catch (oxmlErr) {
      console.warn('OpenXML theme/style supplement failed, using ExcelJS ARGB only:', oxmlErr);
    }

    const items: any[] = [];
    const legend: PepetoSingerLegendItem[] = [];
    const seenLegendColors = new Set<string>();

    // Primární obarvený list "Seznam - vybarvený" má absolutní přednost!
    // Pokud existuje, nečteme pracovní/neobarvené listy (např. "Seznam komplet" s vizuálním žlutým pruhováním sloupců).
    // Pracovní / vyškrtané listy ("Seznam komplet - vyškrtané", "Seznam k odstranění") se vždy přeskakují.
    const hasPrimaryColoredSheet = workbook.worksheets.some((ws) =>
      (ws.name || '').toLowerCase().includes('vybarven')
    );

    const sortedSheets = [...workbook.worksheets]
      .filter((ws) => {
        const name = ws.name || '';
        if (/odstran|vyškrt/i.test(name)) {
          addLog('info', 'SHEET_SKIP', `Přeskakuji neaktivní/vyškrtaný list "${name}"`);
          return false;
        }
        if (hasPrimaryColoredSheet && !name.toLowerCase().includes('vybarven')) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const aIsVybarven = (a.name || '').toLowerCase().includes('vybarven');
        const bIsVybarven = (b.name || '').toLowerCase().includes('vybarven');
        if (aIsVybarven && !bIsVybarven) return -1;
        if (!aIsVybarven && bIsVybarven) return 1;
        return 0;
      });

    const seenPrimaryIds = new Set<number>();

    const extractCellText = (cell: ExcelJS.Cell): string => {
      const v: any = cell.value;
      if (v === null || v === undefined) return '';
      if (typeof v === 'object' && Array.isArray(v.richText)) {
        return v.richText.map((p: any) => p.text || '').join('').trim();
      }
      if (typeof v === 'object' && v.result !== undefined) {
        return String(v.result).trim();
      }
      if (typeof v === 'object' && v.text !== undefined) {
        return String(v.text).trim();
      }
      return String(v).trim();
    };

    for (const worksheet of sortedSheets) {
      const sheetName = worksheet.name || '';
      const isPrimarySheet = sheetName.toLowerCase().includes('vybarven');
      const oxmlSheet = openXmlStyles?.sheets.get(sheetName);

      const resolveCellBgHex = (cell: ExcelJS.Cell): string => {
        // 1. Check ExcelJS direct ARGB fill (only when pattern is active, not 'none')
        if (cell.fill && typeof cell.fill === 'object') {
          const fill: any = cell.fill;
          const pattern = String(fill.pattern || '').toLowerCase();
          if (pattern && pattern !== 'none') {
            const fg = fill.fgColor;
            if (fg?.argb && typeof fg.argb === 'string') {
              let hex = fg.argb.trim();
              if (hex.length === 8) hex = hex.substring(2);
              if (/^[0-9a-fA-F]{6}$/.test(hex)) {
                const lower = hex.toLowerCase();
                return lower === '000000' ? '#ffffff' : `#${lower}`;
              }
            }
          }
        }

        // 2. Fallback to OpenXML resolved color (handles Theme + Tint + Indexed colors)
        const oxmlBg = oxmlSheet?.cellColors.get(cell.address.toUpperCase())?.bgColor;
        if (oxmlBg) {
          const norm = normalizeHexColor(oxmlBg, '#ffffff');
          if (norm !== '#000000') return norm;
        }

        return '#ffffff';
      };

      const r1Values: any[] = [];
      worksheet.getRow(1).eachCell((c, n) => r1Values.push({ col: n, val: c.value }));
      addLog('info', 'SHEET_COLS', `Sheet "${sheetName}": rows=${worksheet.rowCount}, row1=${JSON.stringify(r1Values.slice(0, 8))}`);

      // Multi-column layout detection for non-primary sheets; primary sheet uses columns A (ID) & B (Title)
      let colPairs: { colId: number; colTitle: number }[] = [];
      if (isPrimarySheet && (worksheet.columnCount || 2) <= 3) {
        colPairs = [{ colId: 1, colTitle: 2 }];
      } else {
        worksheet.getRow(1).eachCell((cell, colNumber) => {
          const val = String(cell.value || '').trim().toLowerCase();
          if (['id', 'číslo', 'cislo', 'kód', 'kod', 'songid'].includes(val)) {
            colPairs.push({ colId: colNumber, colTitle: colNumber + 1 });
          }
        });

        if (colPairs.length <= 1) {
          colPairs = [];
          const maxCol = Math.max(worksheet.columnCount || 2, 2);
          for (let c = 1; c < maxCol; c += 2) {
            colPairs.push({ colId: c, colTitle: c + 1 });
          }
        }
      }

      let inLegendSection = false;
      const totalRows = worksheet.rowCount || 0;

      for (let rowNumber = 1; rowNumber <= totalRows; rowNumber++) {
        const row = worksheet.getRow(rowNumber);

        // Check for "Legenda:" section header anywhere in the first pair
        const firstIdText = extractCellText(row.getCell(colPairs[0].colId));
        const firstTitleText = extractCellText(row.getCell(colPairs[0].colTitle));
        if (/^legenda\s*:?$/i.test(firstTitleText) || /^legenda\s*:?$/i.test(firstIdText)) {
          inLegendSection = true;
          continue;
        }

        if (inLegendSection) {
          // Parse legend entries: color swatch is in colId (A), description is in colTitle (B)
          if (!firstTitleText && !firstIdText) continue;
          const label = firstTitleText || firstIdText;
          const swatchCell = row.getCell(colPairs[0].colId);
          const titleCell = row.getCell(colPairs[0].colTitle);
          let swatchColor = resolveCellBgHex(swatchCell);
          // If swatch cell wasn't colored, check if user colored the label cell instead
          if (swatchColor === '#ffffff') {
            const altColor = resolveCellBgHex(titleCell);
            if (altColor !== '#ffffff') {
              swatchColor = altColor;
            }
          }

          const normalizedColor = normalizeHexColor(swatchColor, '#ffffff');
          if (!seenLegendColors.has(normalizedColor)) {
            seenLegendColors.add(normalizedColor);
            legend.push({
              bgColor: normalizedColor,
              singer: normalizeLegendSingerName(label),
              description: label,
            });
          }
          continue;
        }

        // Check all column pairs in this row
        for (const pair of colPairs) {
          const idCell = row.getCell(pair.colId);
          const titleCell = row.getCell(pair.colTitle);

          let idVal: number | undefined;
          const rawId: any = idCell.value;
          if (typeof rawId === 'number' && !isNaN(rawId)) {
            idVal = Math.round(rawId);
          } else if (rawId !== null && rawId !== undefined) {
            const idStr = extractCellText(idCell);
            if (/^\d{1,4}$/.test(idStr)) {
              const parsed = parseInt(idStr, 10);
              if (!isNaN(parsed) && parsed >= 0 && parsed <= 5000) idVal = parsed;
            }
          }

          const pdfTitle = extractCellText(titleCell);

          if (!pdfTitle && idVal === undefined) {
            continue;
          }

          // Ensure numberCell points to the cell with the song number
          let numberCell = idCell;
          if (idVal === undefined && typeof titleCell.value === 'number') {
            idVal = Math.round(titleCell.value);
            numberCell = titleCell;
          }

          // Guard against legend rows placed without a "Legenda:" header
          if (
            idVal === undefined &&
            pdfTitle &&
            /^(legenda\b|n?běžně|instrument[aá]lk|lidovk|zp[ií]v[aá]\s+|duet\b)/i.test(pdfTitle)
          ) {
            const swatchColor = normalizeHexColor(resolveCellBgHex(idCell), '#ffffff');
            if (!seenLegendColors.has(swatchColor)) {
              seenLegendColors.add(swatchColor);
              legend.push({
                bgColor: swatchColor,
                singer: normalizeLegendSingerName(pdfTitle),
                description: pdfTitle,
              });
            }
            continue;
          }

          // ZÁSADNÍ PRAVIDLO: Barvu skladby určuje VÝHRADNĚ barva výplně u ČÍSLA (numberCell),
          // NIKOLIV barva pod názvem skladby (titleCell)!
          let bgColor = resolveCellBgHex(numberCell);

          if (bgColor === '#ffffff' && sheetName.toLowerCase().includes('lidovk')) {
            bgColor = '#ffffcc';
          }

          const finalBgColor = normalizeHexColor(bgColor, '#ffffff');
          const finalTextColor = '#000000'; // Purely black text, colored solely by cell background

          if (idVal !== undefined) {
            if (isPrimarySheet) {
              seenPrimaryIds.add(idVal);
            } else if (seenPrimaryIds.has(idVal)) {
              continue; // Do not allow secondary uncolored/draft sheets to pollute or collide
            }
          }

          items.push({
            id: idVal,
            pdf_title: pdfTitle || (idVal !== undefined ? `Skladba ${idVal}` : ''),
            textColor: finalTextColor,
            bgColor: finalBgColor,
            category: sheetName || undefined,
            isPrimarySheet,
          });
        }
      }
    }

    if (items.length > 0) {
      return { items, legend };
    }
  } catch (excelErr) {
    console.warn('ExcelJS parsing fallback to OpenXML:', excelErr);
  }

  // Fallback to our OpenXML styles parser
  return await parseXlsxWithLegend(buffer);
}

/**
 * Backward-compatible wrapper returning parsed XLSX song rows
 */
export async function parseXlsxWithExcelJs(buffer: ArrayBuffer): Promise<any[]> {
  const { items } = await parseXlsxWithExcelJsAndLegend(buffer);
  return items;
}

export interface DriveYearFolderCheck {
  year: number;
  folderName: string;
  folderId: string;
  accessible: boolean;
  mssSubfolderName?: string;
  mssSubfolderId?: string;
  mssSubfolderAccessible?: boolean;
}

/**
 * Tests connection to Google Drive and inspects configured structured folders
 */
export async function testDriveConnection(): Promise<{
  authOk: boolean;
  authMode?: 'oauth2' | 'service_account' | 'none';
  clientEmail?: string;
  projectId?: string;
  apiEnabled: boolean;
  activationUrl?: string;
  rootFolder: {
    configured: boolean;
    folderId: string;
    accessible: boolean;
    folderName?: string;
    error?: string;
  };
  dataFolder: {
    configured: boolean;
    folderId: string;
    accessible: boolean;
    folderName?: string;
    hasMssFile: boolean;
    hasXlsxFile: boolean;
    mssFileName?: string;
    xlsxFileName?: string;
    mssFiles?: string[];
    additionalLibraryFiles?: string[];
    error?: string;
  };
  osaFolder: {
    configured: boolean;
    folderId: string;
    accessible: boolean;
    folderName?: string;
    error?: string;
  };
  yearFolders: DriveYearFolderCheck[];
  exportFolder: {
    configured: boolean;
    folderId: string;
    accessible: boolean;
    folderName?: string;
    error?: string;
  };
  overallStatus: 'OK' | 'API_DISABLED' | 'AUTH_ERROR' | 'FOLDER_NOT_SHARED' | 'FILES_MISSING';
  message: string;
}> {
  const clientId = (process.env.GOOGLE_CLIENT_ID || PERMANENT_CLIENT_ID).trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || PERMANENT_CLIENT_SECRET).trim();
  const refreshToken = (process.env.GOOGLE_REFRESH_TOKEN || PERMANENT_REFRESH_TOKEN).trim();
  const isOAuth2 = Boolean(clientId && clientSecret && refreshToken);

  const clientEmail = (process.env.GOOGLE_CLIENT_EMAIL || PERMANENT_CLIENT_EMAIL).trim();
  const projectId = (process.env.GOOGLE_PROJECT_ID || 'pepeto-setlists').trim();
  const auth = getGoogleAuthClient();

  const authMode: 'oauth2' | 'service_account' | 'none' = isOAuth2
    ? 'oauth2'
    : auth
    ? 'service_account'
    : 'none';

  const emptyRoot = { configured: false, folderId: '', accessible: false };
  const emptyData = { configured: false, folderId: '', accessible: false, hasMssFile: false, hasXlsxFile: false };
  const emptyOsa = { configured: false, folderId: '', accessible: false };

  if (!auth) {
    return {
      authOk: false,
      authMode: 'none',
      clientEmail: clientEmail || undefined,
      projectId: projectId || undefined,
      apiEnabled: false,
      rootFolder: emptyRoot,
      dataFolder: emptyData,
      osaFolder: emptyOsa,
      yearFolders: [],
      exportFolder: emptyRoot,
      overallStatus: 'AUTH_ERROR',
      message: 'Google Drive credentials chybí v .env. Nastavte OAuth2 (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN) nebo Service Account (GOOGLE_CLIENT_EMAIL, GOOGLE_PRIVATE_KEY).',
    };
  }

  let token = '';
  try {
    token = await getDriveAccessToken();
  } catch (err: any) {
    const msg = err.message || '';
    if (msg.includes('Google Drive API') && msg.includes('has not been used')) {
      const match = msg.match(/https:\/\/[^\s]+/);
      return {
        authOk: true,
        clientEmail,
        projectId,
        apiEnabled: false,
        activationUrl: match ? match[0] : `https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=${projectId || '219849626989'}`,
        rootFolder: emptyRoot,
        dataFolder: emptyData,
        osaFolder: emptyOsa,
        yearFolders: [],
        exportFolder: emptyRoot,
        overallStatus: 'API_DISABLED',
        message: 'V Google Cloud projektu není aktivováno Google Drive API. Povolte ho kliknutím na aktivační odkaz.',
      };
    }
    const errData = err?.response?.data;
    const errDesc =
      typeof errData === 'object' && errData?.error_description
        ? String(errData.error_description)
        : '';
    const cleanToken = refreshToken.replace(/^["']|["']$/g, '').trim();
    const cleanClientId = clientId.replace(/^["']|["']$/g, '').trim();
    const tokenHint = !cleanToken
      ? 'chybí'
      : cleanToken.startsWith('1//')
      ? `OK (1//..., délka ${cleanToken.length})`
      : cleanToken.startsWith('ya29')
      ? 'CHYBA: vložen Access token (ya29...) místo Refresh tokenu (1//...)'
      : cleanToken.startsWith('4/')
      ? 'CHYBA: vložen Authorization code (4/...) místo Refresh tokenu (1//...)'
      : `neobvyklý formát (začíná "${cleanToken.slice(0, 4)}...", délka ${cleanToken.length})`;
    const clientIdHint = cleanClientId ? `${cleanClientId.slice(0, 22)}...` : 'chybí';

    return {
      authOk: false,
      authMode,
      clientEmail,
      projectId,
      apiEnabled: false,
      rootFolder: emptyRoot,
      dataFolder: emptyData,
      osaFolder: emptyOsa,
      yearFolders: [],
      exportFolder: emptyRoot,
      overallStatus: 'AUTH_ERROR',
      message: `Chyba ověření (${authMode}): ${msg}${errDesc ? ` (${errDesc})` : ''} | ClientID=${clientIdHint} | RefreshToken=${tokenHint}`,
    };
  }

  // Auth & API are OK, now check folders
  const { rootFolderId, dataFolderId, osaFolderId } = getActiveFolderIds();

  // 1. Inspect Root Folder ("Playlisty") & its yearly / OSA subfolders
  let rootAccessible = false;
  let rootFolderName = '';
  let rootError = '';
  let rootSubfolders: any[] = [];

  if (rootFolderId) {
    try {
      const url = `https://www.googleapis.com/drive/v3/files/${rootFolderId}?fields=id,name,mimeType,trashed&supportsAllDrives=true`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) {
        const json = await res.json();
        rootAccessible = true;
        rootFolderName = json.name;
        rootSubfolders = await listSubfoldersInFolder(rootFolderId, token);
      } else {
        const errJson = await res.json().catch(() => ({}));
        rootError = errJson.error?.message || `Složka nedostupná (${res.status})`;
      }
    } catch (e: any) {
      rootError = e.message;
    }
  }

  // 2. Inspect Data Folder ("Play listy MobileSheets_data")
  let dataAccessible = false;
  let dataFolderName = '';
  let dataError = '';
  let hasMss = false;
  let hasXlsx = false;
  let hasPrimaryMss = false;
  let mssName = '';
  let xlsxName = '';
  let mssFiles: string[] = [];
  let additionalLibraryFiles: string[] = [];

  if (dataFolderId) {
    try {
      const url = `https://www.googleapis.com/drive/v3/files/${dataFolderId}?fields=id,name,mimeType,trashed&supportsAllDrives=true`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) {
        const json = await res.json();
        dataAccessible = true;
        dataFolderName = json.name;

        const files = await listFilesInFolder(dataFolderId, token);
        const dedupMss = deduplicateMssFilesByLibraryId(files);
        const primaryMss = dedupMss.find((f) => isPrimaryPepetoMssFile(f.name || ''));
        const primaryXlsx = selectPrimaryPepetoXlsxFile(files);

        mssFiles = dedupMss.map((f) => String(f.name || '')).filter(Boolean);
        additionalLibraryFiles = dedupMss
          .filter((f) => !isPrimaryPepetoMssFile(f.name || ''))
          .map((f) => String(f.name || ''))
          .filter(Boolean);

        if (dedupMss.length > 0) {
          hasMss = true;
          hasPrimaryMss = Boolean(primaryMss);
          mssName = primaryMss?.name || dedupMss[0]?.name || '';
        }
        if (primaryXlsx) {
          hasXlsx = true;
          xlsxName = primaryXlsx.name;
        }
      } else {
        const errJson = await res.json().catch(() => ({}));
        dataError = errJson.error?.message || `Složka nedostupná (${res.status})`;
      }
    } catch (e: any) {
      dataError = e.message;
    }
  }

  // 3. Inspect OSA Folder ("Osa seznam")
  let osaAccessible = false;
  let osaFolderName = '';
  let osaError = '';
  let resolvedOsaFolderId = osaFolderId;

  const discoveredOsa = rootSubfolders.find((f) =>
    /^osa\s*[-_]?\s*seznam$/i.test(String(f.name || '').trim())
  );
  if (osaFolderId === PERMANENT_OSA_FOLDER_ID && discoveredOsa?.id) {
    resolvedOsaFolderId = discoveredOsa.id;
  }

  if (resolvedOsaFolderId) {
    try {
      const url = `https://www.googleapis.com/drive/v3/files/${resolvedOsaFolderId}?fields=id,name,mimeType,trashed&supportsAllDrives=true`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) {
        const json = await res.json();
        osaAccessible = true;
        osaFolderName = json.name;
      } else {
        const errJson = await res.json().catch(() => ({}));
        osaError = errJson.error?.message || `Složka nedostupná (${res.status})`;
      }
    } catch (e: any) {
      osaError = e.message;
    }
  }

  // 4. Assemble discovered + expected yearly folders (2025-2029+)
  const yearFolderMap = new Map<number, DriveYearFolderCheck>();
  for (const sub of rootSubfolders) {
    const match = String(sub.name || '')
      .trim()
      .match(/^play\s*list[ys]?\s*[-_]?\s*(\d{4})$/i);
    if (match) {
      const yr = parseInt(match[1], 10);
      yearFolderMap.set(yr, {
        year: yr,
        folderName: sub.name,
        folderId: sub.id,
        accessible: true,
      });
    }
  }
  for (const expectedYear of [2025, 2026, 2027, 2028, 2029]) {
    if (!yearFolderMap.has(expectedYear)) {
      yearFolderMap.set(expectedYear, {
        year: expectedYear,
        folderName: `Playlisty ${expectedYear}`,
        folderId: PERMANENT_YEAR_FOLDER_IDS[expectedYear] || '',
        accessible: false,
      });
    }
  }
  const yearFolders = await Promise.all(
    Array.from(yearFolderMap.values())
      .sort((a, b) => a.year - b.year)
      .map(async (yf): Promise<DriveYearFolderCheck> => {
        const expectedMssName = getYearlyMssSubfolderName(yf.folderName, yf.year);
        if (!yf.accessible || !yf.folderId) {
          return {
            ...yf,
            mssSubfolderName: expectedMssName,
            mssSubfolderAccessible: false,
          };
        }

        try {
          const yearSubfolders = await listSubfoldersInFolder(yf.folderId, token);
          const foundMss = findYearlyMssSubfolderFromEntries(
            yearSubfolders,
            yf.folderName,
            yf.year
          );
          if (foundMss) {
            return {
              ...yf,
              mssSubfolderName: foundMss.name,
              mssSubfolderId: foundMss.id,
              mssSubfolderAccessible: true,
            };
          }
        } catch (err) {
          console.warn(`Could not inspect MSS subfolder inside ${yf.folderName} (${yf.folderId}):`, err);
        }

        return {
          ...yf,
          mssSubfolderName: expectedMssName,
          mssSubfolderId: '',
          mssSubfolderAccessible: false,
        };
      })
  );

  let overallStatus: 'OK' | 'API_DISABLED' | 'AUTH_ERROR' | 'FOLDER_NOT_SHARED' | 'FILES_MISSING' = 'OK';
  let message = 'Spojení s Google Diskem i všemi strukturovanými složkami je plně funkční!';
  let apiEnabled = true;
  let activationUrl: string | undefined;

  const combinedError = `${rootError} ${dataError} ${osaError}`;
  if (combinedError.includes('Google Drive API has not been used') || combinedError.includes('is disabled')) {
    apiEnabled = false;
    overallStatus = 'API_DISABLED';
    const match = combinedError.match(/https:\/\/[^\s]+/);
    activationUrl = match ? match[0] : `https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=${projectId || '219849626989'}`;
    message = 'V Google Cloud projektu dosud NENÍ AKTIVOVÁNO Google Drive API. Klikněte na odkaz a povolte ho (tlačítko Enable).';
  } else if (!rootAccessible || !dataAccessible || !osaAccessible) {
    overallStatus = 'FOLDER_NOT_SHARED';
    message = `Aplikace nemá přístup ke všem složkám. Otevřete na Google Disku nadřazenou složku „Playlisty“ a nasdílejte ji jako Editor na účet: ${clientEmail || 'OAuth2 účet majitele'} (podsložky přístup zdědí).`;
  } else if (!hasMss || (hasPrimaryMss && !hasXlsx)) {
    overallStatus = 'FILES_MISSING';
    const missing = [];
    if (!hasMss) missing.push('.mss soubor');
    if (hasPrimaryMss && !hasXlsx) missing.push('Seznam not Pepeta komplet.xlsx / PEPETA_KOMPLET.xlsx');
    message = `Složka "${dataFolderName}" je přístupná, ale chybí v ní: ${missing.join(', ')}.`;
  }

  const rootReport = {
    configured: !!rootFolderId,
    folderId: rootFolderId,
    accessible: rootAccessible,
    folderName: rootFolderName,
    error: rootError,
  };

  return {
    authOk: true,
    authMode,
    clientEmail,
    projectId,
    apiEnabled,
    activationUrl,
    rootFolder: rootReport,
    dataFolder: {
      configured: !!dataFolderId,
      folderId: dataFolderId,
      accessible: dataAccessible,
      folderName: dataFolderName,
      hasMssFile: hasMss,
      hasXlsxFile: hasXlsx,
      mssFileName: mssName,
      xlsxFileName: xlsxName,
      mssFiles,
      additionalLibraryFiles,
      error: dataError,
    },
    osaFolder: {
      configured: !!resolvedOsaFolderId,
      folderId: resolvedOsaFolderId,
      accessible: osaAccessible,
      folderName: osaFolderName,
      error: osaError,
    },
    yearFolders,
    exportFolder: rootReport,
    overallStatus,
    message,
  };
}

/**
 * Synchronizes repertoire libraries from Google Drive.
 * - "Pepeto komplet setlist" pairs exclusively with "Seznam not Pepeta komplet" (.xlsx + legend + optional DB JSON).
 * - Every other .mss file in Play listy MobileSheets_data creates a separate standalone library without XLSX/Pepeto sync.
 */
export async function syncMasterSongsFromDrive(forceRefresh = false): Promise<{
  success: boolean;
  count: number;
  songs: Song[];
  libraries?: RepertoireLibrary[];
  defaultLibraryId?: string;
  dbSongs?: Song[];
  singerLegend?: PepetoSingerLegendItem[];
  syncedAt: number;
  source: 'google-drive' | 'cached' | 'fallback';
  message?: string;
}> {
  const buildCachedLibrariesFallback = (): RepertoireLibrary[] => {
    if (cachedLibraries.length > 0) return cachedLibraries;
    if (cachedSongs.length === 0) return [];
    return [
      {
        id: PRIMARY_PEPETO_LIBRARY_ID,
        name: 'Pepeto komplet setlist',
        sourceFileName: 'PEPETO_KOMPLET_SETLIST.mss',
        usesXlsxSync: true,
        isDefault: true,
        songs: cachedSongs,
        singerLegend: cachedLegend.length > 0 ? cachedLegend : undefined,
      },
    ];
  };

  // If we already have cached libraries/songs and force is not set, return cached
  if (!forceRefresh && (cachedLibraries.length > 0 || cachedSongs.length > 0) && lastSyncedAt) {
    const effectiveLibraries = buildCachedLibrariesFallback();
    const defaultLib =
      effectiveLibraries.find((l) => l.id === PRIMARY_PEPETO_LIBRARY_ID) || effectiveLibraries[0];
    return {
      success: true,
      count: cachedSongs.length,
      songs: cachedSongs,
      libraries: effectiveLibraries,
      defaultLibraryId: defaultLib?.id || PRIMARY_PEPETO_LIBRARY_ID,
      dbSongs: cachedDbSongs.length > 0 ? cachedDbSongs : undefined,
      singerLegend: cachedLegend.length > 0 ? cachedLegend : undefined,
      syncedAt: lastSyncedAt,
      source: 'cached',
    };
  }

  const auth = getGoogleAuthClient();
  const { dataFolderId } = getActiveFolderIds();

  if (!auth) {
    addLog('warning', 'SYNC_CONFIG_MISSING', 'Přihlašovací údaje ke Google Disku chybí v .env.');
    return {
      success: false,
      count: 0,
      songs: [],
      syncedAt: 0,
      source: 'google-drive',
      message: 'Google Drive přihlášení není nakonfigurováno.',
    };
  }

  try {
    addLog('info', 'SYNC_START', 'Zahajuji synchronizaci knihoven z Google Disku...');
    const token = await getServiceAccountAccessToken();

    // 1. List files inside Data Folder ("Play listy MobileSheets_data")
    let files: any[] = [];
    try {
      if (dataFolderId) {
        files = await listFilesInFolder(dataFolderId, token);
      } else {
        files = await searchDrive('trashed = false', token);
      }
    } catch (searchErr: any) {
      console.warn('Data folder listing failed, trying searchDrive fallback:', searchErr);
      if (dataFolderId) {
        files = await searchDrive(`'${dataFolderId}' in parents and trashed = false`, token).catch(() => []);
      }
    }

    const nonFolderFiles = files.filter(
      (f) =>
        f?.mimeType !== 'application/vnd.google-apps.folder' &&
        !String(f?.name || '').trim().startsWith('~$')
    );

    // 2. Collect all unique .mss files in the data folder (newest modifiedTime wins per library ID)
    let deduplicatedMss = deduplicateMssFilesByLibraryId(nonFolderFiles);
    let primaryMssFile = deduplicatedMss.find((f) => isPrimaryPepetoMssFile(f.name || ''));

    // Targeted global fallback for the primary Pepeto MSS file only if absent from dataFolder
    if (!primaryMssFile) {
      try {
        const globalMss = await searchDrive(
          "(name contains 'PEPETO_KOMPLET' or name contains 'Pepeto komplet') and trashed = false",
          token
        );
        const candidates = sortFilesNewestFirst(
          globalMss.filter(
            (f) =>
              f?.mimeType !== 'application/vnd.google-apps.folder' &&
              isPrimaryPepetoMssFile(f?.name || '')
          )
        );
        if (candidates[0]) {
          primaryMssFile = candidates[0];
          deduplicatedMss = [primaryMssFile, ...deduplicatedMss];
        }
      } catch (globalErr) {
        console.warn('Global fallback search for primary Pepeto MSS failed:', globalErr);
      }
    }

    // 3. Locate the SINGLE authoritative XLSX file ("Seznam not Pepeta komplet")
    let primaryXlsxFile = selectPrimaryPepetoXlsxFile(nonFolderFiles);
    if (primaryMssFile && !primaryXlsxFile) {
      try {
        const globalXlsx = await searchDrive(
          "(name contains 'PEPETA_KOMPLET' or name contains 'Pepeta komplet' or name contains 'pepeta komplet') and trashed = false",
          token
        );
        primaryXlsxFile = selectPrimaryPepetoXlsxFile(globalXlsx);
      } catch (globalXlsxErr) {
        console.warn('Global fallback search for Pepeta komplet XLSX failed:', globalXlsxErr);
      }
    }

    if (deduplicatedMss.length === 0) {
      const errStr =
        'Na Google Disku ve složce dat (Play listy MobileSheets_data) nebyl nalezen žádný .mss soubor.';
      addLog('error', 'SYNC_FILES_MISSING', errStr);
      throw new Error(errStr);
    }

    const secondaryMssFiles = deduplicatedMss.filter(
      (f) => f !== primaryMssFile && !isPrimaryPepetoMssFile(f.name || '')
    );

    // 4. Optional rich metadata DB JSON (used EXCLUSIVELY for Pepeto komplet setlist)
    let driveDbSongs: Song[] = [];
    if (primaryMssFile) {
      const dbJsonFile =
        nonFolderFiles.find((f) => String(f.name || '').toLowerCase() === 'pepeto-songs-app-db.json') ||
        nonFolderFiles.find((f) => String(f.name || '').toLowerCase() === 'pepeto-songs-database.json');

      if (dbJsonFile) {
        try {
          const dbBuffer = await downloadFileFromDrive(dbJsonFile.id, token);
          const dbParsed = JSON.parse(new TextDecoder('utf-8').decode(dbBuffer));
          if (Array.isArray(dbParsed?.songs)) {
            driveDbSongs = dbParsed.songs;
            addLog(
              'info',
              'SYNC_DB_JSON',
              `Načtena rozšířená databáze pro Pepeto (${dbJsonFile.name}: ${driveDbSongs.length} záznamů).`
            );
          }
        } catch (dbErr: any) {
          console.warn('Optional Drive DB JSON parse failed:', dbErr?.message);
        }
      }
    }

    const builtLibraries: RepertoireLibrary[] = [];
    const warnings: string[] = [];
    let primaryLegend: PepetoSingerLegendItem[] = [];

    // 5. Process the ONLY Pepeto XLSX-paired library: "Pepeto komplet setlist"
    if (primaryMssFile) {
      if (primaryXlsxFile) {
        addLog(
          'info',
          'SYNC_DOWNLOADING',
          `Páruji hlavní knihovnu: ${primaryMssFile.name} (${primaryMssFile.id}) + ${primaryXlsxFile.name} (${primaryXlsxFile.id})`
        );
        const [mssBuffer, xlsxBuffer] = await Promise.all([
          downloadFileFromDrive(primaryMssFile.id, token),
          downloadFileFromDrive(primaryXlsxFile.id, token),
        ]);
        const mssText = new TextDecoder('utf-8').decode(mssBuffer);
        const parsedMss = parseMssXml(mssText);
        const { items: parsedXlsx, legend: parsedLegend } = await parseXlsxWithExcelJsAndLegend(xlsxBuffer);

        lastParsedXlsx = parsedXlsx;
        lastParsedLegend = parsedLegend;
        primaryLegend = parsedLegend;

        const coloredInXlsx = parsedXlsx.filter((x) => x.bgColor && x.bgColor !== '#ffffff');
        addLog(
          'info',
          'XLSX_STATS',
          `XLSX (${primaryXlsxFile.name}) skladeb: ${parsedXlsx.length}, obarvených: ${coloredInXlsx.length}`
        );
        if (parsedLegend.length > 0) {
          addLog(
            'info',
            'XLSX_LEGEND',
            `Legenda z Excelu (${parsedLegend.length} barev): ${parsedLegend.map((l) => `${l.bgColor}=${l.singer}`).join(', ')}`
          );
        }

        const paired = pairMssAndXlsx(parsedMss, parsedXlsx, parsedLegend).map((s) => ({
          ...s,
          libraryId: PRIMARY_PEPETO_LIBRARY_ID,
          libraryName: 'Pepeto komplet setlist',
        }));
        if (paired.length === 0) {
          throw new Error(`Soubor „${primaryMssFile.name}“ neobsahuje žádné platné skladby.`);
        }

        builtLibraries.push({
          id: PRIMARY_PEPETO_LIBRARY_ID,
          name: 'Pepeto komplet setlist',
          sourceFileName: primaryMssFile.name,
          driveFileId: primaryMssFile.id,
          modifiedTime: primaryMssFile.modifiedTime,
          usesXlsxSync: true,
          xlsxFileName: primaryXlsxFile.name,
          isDefault: true,
          songs: paired,
          singerLegend: parsedLegend.length > 0 ? parsedLegend : undefined,
        });
      } else {
        const missingMsg =
          'Chybí XLSX soubor „Seznam not Pepeta komplet.xlsx“ (PEPETA_KOMPLET.xlsx) pro spárování s Pepeto komplet setlist.';
        addLog('warning', 'SYNC_XLSX_MISSING', missingMsg);
        if (secondaryMssFiles.length === 0) {
          throw new Error(`Na Google Disku ve složce dat chybí požadovaný soubor: Seznam not Pepeta komplet.xlsx`);
        }
        warnings.push(missingMsg);
        const mssBuffer = await downloadFileFromDrive(primaryMssFile.id, token);
        const parsedMss = parseMssXml(new TextDecoder('utf-8').decode(mssBuffer));
        const standaloneSongs = convertStandaloneMssToSongs(
          parsedMss,
          PRIMARY_PEPETO_LIBRARY_ID,
          'Pepeto komplet setlist'
        );
        if (standaloneSongs.length > 0) {
          builtLibraries.push({
            id: PRIMARY_PEPETO_LIBRARY_ID,
            name: 'Pepeto komplet setlist',
            sourceFileName: primaryMssFile.name,
            driveFileId: primaryMssFile.id,
            modifiedTime: primaryMssFile.modifiedTime,
            usesXlsxSync: false,
            isDefault: true,
            songs: standaloneSongs,
          });
        }
      }
    }

    // 6. Process all OTHER .mss files as independent standalone libraries (NO XLSX, NO Pepeto DB)
    for (const secFile of secondaryMssFiles) {
      const libName = formatLibraryDisplayName(secFile.name, false);
      const libId = buildLibraryId(secFile.name, false);
      try {
        const secBuffer = await downloadFileFromDrive(secFile.id, token);
        const secText = new TextDecoder('utf-8').decode(secBuffer);
        const parsedSecMss = parseMssXml(secText);
        const standaloneSongs = convertStandaloneMssToSongs(parsedSecMss, libId, libName);

        if (standaloneSongs.length === 0) {
          addLog('warning', 'SYNC_LIBRARY_SKIP', `Knihovna „${secFile.name}“ neobsahuje žádné skladby a byla přeskočena.`);
          continue;
        }

        builtLibraries.push({
          id: libId,
          name: libName,
          sourceFileName: secFile.name,
          driveFileId: secFile.id,
          modifiedTime: secFile.modifiedTime,
          usesXlsxSync: false,
          isDefault: false,
          songs: standaloneSongs,
        });
        addLog(
          'info',
          'SYNC_LIBRARY_LOADED',
          `Načtena samostatná MSS knihovna „${libName}“ (${secFile.name}): ${standaloneSongs.length} skladeb (bez XLSX).`
        );
      } catch (secErr: any) {
        addLog(
          'warning',
          'SYNC_LIBRARY_SKIP',
          `Chyba při načítání MSS knihovny „${secFile.name}“: ${secErr?.message || 'neznámá chyba'}`
        );
      }
    }

    // 7. Sort libraries: primary Pepeto library first, then standalone libraries alphabetically (Czech locale)
    builtLibraries.sort((a, b) => {
      if (a.id === PRIMARY_PEPETO_LIBRARY_ID && b.id !== PRIMARY_PEPETO_LIBRARY_ID) return -1;
      if (b.id === PRIMARY_PEPETO_LIBRARY_ID && a.id !== PRIMARY_PEPETO_LIBRARY_ID) return 1;
      return a.name.localeCompare(b.name, 'cs');
    });

    if (builtLibraries.length === 0 || builtLibraries.every((l) => l.songs.length === 0)) {
      throw new Error('Při parsování souborů .mss nebyly nalezeny žádné skladby.');
    }

    const defaultLib =
      builtLibraries.find((l) => l.id === PRIMARY_PEPETO_LIBRARY_ID) || builtLibraries[0];

    cachedLibraries = builtLibraries;
    cachedSongs = defaultLib.songs;
    if (primaryLegend.length > 0) {
      cachedLegend = primaryLegend;
    }
    if (driveDbSongs.length > 0) {
      cachedDbSongs = driveDbSongs;
    }
    lastSyncedAt = Date.now();

    const summaryMsg =
      `Synchronizováno ${builtLibraries.length} knihoven (${builtLibraries
        .map((l) => `${l.name}: ${l.songs.length}${l.usesXlsxSync ? ' [XLSX]' : ' [MSS]'}`)
        .join('; ')})` + (warnings.length > 0 ? ` — Upozornění: ${warnings.join(' ')}` : '');
    addLog('success', 'SYNC_SUCCESS', summaryMsg);

    return {
      success: true,
      count: cachedSongs.length,
      songs: cachedSongs,
      libraries: cachedLibraries,
      defaultLibraryId: defaultLib.id,
      dbSongs: driveDbSongs.length > 0 ? driveDbSongs : undefined,
      singerLegend: primaryLegend.length > 0 ? primaryLegend : undefined,
      syncedAt: lastSyncedAt,
      source: 'google-drive',
      message: summaryMsg,
    };
  } catch (err: any) {
    addLog('error', 'SYNC_ERROR', `Chyba při synchronizaci: ${err.message}`);
    const fallbackLibraries = buildCachedLibrariesFallback();
    if (cachedSongs.length > 0 || fallbackLibraries.length > 0) {
      const defaultLib =
        fallbackLibraries.find((l) => l.id === PRIMARY_PEPETO_LIBRARY_ID) || fallbackLibraries[0];
      return {
        success: true,
        count: cachedSongs.length,
        songs: cachedSongs,
        libraries: fallbackLibraries,
        defaultLibraryId: defaultLib?.id || PRIMARY_PEPETO_LIBRARY_ID,
        dbSongs: cachedDbSongs.length > 0 ? cachedDbSongs : undefined,
        singerLegend: cachedLegend.length > 0 ? cachedLegend : undefined,
        syncedAt: lastSyncedAt || Date.now(),
        source: 'cached',
        message: `Synchronizace selhala (${err.message}), použita stávající cache (${fallbackLibraries.length} knihoven).`,
      };
    }

    return {
      success: false,
      count: 0,
      songs: [],
      syncedAt: 0,
      source: 'google-drive',
      message: `Chyba při stahování z Google Disku: ${err.message}`,
    };
  }
}

export interface ExportDriveOptions {
  allowOverwrite?: boolean;
  confirmOverwrite?: boolean;
  role?: 'admin' | 'user';
  tokenVerified?: boolean;
  eventName?: string;
  eventDate?: string;
}

/**
 * Uploads an exported PDF directly to the year-resolved folder inside Google Drive "Playlisty"
 * (e.g. "Playlisty 2027") and uploads the exported MSS XML into its dedicated "<yearFolder>_mss"
 * subfolder (e.g. "Playlisty 2027_mss").
 */
export async function exportToGoogleDrive(
  fileName: string,
  mssXml: string,
  pdfBase64?: string,
  options?: ExportDriveOptions
): Promise<{
  success: boolean;
  mssFileId?: string;
  pdfFileId?: string;
  fileName: string;
  folderId?: string;
  folderName?: string;
  mssFolderId?: string;
  mssFolderName?: string;
  resolvedYear?: number;
  yearSource?: EventYearSource;
  updatedExisting?: boolean;
  code?: 'FILE_ALREADY_EXISTS' | 'OVERWRITE_CONFIRMATION_REQUIRED';
  canOverwrite?: boolean;
  authRole?: 'admin' | 'user';
  tokenVerified?: boolean;
  statusCode?: number;
  existingFiles?: string[];
  error?: string;
  message?: string;
}> {
  const allowOverwrite = options?.allowOverwrite === true;
  const confirmOverwrite = options?.confirmOverwrite === true;
  const effectiveRole = options?.role || (allowOverwrite ? 'admin' : 'user');
  const auth = getGoogleAuthClient();

  const safeFileName = fileName.trim().replace(/\.mss$/i, '') || 'Setlist';
  const mssTargetName = `${safeFileName}.mss`;
  const pdfTargetName = `${safeFileName}.pdf`;
  const yearResolution = resolveEventYear({
    eventDate: options?.eventDate,
    eventName: options?.eventName,
    fileName: safeFileName,
  });

  if (!auth) {
    addLog(
      'warning',
      'EXPORT_LOCAL_ONLY',
      `Export "${mssTargetName}" dokončen lokálně (cílové složky: PDF → Playlisty / ${yearResolution.targetFolderName}, MSS → Playlisty / ${yearResolution.targetFolderName} / ${yearResolution.targetMssSubfolderName}). Pro uložení na Google Disk nastavte přihlášení v .env.`
    );
    lastExportedAt = Date.now();
    return {
      success: true,
      fileName: mssTargetName,
      folderName: yearResolution.targetFolderName,
      mssFolderName: yearResolution.targetMssSubfolderName,
      resolvedYear: yearResolution.year,
      yearSource: yearResolution.source,
      canOverwrite: allowOverwrite,
      authRole: effectiveRole,
      tokenVerified: options?.tokenVerified,
      message: `Export připraven k lokálnímu stažení (cíl na Disku: PDF → Playlisty / ${yearResolution.targetFolderName}, MSS → Playlisty / ${yearResolution.targetFolderName} / ${yearResolution.targetMssSubfolderName}; přidejte Google Drive přihlášení do .env pro upload).`,
    };
  }

  try {
    addLog(
      'info',
      'EXPORT_START',
      `Ukládám PDF do "${yearResolution.targetFolderName}" a MSS "${mssTargetName}" do podsložky "${yearResolution.targetMssSubfolderName}" (zdroj roku: ${yearResolution.source}, role: ${effectiveRole})...`
    );
    const token = await getDriveAccessToken();

    // 1. Resolve target yearly folder inside "Playlisty" (PDF destination)
    const { folderId: targetFolderId, folderName: targetFolderName } =
      await resolveYearlyPlaylistFolder(yearResolution.year, token);

    // 2. Inspect yearly folder entries and locate (read-only) the dedicated "_mss" subfolder
    const yearFolderEntries = await listFilesInFolder(targetFolderId, token);
    const yearFolderFiles = yearFolderEntries.filter(
      (f) => f?.mimeType !== 'application/vnd.google-apps.folder'
    );
    const mssSubfolderLookup = await resolveYearlyMssSubfolder(
      targetFolderId,
      targetFolderName,
      yearResolution.year,
      token,
      { createIfMissing: false, prelistedEntries: yearFolderEntries }
    );
    let mssFolderId = mssSubfolderLookup.folderId;
    let mssFolderName = mssSubfolderLookup.folderName;

    const mssFolderFiles = mssFolderId
      ? (await listFilesInFolder(mssFolderId, token)).filter(
          (f) => f?.mimeType !== 'application/vnd.google-apps.folder'
        )
      : [];

    // Check existing files separately in each target folder (newest match first)
    const existingMss = findNewestMatchingFile(mssFolderFiles, mssTargetName);
    const existingPdf = pdfBase64 ? findNewestMatchingFile(yearFolderFiles, pdfTargetName) : undefined;

    const existingMatches: string[] = [];
    if (existingMss?.name) existingMatches.push(`${mssFolderName}/${existingMss.name}`);
    if (existingPdf?.name) existingMatches.push(`${targetFolderName}/${existingPdf.name}`);

    // Atomic conflict check BEFORE creating subfolder or uploading either .mss or .pdf
    if (existingMatches.length > 0) {
      if (!allowOverwrite) {
        const conflictMsg = `Setlist „${safeFileName}“ už na Google Disku existuje (${existingMatches.join(', ')}). S vaším PINem nelze existující soubory přepisovat – změňte prosím název setlistu a zkuste export znovu.`;
        addLog(
          'warning',
          'EXPORT_OVERWRITE_BLOCKED',
          `Blokován pokus o přepis (${effectiveRole}): ${existingMatches.join(', ')} ve složce ${targetFolderName} (${targetFolderId}).`
        );
        return {
          success: false,
          code: 'FILE_ALREADY_EXISTS',
          statusCode: 409,
          canOverwrite: false,
          authRole: effectiveRole,
          tokenVerified: options?.tokenVerified,
          fileName: mssTargetName,
          folderId: targetFolderId,
          folderName: targetFolderName,
          mssFolderId: mssFolderId || undefined,
          mssFolderName,
          resolvedYear: yearResolution.year,
          yearSource: yearResolution.source,
          existingFiles: existingMatches,
          error: conflictMsg,
          message: conflictMsg,
        };
      }

      if (!confirmOverwrite) {
        const confirmMsg = `Setlist „${safeFileName}“ už na Google Disku existuje (${existingMatches.join(', ')}). Chcete stávající soubory přepsat, nebo setlist přejmenovat?`;
        addLog(
          'info',
          'EXPORT_OVERWRITE_CONFIRM',
          `Vyžádáno potvrzení přepisu (${effectiveRole}): ${existingMatches.join(', ')} ve složce ${targetFolderName} (${targetFolderId}).`
        );
        return {
          success: false,
          code: 'OVERWRITE_CONFIRMATION_REQUIRED',
          statusCode: 409,
          canOverwrite: true,
          authRole: effectiveRole,
          tokenVerified: options?.tokenVerified,
          fileName: mssTargetName,
          folderId: targetFolderId,
          folderName: targetFolderName,
          mssFolderId: mssFolderId || undefined,
          mssFolderName,
          resolvedYear: yearResolution.year,
          yearSource: yearResolution.source,
          existingFiles: existingMatches,
          error: confirmMsg,
          message: confirmMsg,
        };
      }
    }

    // Ensure the dedicated "_mss" subfolder exists before uploading .mss
    if (!mssFolderId) {
      const createdSubfolder = await resolveYearlyMssSubfolder(
        targetFolderId,
        targetFolderName,
        yearResolution.year,
        token,
        { createIfMissing: true, prelistedEntries: yearFolderEntries }
      );
      mssFolderId = createdSubfolder.folderId;
      mssFolderName = createdSubfolder.folderName;
      if (!mssFolderId) {
        throw new Error(
          `Nepodařilo se připravit cílovou podsložku „${mssFolderName}“ ve složce „${targetFolderName}“.`
        );
      }
    }

    const canPatchNow = allowOverwrite && confirmOverwrite;
    const existingMssId = canPatchNow && existingMss?.id ? existingMss.id : null;

    // 3. Upload or update MSS XML file into "<yearFolder>_mss"
    const mssBoundary = '-------MssBoundary' + Math.random().toString(36).substring(2);
    const mssMetadata = existingMssId
      ? { name: mssTargetName }
      : { name: mssTargetName, parents: [mssFolderId] };

    const mssBody =
      `--${mssBoundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(mssMetadata)}\r\n` +
      `--${mssBoundary}\r\n` +
      `Content-Type: text/xml; charset=UTF-8\r\n\r\n` +
      `${mssXml}\r\n` +
      `--${mssBoundary}--`;

    const mssEndpoint = existingMssId
      ? `https://www.googleapis.com/upload/drive/v3/files/${existingMssId}?uploadType=multipart&supportsAllDrives=true`
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true';

    const mssRes = await fetch(mssEndpoint, {
      method: existingMssId ? 'PATCH' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${mssBoundary}`,
      },
      body: mssBody,
    });

    if (!mssRes.ok) {
      const errText = await mssRes.text();
      throw new Error(`Chyba při nahrávání MSS na Disk (${mssRes.status}): ${errText}`);
    }

    const mssResult = await mssRes.json();
    let pdfFileId: string | undefined;

    // 4. If PDF Base64 is also supplied, upload or overwrite PDF directly into the yearly folder
    if (pdfBase64) {
      const pdfUpload = await uploadPdfToDriveFolder(
        targetFolderId,
        pdfTargetName,
        pdfBase64,
        token,
        existingPdf?.id || null,
        canPatchNow
      );
      if (!pdfUpload.pdfFileId) {
        throw new Error(
          `Chyba při ukládání/přepsání PDF souboru "${pdfTargetName}" na Google Disk (${pdfUpload.statusCode}): ${pdfUpload.errorText || 'Neznámá chyba'}`
        );
      }
      pdfFileId = pdfUpload.pdfFileId;
    }

    const updatedExisting = Boolean(existingMssId || (canPatchNow && existingPdf?.id));
    lastExportedAt = Date.now();
    addLog(
      'success',
      'EXPORT_SUCCESS',
      pdfBase64
        ? `Export "${safeFileName}" ${updatedExisting ? 'aktualizován (přepsán)' : 'uložen'}: PDF → "${targetFolderName}" (${targetFolderId}), MSS → "${targetFolderName} / ${mssFolderName}" (${mssFolderId}).`
        : `Soubor "${mssTargetName}" byl úspěšně ${updatedExisting ? 'aktualizován (přepsán)' : 'uložen'} na Google Disk do složky "${targetFolderName} / ${mssFolderName}" (${mssFolderId}).`
    );

    const successMsg = pdfBase64
      ? updatedExisting
        ? `Setlist „${safeFileName}“ byl aktualizován: PDF → „Playlisty / ${targetFolderName}“, MSS → „Playlisty / ${targetFolderName} / ${mssFolderName}“!`
        : `Setlist „${safeFileName}“ byl uložen: PDF → „Playlisty / ${targetFolderName}“, MSS → „Playlisty / ${targetFolderName} / ${mssFolderName}“!`
      : updatedExisting
      ? `Setlist „${mssTargetName}“ byl úspěšně aktualizován (přepsán) na Google Disku ve složce „Playlisty / ${targetFolderName} / ${mssFolderName}“!`
      : `Setlist „${mssTargetName}“ byl úspěšně uložen na Google Disk do složky „Playlisty / ${targetFolderName} / ${mssFolderName}“!`;

    return {
      success: true,
      mssFileId: mssResult.id,
      pdfFileId,
      fileName: mssTargetName,
      folderId: targetFolderId,
      folderName: targetFolderName,
      mssFolderId,
      mssFolderName,
      resolvedYear: yearResolution.year,
      yearSource: yearResolution.source,
      updatedExisting,
      canOverwrite: allowOverwrite,
      authRole: effectiveRole,
      tokenVerified: options?.tokenVerified,
      message: successMsg,
    };
  } catch (err: any) {
    addLog('error', 'EXPORT_ERROR', `Chyba při exportu na Disk: ${err.message}`);
    return {
      success: false,
      fileName: mssTargetName,
      folderName: yearResolution.targetFolderName,
      mssFolderName: yearResolution.targetMssSubfolderName,
      resolvedYear: yearResolution.year,
      yearSource: yearResolution.source,
      authRole: effectiveRole,
      tokenVerified: options?.tokenVerified,
      message: `Chyba při ukládání na Google Disk: ${err.message}`,
    };
  }
}

async function uploadPdfToDriveFolder(
  targetFolderId: string,
  pdfTargetName: string,
  pdfBase64: string,
  token: string,
  existingFileId?: string | null,
  allowOverwrite = true
): Promise<{ pdfFileId?: string; updatedExisting: boolean; statusCode: number; errorText?: string }> {
  let resolvedExistingId: string | null;
  if (existingFileId === undefined) {
    const folderFiles = await listFilesInFolder(targetFolderId, token);
    const normalizedTarget = normalizeDriveFileName(pdfTargetName);
    const match = folderFiles.find((f) => normalizeDriveFileName(f.name || '') === normalizedTarget);
    resolvedExistingId = match?.id || null;
  } else {
    resolvedExistingId = existingFileId;
  }

  if (!allowOverwrite && resolvedExistingId) {
    return {
      updatedExisting: true,
      statusCode: 409,
      errorText: 'FILE_ALREADY_EXISTS',
    };
  }

  const shouldPatch = Boolean(allowOverwrite && resolvedExistingId);
  const pdfBuffer = Buffer.from(pdfBase64.replace(/^data:application\/pdf;base64,/, ''), 'base64');
  const pdfMetadata = shouldPatch
    ? { name: pdfTargetName }
    : { name: pdfTargetName, parents: [targetFolderId] };

  const pdfBoundary = '-------PdfBoundary' + Math.random().toString(36).substring(2);
  const metaPart = Buffer.from(
    `--${pdfBoundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(pdfMetadata)}\r\n--${pdfBoundary}\r\nContent-Type: application/pdf\r\n\r\n`
  );
  const closePart = Buffer.from(`\r\n--${pdfBoundary}--`);
  const multipartPdf = Buffer.concat([metaPart, pdfBuffer, closePart]);

  const pdfEndpoint = shouldPatch
    ? `https://www.googleapis.com/upload/drive/v3/files/${resolvedExistingId}?uploadType=multipart&supportsAllDrives=true`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true';

  const pdfRes = await fetch(pdfEndpoint, {
    method: shouldPatch ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': `multipart/related; boundary=${pdfBoundary}`,
    },
    body: multipartPdf,
  });

  if (!pdfRes.ok) {
    return {
      updatedExisting: shouldPatch,
      statusCode: pdfRes.status,
      errorText: await pdfRes.text(),
    };
  }

  const pdfJson = await pdfRes.json();
  return {
    pdfFileId: pdfJson.id,
    updatedExisting: shouldPatch,
    statusCode: pdfRes.status,
  };
}

/**
 * Uploads a PDF-only file (e.g. "Seznam pro OSA - <název akce> <datum>.pdf") exclusively
 * into the configured Google Drive "Osa seznam" folder inside "Playlisty".
 */
export async function uploadPdfOnlyToGoogleDrive(
  fileName: string,
  pdfBase64: string,
  options?: ExportDriveOptions
): Promise<{
  success: boolean;
  pdfFileId?: string;
  fileName: string;
  folderId?: string;
  folderName?: string;
  updatedExisting?: boolean;
  code?: 'FILE_ALREADY_EXISTS' | 'OVERWRITE_CONFIRMATION_REQUIRED';
  canOverwrite?: boolean;
  authRole?: 'admin' | 'user';
  tokenVerified?: boolean;
  statusCode?: number;
  existingFiles?: string[];
  error?: string;
  message: string;
}> {
  const allowOverwrite = options?.allowOverwrite === true;
  const confirmOverwrite = options?.confirmOverwrite === true;
  const effectiveRole = options?.role || (allowOverwrite ? 'admin' : 'user');
  const auth = getGoogleAuthClient();
  const safeBase = fileName.trim().replace(/\.pdf$/i, '') || 'Seznam pro OSA';
  const pdfTargetName = `${safeBase}.pdf`;

  if (!auth) {
    const errMsg =
      'Google Drive přihlášení není na serveru nakonfigurováno. Seznam pro OSA nelze uložit na Google Disk (složka Playlisty / Osa seznam).';
    addLog('error', 'OSA_EXPORT_AUTH_MISSING', `${pdfTargetName}: ${errMsg}`);
    return {
      success: false,
      fileName: pdfTargetName,
      folderName: 'Osa seznam',
      canOverwrite: allowOverwrite,
      authRole: effectiveRole,
      tokenVerified: options?.tokenVerified,
      message: errMsg,
    };
  }

  if (!pdfBase64 || !pdfBase64.trim()) {
    return {
      success: false,
      fileName: pdfTargetName,
      folderName: 'Osa seznam',
      canOverwrite: allowOverwrite,
      authRole: effectiveRole,
      tokenVerified: options?.tokenVerified,
      message: 'Chybí obsah vygenerovaného PDF souboru.',
    };
  }

  try {
    const token = await getDriveAccessToken();
    const { folderId: targetFolderId, folderName: targetFolderName } = await resolveOsaFolder(token);

    addLog(
      'info',
      'OSA_EXPORT_START',
      `Ukládám OSA PDF "${pdfTargetName}" do složky ${targetFolderName} (role: ${effectiveRole})...`
    );

    const folderFiles = await listFilesInFolder(targetFolderId, token);
    const existingPdf = findNewestMatchingFile(folderFiles, pdfTargetName);

    if (existingPdf) {
      if (!allowOverwrite) {
        const conflictMsg = `Soubor „${existingPdf.name}“ už ve složce „${targetFolderName}“ na Google Disku existuje. S vaším PINem nelze existující soubory přepisovat – změňte prosím název akce a zkuste export znovu.`;
        addLog(
          'warning',
          'OSA_EXPORT_OVERWRITE_BLOCKED',
          `Blokován pokus o přepis OSA PDF (${effectiveRole}): ${existingPdf.name} ve složce ${targetFolderName} (${targetFolderId}).`
        );
        return {
          success: false,
          code: 'FILE_ALREADY_EXISTS',
          statusCode: 409,
          canOverwrite: false,
          authRole: effectiveRole,
          tokenVerified: options?.tokenVerified,
          fileName: pdfTargetName,
          folderId: targetFolderId,
          folderName: targetFolderName,
          existingFiles: [existingPdf.name],
          error: conflictMsg,
          message: conflictMsg,
        };
      }

      if (!confirmOverwrite) {
        const confirmMsg = `Soubor „${existingPdf.name}“ už ve složce „${targetFolderName}“ na Google Disku existuje. Chcete jej přepsat, nebo změnit název / datum akce?`;
        addLog(
          'info',
          'OSA_EXPORT_OVERWRITE_CONFIRM',
          `Vyžádáno potvrzení přepisu OSA PDF (${effectiveRole}): ${existingPdf.name} ve složce ${targetFolderName} (${targetFolderId}).`
        );
        return {
          success: false,
          code: 'OVERWRITE_CONFIRMATION_REQUIRED',
          statusCode: 409,
          canOverwrite: true,
          authRole: effectiveRole,
          tokenVerified: options?.tokenVerified,
          fileName: pdfTargetName,
          folderId: targetFolderId,
          folderName: targetFolderName,
          existingFiles: [existingPdf.name],
          error: confirmMsg,
          message: confirmMsg,
        };
      }
    }

    const canPatchNow = allowOverwrite && confirmOverwrite;
    const uploadRes = await uploadPdfToDriveFolder(
      targetFolderId,
      pdfTargetName,
      pdfBase64,
      token,
      existingPdf?.id || null,
      canPatchNow
    );
    if (!uploadRes.pdfFileId) {
      throw new Error(
        `Chyba při nahrávání PDF na Google Disk (${uploadRes.statusCode}): ${uploadRes.errorText || 'Neznámá chyba'}`
      );
    }

    lastExportedAt = Date.now();
    addLog(
      'success',
      'OSA_EXPORT_SUCCESS',
      `Seznam pro OSA "${pdfTargetName}" byl úspěšně ${uploadRes.updatedExisting ? 'aktualizován (přepsán)' : 'uložen'} na Google Disk (ID: ${uploadRes.pdfFileId}, složka: ${targetFolderName} / ${targetFolderId}).`
    );

    return {
      success: true,
      pdfFileId: uploadRes.pdfFileId,
      fileName: pdfTargetName,
      folderId: targetFolderId,
      folderName: targetFolderName,
      updatedExisting: uploadRes.updatedExisting,
      canOverwrite: allowOverwrite,
      authRole: effectiveRole,
      tokenVerified: options?.tokenVerified,
      message: uploadRes.updatedExisting
        ? `Seznam pro OSA „${pdfTargetName}“ byl úspěšně aktualizován (přepsán) na Google Disku ve složce „Playlisty / ${targetFolderName}“.`
        : `Seznam pro OSA „${pdfTargetName}“ byl úspěšně uložen na Google Disk do složky „Playlisty / ${targetFolderName}“.`,
    };
  } catch (err: any) {
    addLog('error', 'OSA_EXPORT_ERROR', `Chyba při exportu seznamu pro OSA na Disk: ${err.message}`);
    return {
      success: false,
      fileName: pdfTargetName,
      folderName: 'Osa seznam',
      authRole: effectiveRole,
      tokenVerified: options?.tokenVerified,
      message: `Chyba při ukládání seznamu pro OSA na Google Disk: ${err.message}`,
    };
  }
}

export interface DriveSetlistFolderOption {
  key: string;
  label: string;
  folderId: string;
  kind: 'year' | 'osa';
  year?: number;
}

export interface DriveSetlistFileEntry {
  id: string;
  name: string;
  mimeType?: string;
  size?: string;
  modifiedTime?: string;
  folderKey: string;
  folderName: string;
  folderId: string;
  fileType: 'mss' | 'pdf';
}

function buildFallbackDriveSetlistFolders(osaFolderId: string): DriveSetlistFolderOption[] {
  const yearOptions: DriveSetlistFolderOption[] = Object.entries(PERMANENT_YEAR_FOLDER_IDS)
    .map(([yr, id]) => ({
      key: `year:${yr}`,
      label: `Playlisty ${yr}`,
      folderId: id,
      kind: 'year' as const,
      year: parseInt(yr, 10),
    }))
    .sort((a, b) => (a.year || 0) - (b.year || 0));

  return [
    ...yearOptions,
    {
      key: 'osa',
      label: 'Osa seznam',
      folderId: osaFolderId || PERMANENT_OSA_FOLDER_ID,
      kind: 'osa',
    },
  ];
}

/**
 * Lists exported .mss and .pdf setlists inside structured Google Drive folders (Admin only).
 */
export async function listDriveSetlists(folderKey?: string): Promise<{
  success: boolean;
  configured: boolean;
  folders: DriveSetlistFolderOption[];
  files: DriveSetlistFileEntry[];
  message?: string;
}> {
  const { rootFolderId, osaFolderId } = getActiveFolderIds();
  const auth = getGoogleAuthClient();
  const fallbackFolders = buildFallbackDriveSetlistFolders(osaFolderId);

  if (!auth) {
    return {
      success: true,
      configured: false,
      folders: fallbackFolders,
      files: [],
      message:
        'Google Drive přihlášení není lokálně nakonfigurováno (.env). Živý seznam setlistů na Disku je dostupný v nasazené aplikaci nebo po přidání .env.',
    };
  }

  const token = await getDriveAccessToken();
  const yearFolderMap = new Map<number, DriveSetlistFolderOption>();

  try {
    const subfolders = await listSubfoldersInFolder(rootFolderId, token);
    for (const sub of subfolders) {
      const match = String(sub.name || '')
        .trim()
        .match(/^play\s*list[ys]?\s*[-_]?\s*(\d{4})$/i);
      if (match) {
        const yr = parseInt(match[1], 10);
        yearFolderMap.set(yr, {
          key: `year:${yr}`,
          label: sub.name || `Playlisty ${yr}`,
          folderId: sub.id,
          kind: 'year',
          year: yr,
        });
      }
    }
  } catch (err) {
    console.warn('Could not scan Playlisty subfolders when listing setlists:', err);
  }

  for (const [yrStr, id] of Object.entries(PERMANENT_YEAR_FOLDER_IDS)) {
    const yr = parseInt(yrStr, 10);
    if (!yearFolderMap.has(yr)) {
      yearFolderMap.set(yr, {
        key: `year:${yr}`,
        label: `Playlisty ${yr}`,
        folderId: id,
        kind: 'year',
        year: yr,
      });
    }
  }

  const osaResolved = await resolveOsaFolder(token);
  const folders: DriveSetlistFolderOption[] = [
    ...Array.from(yearFolderMap.values()).sort((a, b) => (a.year || 0) - (b.year || 0)),
    {
      key: 'osa',
      label: osaResolved.folderName || 'Osa seznam',
      folderId: osaResolved.folderId,
      kind: 'osa',
    },
  ];

  const normalizedFilter = (folderKey || 'all').trim();
  const foldersToInspect =
    !normalizedFilter || normalizedFilter === 'all'
      ? folders.filter((f) => f.kind === 'year')
      : folders.filter((f) => f.key === normalizedFilter);

  const fileLists = await Promise.all(
    foldersToInspect.map(async (folder) => {
      try {
        const rawFiles = await listFilesInFolder(folder.folderId, token);
        const directFiles = rawFiles
          .filter((f) => f.mimeType !== 'application/vnd.google-apps.folder')
          .filter((f) => /\.(mss|xml|pdf)$/i.test(String(f.name || '')))
          .map<DriveSetlistFileEntry>((f) => ({
            id: f.id,
            name: f.name,
            mimeType: f.mimeType,
            size: f.size,
            modifiedTime: f.modifiedTime,
            folderKey: folder.key,
            folderName: folder.label,
            folderId: folder.folderId,
            fileType: /\.pdf$/i.test(String(f.name || '')) ? 'pdf' : 'mss',
          }));

        let mssSubFiles: DriveSetlistFileEntry[] = [];
        if (folder.kind === 'year' && folder.year) {
          const mssSub = findYearlyMssSubfolderFromEntries(rawFiles, folder.label, folder.year);
          if (mssSub) {
            try {
              const rawMssFiles = await listFilesInFolder(mssSub.id, token);
              mssSubFiles = rawMssFiles
                .filter((f) => f.mimeType !== 'application/vnd.google-apps.folder')
                .filter((f) => /\.(mss|xml|pdf)$/i.test(String(f.name || '')))
                .map<DriveSetlistFileEntry>((f) => ({
                  id: f.id,
                  name: f.name,
                  mimeType: f.mimeType,
                  size: f.size,
                  modifiedTime: f.modifiedTime,
                  folderKey: folder.key,
                  folderName: `${folder.label} / ${mssSub.name}`,
                  folderId: mssSub.id,
                  fileType: /\.pdf$/i.test(String(f.name || '')) ? 'pdf' : 'mss',
                }));
            } catch (subErr) {
              console.warn(
                `Failed to list files in MSS subfolder ${mssSub.name} (${mssSub.id}):`,
                subErr
              );
            }
          }
        }

        return [...directFiles, ...mssSubFiles];
      } catch (err) {
        console.warn(`Failed to list files in folder ${folder.label} (${folder.folderId}):`, err);
        return [];
      }
    })
  );

  const files = fileLists.flat().sort((a, b) => {
    const timeA = a.modifiedTime ? Date.parse(a.modifiedTime) : 0;
    const timeB = b.modifiedTime ? Date.parse(b.modifiedTime) : 0;
    return (Number.isFinite(timeB) ? timeB : 0) - (Number.isFinite(timeA) ? timeA : 0);
  });

  return {
    success: true,
    configured: true,
    folders,
    files,
  };
}

/**
 * Downloads an existing .mss setlist file from an allowed Playlisty folder for Admin editing/overwrite.
 */
export async function downloadDriveSetlistMss(fileId: string): Promise<{
  success: boolean;
  fileId: string;
  fileName: string;
  mssXml: string;
}> {
  const cleanId = (fileId || '').trim();
  if (!cleanId || !/^[a-zA-Z0-9_-]{10,}$/.test(cleanId)) {
    throw new Error('Neplatné ID souboru na Google Disku.');
  }

  const auth = getGoogleAuthClient();
  if (!auth) {
    throw new Error('Google Drive přihlášení není na serveru nakonfigurováno.');
  }

  const token = await getDriveAccessToken();
  const metaRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cleanId)}?fields=id,name,mimeType,parents,trashed&supportsAllDrives=true`,
    {
      headers: { Authorization: `Bearer ${token}` },
    }
  );

  if (!metaRes.ok) {
    throw await buildDriveApiError(metaRes);
  }

  const meta = await metaRes.json();
  if (meta.trashed) {
    throw new Error('Požadovaný soubor byl na Google Disku smazán.');
  }
  const fileName = String(meta.name || '').trim();
  if (!/\.(mss|xml)$/i.test(fileName)) {
    throw new Error('K úpravám v editoru lze načíst pouze soubor .mss.');
  }

  const { rootFolderId, dataFolderId, osaFolderId } = getActiveFolderIds();
  const allowedParentIds = new Set<string>([
    rootFolderId,
    dataFolderId,
    osaFolderId,
    ...Object.values(PERMANENT_YEAR_FOLDER_IDS),
  ]);
  try {
    const subfolders = await listSubfoldersInFolder(rootFolderId, token);
    for (const sub of subfolders) {
      if (sub?.id) allowedParentIds.add(sub.id);
    }
  } catch {
    // ignore scan errors and validate against permanent IDs
  }

  const parents: string[] = Array.isArray(meta.parents) ? meta.parents : [];
  let isAllowed = parents.some((parentId) => allowedParentIds.has(parentId));

  // Also allow files located inside a direct subfolder (e.g. "Playlisty 2027 / Playlisty 2027_mss")
  if (!isAllowed && parents.length > 0) {
    for (const parentId of parents) {
      try {
        const parentRes = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(parentId)}?fields=id,mimeType,parents,trashed&supportsAllDrives=true`,
          {
            headers: { Authorization: `Bearer ${token}` },
          }
        );
        if (!parentRes.ok) continue;
        const parentMeta = await parentRes.json();
        const grandParents: string[] = Array.isArray(parentMeta?.parents) ? parentMeta.parents : [];
        if (
          !parentMeta?.trashed &&
          parentMeta?.mimeType === 'application/vnd.google-apps.folder' &&
          grandParents.some((gpId) => allowedParentIds.has(gpId))
        ) {
          isAllowed = true;
          break;
        }
      } catch {
        // ignore parent lookup error and continue checking remaining parents
      }
    }
  }

  if (!isAllowed) {
    throw new Error('Soubor se nenachází v povolené složce Playlisty kapely.');
  }

  const buffer = await downloadFileFromDrive(cleanId, token);
  const mssXml = new TextDecoder('utf-8').decode(buffer);
  addLog('info', 'ADMIN_LOAD_SETLIST', `Administrátor načetl setlist "${fileName}" (${cleanId}) z Disku k úpravě.`);

  return {
    success: true,
    fileId: cleanId,
    fileName,
    mssXml,
  };
}

/**
 * Returns current status of server-side Google Drive configuration
 */
export function getServerDriveStatus(): ServerDriveStatus {
  const clientId = (process.env.GOOGLE_CLIENT_ID || PERMANENT_CLIENT_ID).trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || PERMANENT_CLIENT_SECRET).trim();
  const refreshToken = (process.env.GOOGLE_REFRESH_TOKEN || PERMANENT_REFRESH_TOKEN).trim();
  const oauth2Configured = Boolean(clientId && clientSecret && refreshToken);

  const clientEmail = (process.env.GOOGLE_CLIENT_EMAIL || PERMANENT_CLIENT_EMAIL).trim();
  const privateKey = (process.env.GOOGLE_PRIVATE_KEY || '').trim();
  const serviceAccountConfigured = Boolean(clientEmail && privateKey);

  const authMode: 'oauth2' | 'service_account' | 'none' = oauth2Configured
    ? 'oauth2'
    : serviceAccountConfigured
    ? 'service_account'
    : 'none';

  const projectId = (process.env.GOOGLE_PROJECT_ID || 'pepeto-setlists').trim();
  const { rootFolderId, dataFolderId, osaFolderId } = getActiveFolderIds();
  const yearFolderIds: Record<string, string> = {};
  for (const [y, id] of Object.entries(PERMANENT_YEAR_FOLDER_IDS)) {
    yearFolderIds[y] = id;
  }

  const librarySummaries: RepertoireLibrarySummary[] = cachedLibraries.map((lib) => ({
    id: lib.id,
    name: lib.name,
    sourceFileName: lib.sourceFileName,
    songCount: lib.songs.length,
    usesXlsxSync: lib.usesXlsxSync,
    xlsxFileName: lib.xlsxFileName,
    isDefault: lib.isDefault,
  }));

  return {
    serviceAccountConfigured: serviceAccountConfigured || oauth2Configured,
    authMode,
    clientEmail: clientEmail
      ? `${clientEmail.substring(0, 10)}...${clientEmail.slice(-15)}`
      : oauth2Configured
      ? 'OAuth2 (Účet majitele)'
      : undefined,
    projectId: projectId || undefined,
    rootFolderId: rootFolderId || undefined,
    dataFolderId: dataFolderId || undefined,
    osaFolderId: osaFolderId || undefined,
    exportFolderId: rootFolderId || undefined,
    yearFolderIds,
    hasCachedData: cachedSongs.length > 0 || cachedLibraries.length > 0,
    totalCachedSongs: cachedSongs.length,
    totalLibraries: cachedLibraries.length,
    librarySummaries,
    lastSyncedAt,
    lastExportedAt,
  };
}
