export interface PepetoSongMeta {
  singer?: string | null;
  bgColor?: string | null;
  isCommonlyPlayed?: boolean;
  sax?: string | null;
  inRemovalList?: boolean;
  roudniceSet?: string | null;
}

export interface PepetoSongLabelsCs {
  tempo?: string | null;
  danceability?: string | null;
}

export interface PepetoSingerLegendItem {
  bgColor: string;
  singer: string;
  description: string;
}

export interface Song {
  id: number;
  mss_title: string;
  pdf_title: string;
  textColor: string;
  bgColor: string;
  category?: string;
  artist?: string;
  note?: string;
  isUnmatched?: boolean;
  originalImportTitle?: string;
  fileName?: string;
  fileType?: number;

  // Extended metadata from pepeto-songs-app-db.json
  order?: number;
  mss_songId?: number | null;
  catalogNumber?: number | null;
  mss_fileName?: string | null;
  cleanTitle?: string | null;
  xlsx_title?: string | null;
  isPlayableSong?: boolean;
  originalArtist?: string | null;
  year?: number | null;
  language?: string | null;
  songType?: string | null;
  genres?: string[];
  tempoCategory?: string | null;
  bpm?: number | null;
  timeSignature?: string | null;
  energy?: number | null;
  danceability?: string | null;
  danceStyles?: string[];
  mood?: string[];
  vocalType?: string | null;
  setlistRoles?: string[];
  audienceAppeal?: string | null;
  aiDescription?: string | null;
  verifiedSource?: string | null;
  musicAuthor?: string | null;
  lyricsAuthor?: string | null;
  arranger?: string | null;
  libraryId?: string;
  libraryName?: string;
  pepeto?: PepetoSongMeta;
  labelsCs?: PepetoSongLabelsCs;
}

export interface PepetoSongDatabase {
  schemaVersion: string;
  databaseName: string;
  generatedAt: string;
  singerLegend?: PepetoSingerLegendItem[];
  stats?: Record<string, any>;
  songs: Song[];
}

export interface StandaloneLibraryMetadataEntry
  extends Partial<
    Omit<
      Song,
      | 'id'
      | 'catalogNumber'
      | 'mss_songId'
      | 'pdf_title'
      | 'xlsx_title'
      | 'textColor'
      | 'bgColor'
      | 'pepeto'
    >
  > {
  libraryId: string;
  mss_title: string;
  mss_fileName?: string | null;
}

export interface StandaloneLibrariesMetadataDatabase {
  schemaVersion: string;
  databaseName: string;
  generatedAt: string;
  libraries?: Record<
    string,
    {
      name: string;
      sourceFileName: string;
      songCount: number;
    }
  >;
  stats?: Record<string, any>;
  songs: StandaloneLibraryMetadataEntry[];
}

export interface SetlistGroup {
  id: string;
  name: string;
  isFixed?: boolean;
  songIds: number[];
  color?: string; // HEX color from Excel sheet tab or custom
}

export interface EventProject {
  id: string;
  eventName: string;
  eventDate?: string;
  notes?: string;
  sets: SetlistGroup[];
  updatedAt: number;
}

export interface DriveFolderInfo {
  id: string;
  name: string;
  isShared?: boolean;
  ownerEmail?: string;
  ownerName?: string;
}

export interface DriveFileInfo {
  id: string;
  name: string;
  size?: string;
  modifiedTime?: string;
}

export interface PendingUpload {
  id: string;
  eventName: string;
  eventDate?: string;
  targetFolderName?: string;
  fileName: string;
  fileType: 'pdf' | 'mss' | 'bundle' | 'osa-pdf';
  blobData: Blob;
  pdfBlobData?: Blob;
  createdAt: number;
  status: 'pending' | 'uploading' | 'failed' | 'synced';
  error?: string;
}

export type UserRole = 'user' | 'admin';

export interface AdminLogEntry {
  id: string;
  timestamp: number;
  type: 'info' | 'success' | 'warning' | 'error';
  action: string;
  details: string;
}

export const PRIMARY_PEPETO_LIBRARY_ID = 'pepeto-komplet';

/**
 * Returns the authentic catalog / song display number for UI, filters, and PDF sheets.
 * Secondary libraries use a namespaced unique internal `id` to prevent cross-library collisions
 * when multiple libraries are enabled simultaneously, while preserving `catalogNumber` / `mss_songId`.
 */
export function getSongDisplayNumber(
  song: Pick<Song, 'id' | 'catalogNumber' | 'mss_songId'>
): number {
  if (song.id < 0) return song.id;
  if (typeof song.catalogNumber === 'number' && song.catalogNumber >= 0) {
    return song.catalogNumber;
  }
  if (typeof song.mss_songId === 'number' && song.mss_songId >= 0) {
    return song.mss_songId;
  }
  return song.id;
}

export interface RepertoireLibrarySummary {
  id: string;
  name: string;
  sourceFileName: string;
  songCount: number;
  usesXlsxSync: boolean;
  xlsxFileName?: string;
  isDefault?: boolean;
}

export interface RepertoireLibrary {
  id: string;
  name: string;
  sourceFileName: string;
  driveFileId?: string;
  modifiedTime?: string;
  usesXlsxSync: boolean;
  xlsxFileName?: string;
  isDefault?: boolean;
  songs: Song[];
  singerLegend?: PepetoSingerLegendItem[];
}

export interface ServerDriveStatus {
  serviceAccountConfigured: boolean;
  authMode?: 'oauth2' | 'service_account' | 'none';
  clientEmail?: string;
  projectId?: string;
  rootFolderId?: string;
  dataFolderId?: string;
  osaFolderId?: string;
  exportFolderId?: string;
  yearFolderIds?: Record<string, string>;
  hasCachedData: boolean;
  totalCachedSongs: number;
  totalLibraries?: number;
  librarySummaries?: RepertoireLibrarySummary[];
  lastSyncedAt?: number;
  lastExportedAt?: number;
}

export interface DriveSettings {
  rootFolderName?: string;
  rootFolderId?: string;
  dataFolderName: string;
  dataFolderId?: string;
  osaFolderName?: string;
  osaFolderId?: string;
  exportFolderName?: string;
  exportFolderId?: string;
  mssFileName?: string;
  xlsxFileName?: string;
}

