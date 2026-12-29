import { spawn } from 'node:child_process';
import { createSign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  ALLOWED_DRIVE_FOLDERS,
  AccountTypeSchema,
  CurrencySchema,
  getBankForDriveFolder,
  isAllowedDriveFolderId,
  parseDriveFileId,
  type AccountType,
  type AllowedDriveFolderId,
  type Bank,
  type Currency,
  type DriveFileId,
} from '@clairflux/shared';
import { z } from 'zod';

// ============================================================================
// Constants & Domain Errors
// ============================================================================

const GOOGLE_DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DEFAULT_DRIVE_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_PAGES_PER_BATCH = 4;
const DEFAULT_MAX_CHARS_PER_BATCH = 8_000;
const MAX_DRIVE_PAGES = 50;

export const ALLOWED_DRIVE_FOLDER_ENTRIES: ReadonlyArray<{
  readonly bank: Bank;
  readonly folderId: AllowedDriveFolderId;
}> = [
  { bank: 'boursobank', folderId: ALLOWED_DRIVE_FOLDERS.boursobank },
  { bank: 'revolut', folderId: ALLOWED_DRIVE_FOLDERS.revolut },
] as const;

export class InvalidDriveFolderScopeError extends Error {
  public readonly code = 'INVALID_DRIVE_FOLDER_SCOPE' as const;
  public readonly folderId: string;

  public constructor(folderId: string) {
    super(
      `Périmètre Google Drive interdit : le dossier "${folderId}" ne fait pas partie des 2 dossiers exclusifs autorisés.`,
    );
    this.name = 'InvalidDriveFolderScopeError';
    this.folderId = folderId;
  }
}

export class DriveDownloadError extends Error {
  public readonly code = 'DRIVE_DOWNLOAD_ERROR' as const;
  public readonly statusCode: number | undefined;

  public constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'DriveDownloadError';
    this.statusCode = statusCode;
  }
}

export class PdfUnreadableError extends Error {
  public readonly code = 'PDF_UNREADABLE' as const;

  public constructor(message: string) {
    super(message);
    this.name = 'PdfUnreadableError';
  }
}

/**
 * Verifies that `folderId` matches one of the 2 exclusive Google Drive folders
 * (`boursobank` or `revolut`). Rejects any other folder immediately.
 */
export function assertAllowedDriveFolderId(folderId: string): {
  readonly folderId: AllowedDriveFolderId;
  readonly bank: Bank;
} {
  const trimmed = folderId.trim();
  if (!isAllowedDriveFolderId(trimmed)) {
    throw new InvalidDriveFolderScopeError(folderId);
  }
  const bank = getBankForDriveFolder(trimmed);
  if (bank === null) {
    throw new InvalidDriveFolderScopeError(folderId);
  }
  return { folderId: trimmed, bank };
}

// ============================================================================
// Google Drive v3 Zod Schemas & Client
// ============================================================================

const DriveApiFileSchema = z.object({
  id: z.string().trim().min(1).max(128),
  name: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1),
  md5Checksum: z
    .string()
    .trim()
    .regex(/^[a-fA-F0-9]{32,64}$/u, 'Invalid md5Checksum from Google Drive')
    .optional(),
  size: z
    .union([z.string().regex(/^\d+$/u), z.number().int().nonnegative()])
    .optional(),
  modifiedTime: z.string().datetime({ offset: true }),
  parents: z.array(z.string().trim().min(1)).optional(),
});

const DriveApiListResponseSchema = z.object({
  nextPageToken: z.string().min(1).optional(),
  files: z.array(DriveApiFileSchema).default([]),
});

export type StatementFileFormat = 'pdf' | 'csv';

const ALLOWED_CSV_MIME_TYPES: ReadonlySet<string> = new Set([
  '',
  'text/csv',
  'text/comma-separated-values',
  'application/csv',
  'application/vnd.ms-excel',
  'text/plain',
  'application/octet-stream',
]);

/**
 * Classifies a Google Drive file as a supported statement (`'pdf'` or `'csv'`),
 * or returns `null` for unsupported file types.
 */
export function isSupportedStatementFile(file: {
  readonly name: string;
  readonly mimeType?: string | undefined;
}): StatementFileFormat | null {
  const lowerName = file.name.trim().toLowerCase();
  const lowerMime = file.mimeType?.trim().toLowerCase() ?? '';
  if (lowerMime === 'application/pdf' || lowerName.endsWith('.pdf')) {
    return 'pdf';
  }
  if (lowerName.endsWith('.csv') && ALLOWED_CSV_MIME_TYPES.has(lowerMime)) {
    return 'csv';
  }
  return null;
}

export interface DiscoveredDrivePdf {
  readonly driveFileId: DriveFileId;
  readonly driveFolderId: AllowedDriveFolderId;
  readonly bank: Bank;
  readonly fileName: string;
  readonly md5Checksum: string;
  readonly fileSizeBytes: number;
  readonly driveModifiedTime: Date;
  readonly fileFormat?: StatementFileFormat | undefined;
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface GoogleDriveClientOptions {
  readonly getAccessToken: () => Promise<string> | string;
  readonly fetchFn?: FetchLike | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface ArchivePdfFileInput {
  readonly driveFileId: string;
  readonly driveFolderId: string;
  readonly fileName: string;
  readonly md5Checksum: string;
}

export interface ArchivePdfFileResult {
  readonly archivesFolderId: string;
  readonly archivedFileName: string;
}

export interface GoogleDriveClient {
  listFolderPdfFiles(folderId: string): Promise<readonly DiscoveredDrivePdf[]>;
  discoverAllAllowedPdfs(): Promise<readonly DiscoveredDrivePdf[]>;
  downloadPdfFile(file: {
    readonly driveFileId: string;
    readonly driveFolderId: string;
  }): Promise<Uint8Array>;
  archivePdfFile(input: ArchivePdfFileInput): Promise<ArchivePdfFileResult>;
}

const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ALLOWED_GOOGLE_OAUTH_TOKEN_URIS: ReadonlySet<string> = new Set([
  'https://oauth2.googleapis.com/token',
  'https://www.googleapis.com/oauth2/v4/token',
]);
const MAX_PDF_DOWNLOAD_BYTES = 25 * 1024 * 1024;
export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const TOKEN_REFRESH_MARGIN_MS = 60_000;

export function resolveAllowedGoogleTokenUri(rawTokenUri: string | undefined): string {
  if (rawTokenUri === undefined || rawTokenUri.trim().length === 0) {
    return GOOGLE_OAUTH_TOKEN_URL;
  }
  const trimmed = rawTokenUri.trim();
  if (!ALLOWED_GOOGLE_OAUTH_TOKEN_URIS.has(trimmed)) {
    throw new DriveDownloadError(
      `token_uri Google OAuth non autorisé : ${trimmed}`,
      401,
    );
  }
  return trimmed;
}

const ServiceAccountCredentialsSchema = z.object({
  type: z.literal('service_account'),
  client_email: z.string().trim().min(1),
  private_key: z.string().trim().min(1),
  token_uri: z.string().url().optional(),
});

const OAuthRefreshCredentialsSchema = z.object({
  client_id: z.string().trim().min(1),
  client_secret: z.string().trim().min(1),
  refresh_token: z.string().trim().min(1),
  token_uri: z.string().url().optional(),
});

const OAuthTokenResponseSchema = z.object({
  access_token: z.string().trim().min(1),
  expires_in: z.number().int().positive().optional(),
});

export interface DriveAccessTokenProviderOptions {
  readonly credentialsPath?: string | undefined;
  readonly staticAccessToken?: string | undefined;
  readonly fetchFn?: FetchLike | undefined;
  readonly readCredentialsFile?: ((filePath: string) => Promise<string>) | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly timeoutMs?: number | undefined;
}

function encodeBase64UrlJson(payload: Readonly<Record<string, unknown>>): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function signServiceAccountJwt(input: {
  readonly clientEmail: string;
  readonly privateKey: string;
  readonly tokenUri: string;
  readonly issuedAtSec: number;
}): string {
  const headerB64 = encodeBase64UrlJson({ alg: 'RS256', typ: 'JWT' });
  const claimB64 = encodeBase64UrlJson({
    iss: input.clientEmail,
    scope: GOOGLE_DRIVE_SCOPE,
    aud: input.tokenUri,
    iat: input.issuedAtSec,
    exp: input.issuedAtSec + 3600,
  });
  const signingInput = `${headerB64}.${claimB64}`;
  const normalizedKey = input.privateKey.replace(/\\n/g, '\n');
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signatureB64 = signer.sign(normalizedKey, 'base64url');
  return `${signingInput}.${signatureB64}`;
}

function isUsableStaticToken(token: string | undefined): token is string {
  if (token === undefined) {
    return false;
  }
  const trimmed = token.trim();
  return trimmed.length > 0 && !trimmed.startsWith('CHANGE_ME');
}

export function createDriveAccessTokenProvider(
  options: DriveAccessTokenProviderOptions,
): () => Promise<string> {
  const fetchFn: FetchLike = options.fetchFn ?? globalThis.fetch;
  const readCredentials =
    options.readCredentialsFile ?? ((filePath: string) => readFile(filePath, 'utf8'));
  const getNowMs = options.nowMs ?? (() => Date.now());
  const timeoutMs = options.timeoutMs ?? DEFAULT_DRIVE_TIMEOUT_MS;

  let cachedToken: { readonly token: string; readonly expiresAtMs: number } | null = null;

  async function exchangeToken(
    tokenUri: string,
    formParams: Readonly<Record<string, string>>,
  ): Promise<string> {
    const body = new URLSearchParams(formParams);
    let response: Response;
    try {
      response = await fetchFn(tokenUri, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: body.toString(),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new DriveDownloadError(
        `Erreur réseau lors de l'obtention du jeton OAuth Google Drive : ${message}`,
      );
    }

    if (!response.ok) {
      throw new DriveDownloadError(
        `Échec d'authentification Google Drive OAuth (HTTP ${response.status}).`,
        response.status,
      );
    }

    let rawJson: unknown;
    try {
      rawJson = await response.json();
    } catch {
      throw new DriveDownloadError(
        'Réponse JSON OAuth Google Drive invalide.',
        response.status,
      );
    }

    const parsed = OAuthTokenResponseSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new DriveDownloadError(
        'Réponse OAuth Google Drive sans access_token valide.',
        response.status,
      );
    }

    const expiresInSec = parsed.data.expires_in ?? 3600;
    cachedToken = {
      token: parsed.data.access_token,
      expiresAtMs: getNowMs() + expiresInSec * 1000,
    };
    return parsed.data.access_token;
  }

  return async (): Promise<string> => {
    const nowMs = getNowMs();
    if (
      cachedToken !== null &&
      nowMs < cachedToken.expiresAtMs - TOKEN_REFRESH_MARGIN_MS
    ) {
      return cachedToken.token;
    }

    const credentialsPath = options.credentialsPath?.trim();
    if (credentialsPath !== undefined && credentialsPath.length > 0) {
      let rawText: string | null = null;
      try {
        rawText = await readCredentials(credentialsPath);
      } catch (err) {
        const isNotFound =
          typeof err === 'object' &&
          err !== null &&
          'code' in err &&
          err.code === 'ENOENT';
        if (!isNotFound) {
          const message = err instanceof Error ? err.message : String(err);
          throw new DriveDownloadError(
            `Impossible de lire le fichier credentials Google Drive (${credentialsPath}) : ${message}`,
            401,
          );
        }
      }

      if (rawText !== null) {
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(rawText);
        } catch {
          throw new DriveDownloadError(
            `Fichier credentials Google Drive JSON invalide (${credentialsPath}).`,
            401,
          );
        }

        const serviceAccount = ServiceAccountCredentialsSchema.safeParse(parsedJson);
        if (serviceAccount.success) {
          const tokenUri = resolveAllowedGoogleTokenUri(serviceAccount.data.token_uri);
          const assertion = signServiceAccountJwt({
            clientEmail: serviceAccount.data.client_email,
            privateKey: serviceAccount.data.private_key,
            tokenUri,
            issuedAtSec: Math.floor(nowMs / 1000),
          });
          return exchangeToken(tokenUri, {
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion,
          });
        }

        const oauthRefresh = OAuthRefreshCredentialsSchema.safeParse(parsedJson);
        if (oauthRefresh.success) {
          const tokenUri = resolveAllowedGoogleTokenUri(oauthRefresh.data.token_uri);
          return exchangeToken(tokenUri, {
            grant_type: 'refresh_token',
            client_id: oauthRefresh.data.client_id,
            client_secret: oauthRefresh.data.client_secret,
            refresh_token: oauthRefresh.data.refresh_token,
          });
        }

        if (isUsableStaticToken(options.staticAccessToken)) {
          return options.staticAccessToken.trim();
        }

        throw new DriveDownloadError(
          `Le fichier credentials Google Drive (${credentialsPath}) ne contient ni clé privée 'service_account' ni 'refresh_token' OAuth2.`,
          401,
        );
      }
    }

    if (isUsableStaticToken(options.staticAccessToken)) {
      return options.staticAccessToken.trim();
    }

    throw new DriveDownloadError(
      'Aucun jeton Google Drive valide (GOOGLE_DRIVE_CREDENTIALS_PATH ou GOOGLE_DRIVE_ACCESS_TOKEN requis).',
      401,
    );
  };
}

function parseFileSizeBytes(rawSize: string | number | undefined): number {
  if (rawSize === undefined) {
    return 0;
  }
  const parsed = typeof rawSize === 'number' ? rawSize : Number(rawSize);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new DriveDownloadError(`Taille de fichier Drive invalide : ${String(rawSize)}`);
  }
  return parsed;
}

const DriveFolderItemSchema = z.object({
  id: z.string().trim().min(1).max(128),
  name: z.string().trim().min(1).max(255),
});

const DriveFolderLookupResponseSchema = z.object({
  files: z.array(DriveFolderItemSchema).default([]),
});

const DriveFolderCreateResponseSchema = z.object({
  id: z.string().trim().min(1).max(128),
  name: z.string().trim().min(1).max(255).optional(),
});

/**
 * Escapes backslashes and single quotes for Google Drive v3 `q` search expressions.
 */
export function escapeDriveQueryString(value: string): string {
  return value.replace(/\\/gu, '\\\\').replace(/'/gu, "\\'");
}

/**
 * Generates an unambiguous archive file name (`<basename>_copie_<md5.slice(0,8)>.pdf` or `.csv`)
 * when a homonym already exists in the `Archives` folder.
 */
export function buildDuplicateArchiveFileName(fileName: string, md5Checksum: string): string {
  const shortMd5 = md5Checksum.trim().toLowerCase().slice(0, 8);
  const suffix = `_copie_${shortMd5}`;
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.pdf') || lower.endsWith('.csv')) {
    const ext = fileName.slice(-4);
    const base = fileName.slice(0, -4);
    const maxBaseLength = Math.max(1, 255 - suffix.length - ext.length);
    return `${base.slice(0, maxBaseLength)}${suffix}${ext}`;
  }
  const maxBaseLength = Math.max(1, 255 - suffix.length);
  return `${fileName.slice(0, maxBaseLength)}${suffix}`;
}

function createArchiveHttpError(status: number, context: string): DriveDownloadError {
  if (status === 401 || status === 403) {
    return new DriveDownloadError(
      `Archivage Google Drive refusé (HTTP ${status}) lors de ${context} : vérifiez que le compte de service dispose du rôle Éditeur sur le dossier Google Drive.`,
      status,
    );
  }
  return new DriveDownloadError(
    `Échec Google Drive (HTTP ${status}) lors de ${context}.`,
    status,
  );
}

export function createGoogleDriveClient(
  options: GoogleDriveClientOptions,
): GoogleDriveClient {
  const fetchFn: FetchLike = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_DRIVE_TIMEOUT_MS;
  const archivesFolderIdCache = new Map<AllowedDriveFolderId, string>();

  async function resolveToken(): Promise<string> {
    const token = (await options.getAccessToken()).trim();
    if (token.length === 0) {
      throw new DriveDownloadError('Jeton Google Drive vide ou manquant.', 401);
    }
    return token;
  }

  async function listFolderPdfFiles(
    folderId: string,
  ): Promise<readonly DiscoveredDrivePdf[]> {
    const scope = assertAllowedDriveFolderId(folderId);
    const token = await resolveToken();
    const collected: DiscoveredDrivePdf[] = [];
    let pageToken: string | undefined;

    for (let pageCount = 0; pageCount < MAX_DRIVE_PAGES; pageCount += 1) {
      const url = new URL(`${GOOGLE_DRIVE_API_BASE}/files`);
      url.searchParams.set(
        'q',
        `'${scope.folderId}' in parents and (mimeType = 'application/pdf' or mimeType = 'text/csv' or mimeType = 'text/comma-separated-values' or mimeType = 'application/csv' or mimeType = 'application/vnd.ms-excel' or mimeType = 'text/plain' or mimeType = 'application/octet-stream') and trashed = false`,
      );
      url.searchParams.set(
        'fields',
        'nextPageToken, files(id, name, mimeType, md5Checksum, size, modifiedTime, parents)',
      );
      url.searchParams.set('pageSize', '100');
      url.searchParams.set('orderBy', 'modifiedTime desc');
      url.searchParams.set('supportsAllDrives', 'true');
      url.searchParams.set('includeItemsFromAllDrives', 'true');
      if (pageToken !== undefined) {
        url.searchParams.set('pageToken', pageToken);
      }

      let response: Response;
      try {
        response = await fetchFn(url.toString(), {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new DriveDownloadError(
          `Erreur réseau Google Drive lors du scan du dossier ${scope.folderId} : ${message}`,
        );
      }

      if (!response.ok) {
        throw new DriveDownloadError(
          `Google Drive API a répondu HTTP ${response.status} lors du scan du dossier ${scope.folderId}.`,
          response.status,
        );
      }

      let rawJson: unknown;
      try {
        rawJson = await response.json();
      } catch {
        throw new DriveDownloadError(
          `Réponse JSON invalide reçue de Google Drive pour le dossier ${scope.folderId}.`,
          response.status,
        );
      }

      const parsed = DriveApiListResponseSchema.safeParse(rawJson);
      if (!parsed.success) {
        throw new DriveDownloadError(
          `Schéma Google Drive invalide pour le dossier ${scope.folderId} : ${parsed.error.issues[0]?.message ?? 'unknown'}`,
          response.status,
        );
      }

      for (const file of parsed.data.files) {
        const fileFormat = isSupportedStatementFile({
          name: file.name,
          mimeType: file.mimeType,
        });
        if (fileFormat === null) {
          continue;
        }
        if (file.parents !== undefined && !file.parents.includes(scope.folderId)) {
          throw new InvalidDriveFolderScopeError(file.parents[0] ?? 'unknown');
        }
        if (file.md5Checksum === undefined) {
          throw new DriveDownloadError(
            `Empreinte md5Checksum absente pour le fichier Drive "${file.name}" (${file.id}).`,
          );
        }

        collected.push({
          driveFileId: parseDriveFileId(file.id),
          driveFolderId: scope.folderId,
          bank: scope.bank,
          fileName: file.name,
          md5Checksum: file.md5Checksum.toLowerCase(),
          fileSizeBytes: parseFileSizeBytes(file.size),
          driveModifiedTime: new Date(file.modifiedTime),
          fileFormat,
        });
      }

      if (parsed.data.nextPageToken === undefined) {
        break;
      }
      if (pageCount + 1 >= MAX_DRIVE_PAGES) {
        console.warn(
          `[sync-worker] Plafond de pagination Drive atteint (${MAX_DRIVE_PAGES} pages) pour le dossier ${scope.folderId} : certains fichiers plus anciens peuvent être ignorés.`,
        );
        break;
      }
      pageToken = parsed.data.nextPageToken;
    }

    return collected;
  }

  async function discoverAllAllowedPdfs(): Promise<readonly DiscoveredDrivePdf[]> {
    const allFiles: DiscoveredDrivePdf[] = [];
    for (const entry of ALLOWED_DRIVE_FOLDER_ENTRIES) {
      const folderFiles = await listFolderPdfFiles(entry.folderId);
      allFiles.push(...folderFiles);
    }
    return allFiles;
  }

  async function downloadPdfFile(file: {
    readonly driveFileId: string;
    readonly driveFolderId: string;
  }): Promise<Uint8Array> {
    assertAllowedDriveFolderId(file.driveFolderId);
    const driveFileId = parseDriveFileId(file.driveFileId);
    const token = await resolveToken();

    const url = new URL(`${GOOGLE_DRIVE_API_BASE}/files/${encodeURIComponent(driveFileId)}`);
    url.searchParams.set('alt', 'media');
    url.searchParams.set('supportsAllDrives', 'true');

    let response: Response;
    try {
      response = await fetchFn(url.toString(), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new DriveDownloadError(
        `Erreur réseau lors du téléchargement du PDF Drive ${driveFileId} : ${message}`,
      );
    }

    if (!response.ok) {
      throw new DriveDownloadError(
        `Échec téléchargement PDF Drive ${driveFileId} (HTTP ${response.status}).`,
        response.status,
      );
    }

    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader !== null) {
      const declaredBytes = Number(contentLengthHeader);
      if (Number.isFinite(declaredBytes) && declaredBytes > MAX_PDF_DOWNLOAD_BYTES) {
        throw new DriveDownloadError(
          `Le fichier PDF Drive ${driveFileId} dépasse le plafond autorisé de 25 Mo (${declaredBytes} o).`,
        );
      }
    }

    let bytes: Uint8Array;
    if (response.body !== null) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          if (value !== undefined) {
            totalBytes += value.byteLength;
            if (totalBytes > MAX_PDF_DOWNLOAD_BYTES) {
              await reader.cancel().catch(() => undefined);
              throw new DriveDownloadError(
                `Le fichier PDF Drive ${driveFileId} dépasse le plafond autorisé de 25 Mo.`,
              );
            }
            chunks.push(value);
          }
        }
      } finally {
        reader.releaseLock();
      }
      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      bytes = combined;
    } else {
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > MAX_PDF_DOWNLOAD_BYTES) {
        throw new DriveDownloadError(
          `Le fichier PDF Drive ${driveFileId} dépasse le plafond autorisé de 25 Mo (${buffer.byteLength} o).`,
        );
      }
      bytes = new Uint8Array(buffer);
    }

    if (bytes.byteLength === 0) {
      throw new DriveDownloadError(`Le fichier PDF Drive ${driveFileId} est vide.`);
    }
    return bytes;
  }

  async function ensureArchivesFolderId(
    folderId: AllowedDriveFolderId,
    token: string,
  ): Promise<string> {
    const cached = archivesFolderIdCache.get(folderId);
    if (cached !== undefined) {
      return cached;
    }

    const searchUrl = new URL(`${GOOGLE_DRIVE_API_BASE}/files`);
    searchUrl.searchParams.set(
      'q',
      `'${folderId}' in parents and name = 'Archives' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    );
    searchUrl.searchParams.set('fields', 'files(id, name)');
    searchUrl.searchParams.set('pageSize', '10');
    searchUrl.searchParams.set('supportsAllDrives', 'true');
    searchUrl.searchParams.set('includeItemsFromAllDrives', 'true');

    let searchResponse: Response;
    try {
      searchResponse = await fetchFn(searchUrl.toString(), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new DriveDownloadError(
        `Erreur réseau Google Drive lors de la recherche du dossier Archives (${folderId}) : ${message}`,
      );
    }

    if (!searchResponse.ok) {
      throw createArchiveHttpError(searchResponse.status, 'la recherche du dossier Archives');
    }

    let searchJson: unknown;
    try {
      searchJson = await searchResponse.json();
    } catch {
      throw new DriveDownloadError(
        `Réponse JSON invalide reçue de Google Drive lors de la recherche du dossier Archives (${folderId}).`,
        searchResponse.status,
      );
    }

    const parsedSearch = DriveFolderLookupResponseSchema.safeParse(searchJson);
    if (!parsedSearch.success) {
      throw new DriveDownloadError(
        `Schéma Google Drive invalide lors de la recherche du dossier Archives (${folderId}).`,
        searchResponse.status,
      );
    }

    const existing = parsedSearch.data.files[0];
    if (existing !== undefined) {
      archivesFolderIdCache.set(folderId, existing.id);
      return existing.id;
    }

    const createUrl = new URL(`${GOOGLE_DRIVE_API_BASE}/files`);
    createUrl.searchParams.set('supportsAllDrives', 'true');
    createUrl.searchParams.set('fields', 'id, name');

    let createResponse: Response;
    try {
      createResponse = await fetchFn(createUrl.toString(), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          name: 'Archives',
          mimeType: 'application/vnd.google-apps.folder',
          parents: [folderId],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new DriveDownloadError(
        `Erreur réseau Google Drive lors de la création du dossier Archives (${folderId}) : ${message}`,
      );
    }

    if (!createResponse.ok) {
      throw createArchiveHttpError(createResponse.status, 'la création du dossier Archives');
    }

    let createJson: unknown;
    try {
      createJson = await createResponse.json();
    } catch {
      throw new DriveDownloadError(
        `Réponse JSON invalide reçue de Google Drive lors de la création du dossier Archives (${folderId}).`,
        createResponse.status,
      );
    }

    const parsedCreate = DriveFolderCreateResponseSchema.safeParse(createJson);
    if (!parsedCreate.success) {
      throw new DriveDownloadError(
        `Schéma Google Drive invalide lors de la création du dossier Archives (${folderId}).`,
        createResponse.status,
      );
    }

    archivesFolderIdCache.set(folderId, parsedCreate.data.id);
    return parsedCreate.data.id;
  }

  async function archivePdfFile(
    input: ArchivePdfFileInput,
    allowCacheRetry = true,
  ): Promise<ArchivePdfFileResult> {
    const scope = assertAllowedDriveFolderId(input.driveFolderId);
    const driveFileId = parseDriveFileId(input.driveFileId);
    const token = await resolveToken();
    const archivesFolderId = await ensureArchivesFolderId(scope.folderId, token);

    const escapedName = escapeDriveQueryString(input.fileName);
    const homonymUrl = new URL(`${GOOGLE_DRIVE_API_BASE}/files`);
    homonymUrl.searchParams.set(
      'q',
      `'${archivesFolderId}' in parents and name = '${escapedName}' and trashed = false`,
    );
    homonymUrl.searchParams.set('fields', 'files(id, name)');
    homonymUrl.searchParams.set('pageSize', '10');
    homonymUrl.searchParams.set('supportsAllDrives', 'true');
    homonymUrl.searchParams.set('includeItemsFromAllDrives', 'true');

    let homonymResponse: Response;
    try {
      homonymResponse = await fetchFn(homonymUrl.toString(), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new DriveDownloadError(
        `Erreur réseau Google Drive lors du contrôle d'homonyme dans Archives : ${message}`,
      );
    }

    if (homonymResponse.status === 404 && allowCacheRetry) {
      archivesFolderIdCache.delete(scope.folderId);
      return archivePdfFile(input, false);
    }

    if (!homonymResponse.ok) {
      throw createArchiveHttpError(
        homonymResponse.status,
        'la vérification des homonymes dans Archives',
      );
    }

    let homonymJson: unknown;
    try {
      homonymJson = await homonymResponse.json();
    } catch {
      throw new DriveDownloadError(
        'Réponse JSON invalide reçue de Google Drive lors du contrôle d’homonyme dans Archives.',
        homonymResponse.status,
      );
    }

    const parsedHomonyms = DriveFolderLookupResponseSchema.safeParse(homonymJson);
    if (!parsedHomonyms.success) {
      throw new DriveDownloadError(
        'Schéma Google Drive invalide lors du contrôle d’homonyme dans Archives.',
        homonymResponse.status,
      );
    }

    const hasThirdPartyHomonym = parsedHomonyms.data.files.some(
      (item) => item.id !== driveFileId,
    );
    const archivedFileName = hasThirdPartyHomonym
      ? buildDuplicateArchiveFileName(input.fileName, input.md5Checksum)
      : input.fileName;
    const needsRename = archivedFileName !== input.fileName;

    const patchUrl = new URL(
      `${GOOGLE_DRIVE_API_BASE}/files/${encodeURIComponent(driveFileId)}`,
    );
    patchUrl.searchParams.set('addParents', archivesFolderId);
    patchUrl.searchParams.set('removeParents', scope.folderId);
    patchUrl.searchParams.set('supportsAllDrives', 'true');
    patchUrl.searchParams.set('fields', 'id, name');

    let patchResponse: Response;
    try {
      patchResponse = await fetchFn(patchUrl.toString(), {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          ...(needsRename ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(needsRename ? { body: JSON.stringify({ name: archivedFileName }) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new DriveDownloadError(
        `Erreur réseau Google Drive lors du déplacement de ${input.fileName} vers Archives : ${message}`,
      );
    }

    if (patchResponse.status === 404 && allowCacheRetry) {
      archivesFolderIdCache.delete(scope.folderId);
      return archivePdfFile(input, false);
    }

    if (!patchResponse.ok) {
      throw createArchiveHttpError(
        patchResponse.status,
        `le déplacement de ${input.fileName} vers Archives`,
      );
    }

    return {
      archivesFolderId,
      archivedFileName,
    };
  }

  return {
    listFolderPdfFiles,
    discoverAllAllowedPdfs,
    downloadPdfFile,
    archivePdfFile,
  };
}

// ============================================================================
// Automatic Bank / Account Type / Currency Identification
// ============================================================================

export const AccountMetadataInferenceSchema = z.object({
  bank: z.enum(['boursobank', 'revolut']),
  accountType: AccountTypeSchema,
  currency: CurrencySchema,
  confidence: z.enum(['high', 'medium']),
});

export type AccountMetadataInference = z.infer<typeof AccountMetadataInferenceSchema>;

function normalizeForClassification(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .replace(/[_-]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

const BOURSOBANK_DEFERRED_CARD_PATTERN =
  /\b(?:carte\s*a?\s*debit\s*differe|debit\s*differe|carte\s*differee|cb\s*differe|releve\s*carte)\b/u;
const BOURSOBANK_SAVINGS_PATTERN =
  /\b(?:livret\s*a|livret\s*developpement|ldds|lep|cel|pel|epargne|bourso\s*\+|compte\s*sur\s*livret|csl)\b/u;
const BOURSOBANK_CHECKING_PATTERN =
  /\b(?:compte\s*courant|compte\s*de\s*cheques|compte\s*bancaire|releve\s*de\s*compte)\b/u;

const REVOLUT_VAULT_PATTERN = /\b(?:coffre|vault|pockets?)\b/u;
const REVOLUT_SAVINGS_PATTERN = /\b(?:epargne|savings|flexible\s*cash\s*funds?|interest)\b/u;
const REVOLUT_MULTI_CURRENCY_PATTERN =
  /\b(?:multi\s*devises?|multi\s*currency|currency\s*account)\b/u;

const EXPLICIT_USD_FILENAME_PATTERN = /\b(?:usd|dollar)\b/u;
const EXPLICIT_EUR_FILENAME_PATTERN = /\b(?:eur|euro)\b/u;
const EXPLICIT_USD_HEADER_PATTERN =
  /\b(?:currency\s*:\s*usd|devise\s*:\s*usd|account\s*statement\s*(?:in\s*)?usd|releve\s*(?:de\s*compte\s*)?usd|opening\s*balance\s*\$|closing\s*balance\s*\$|balance\s*summary\s*\(?\s*usd\s*\)?|solde\s*en\s*usd)\b/u;
const EXPLICIT_EUR_HEADER_PATTERN =
  /\b(?:currency\s*:\s*eur|devise\s*:\s*eur|account\s*statement\s*(?:in\s*)?eur|releve\s*(?:de\s*compte\s*)?eur|balance\s*summary\s*\(?\s*eur\s*\)?|solde\s*en\s*eur)\b/u;

/**
 * Infers `accountType` (`courant`, `epargne`, `carte_differee`, `multi_devises`, `coffre`)
 * and `currency` (`EUR` | `USD`) from the bank folder scope, PDF filename, and statement header text.
 */
export function inferAccountMetadata(input: {
  readonly bank: Bank;
  readonly fileName: string;
  readonly textSample?: string | undefined;
}): AccountMetadataInference {
  const normalizedFileName = normalizeForClassification(input.fileName);
  const normalizedHeader = normalizeForClassification(
    (input.textSample ?? '').slice(0, 2500),
  );
  const combined = `${normalizedFileName} ${normalizedHeader}`.trim();

  if (input.bank === 'boursobank') {
    let accountType: AccountType = 'courant';
    let confidence: 'high' | 'medium' = 'medium';

    if (BOURSOBANK_DEFERRED_CARD_PATTERN.test(combined)) {
      accountType = 'carte_differee';
      confidence = 'high';
    } else if (BOURSOBANK_SAVINGS_PATTERN.test(combined)) {
      accountType = 'epargne';
      confidence = 'high';
    } else if (BOURSOBANK_CHECKING_PATTERN.test(combined)) {
      accountType = 'courant';
      confidence = 'high';
    }

    const currency: Currency =
      EXPLICIT_USD_HEADER_PATTERN.test(normalizedHeader) &&
      !EXPLICIT_EUR_HEADER_PATTERN.test(normalizedHeader)
        ? 'USD'
        : 'EUR';

    return AccountMetadataInferenceSchema.parse({
      bank: input.bank,
      accountType,
      currency,
      confidence,
    });
  }

  // Revolut branch
  let currency: Currency = 'EUR';
  const hasUsdFilename = EXPLICIT_USD_FILENAME_PATTERN.test(normalizedFileName);
  const hasEurFilename = EXPLICIT_EUR_FILENAME_PATTERN.test(normalizedFileName);
  const hasUsdHeader = EXPLICIT_USD_HEADER_PATTERN.test(normalizedHeader);
  const hasEurHeader = EXPLICIT_EUR_HEADER_PATTERN.test(normalizedHeader);

  if (hasUsdHeader && !hasEurHeader) {
    currency = 'USD';
  } else if (hasEurHeader && !hasUsdHeader) {
    currency = 'EUR';
  } else if (hasUsdFilename && !hasEurFilename) {
    currency = 'USD';
  }

  let accountType: AccountType = currency === 'USD' ? 'multi_devises' : 'courant';
  let confidence: 'high' | 'medium' = currency === 'USD' ? 'high' : 'medium';

  if (REVOLUT_VAULT_PATTERN.test(combined)) {
    accountType = 'coffre';
    confidence = 'high';
  } else if (REVOLUT_SAVINGS_PATTERN.test(combined)) {
    accountType = 'epargne';
    confidence = 'high';
  } else if (REVOLUT_MULTI_CURRENCY_PATTERN.test(combined) || currency === 'USD') {
    accountType = 'multi_devises';
    confidence = 'high';
  } else if (/\b(?:courant|main\s*account|eur\s*statement|compte\s*eur)\b/u.test(combined)) {
    accountType = 'courant';
    confidence = 'high';
  }

  return AccountMetadataInferenceSchema.parse({
    bank: input.bank,
    accountType,
    currency,
    confidence,
  });
}

// ============================================================================
// PDF Text Extraction via pdfjs-dist (with optional test injection)
// ============================================================================

export interface PdfPageText {
  readonly pageNumber: number;
  readonly rawText: string;
}

export type PdfTextExtractor = (
  pdfBytes: Uint8Array,
) => Promise<readonly PdfPageText[]>;

function isTextItemWithStr(
  item: unknown,
): item is { readonly str: string; readonly hasEOL?: boolean } {
  return (
    typeof item === 'object' &&
    item !== null &&
    'str' in item &&
    typeof item.str === 'string'
  );
}

const DEFAULT_PDF_PARSE_TIMEOUT_MS = 30_000;

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new PdfUnreadableError(`${label} (${timeoutMs} ms dépassés).`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Extracts per-page text from raw PDF bytes using `pdfjs-dist` (legacy Node build).
 */
export async function extractPdfPagesWithPdfjs(
  pdfBytes: Uint8Array,
): Promise<readonly PdfPageText[]> {
  if (pdfBytes.byteLength === 0) {
    throw new PdfUnreadableError('Le contenu binaire du PDF est vide.');
  }

  let docToDestroy: { destroy(): Promise<void> } | null = null;

  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loadingTask = pdfjs.getDocument({
      data: pdfBytes,
      useSystemFonts: false,
      disableFontFace: true,
      isEvalSupported: false,
      verbosity: 0,
    });
    const doc = await withTimeout(
      loadingTask.promise,
      DEFAULT_PDF_PARSE_TIMEOUT_MS,
      'Délai dépassé lors de l’ouverture du PDF via pdfjs-dist',
    );
    docToDestroy = doc;

    if (doc.numPages <= 0) {
      throw new PdfUnreadableError('Le document PDF ne contient aucune page.');
    }

    const pages: PdfPageText[] = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await withTimeout(
        doc.getPage(pageNumber),
        DEFAULT_PDF_PARSE_TIMEOUT_MS,
        `Délai dépassé sur la page ${pageNumber} du PDF`,
      );
      try {
        const content = await withTimeout(
          page.getTextContent(),
          DEFAULT_PDF_PARSE_TIMEOUT_MS,
          `Délai dépassé lors de l’extraction texte page ${pageNumber}`,
        );
        const parts: string[] = [];

        for (const item of content.items) {
          if (!isTextItemWithStr(item)) {
            continue;
          }
          parts.push(item.str);
          if (item.hasEOL === true) {
            parts.push('\n');
          } else if (item.str.length > 0 && !item.str.endsWith(' ')) {
            parts.push(' ');
          }
        }

        const rawText = parts
          .join('')
          .replace(/[ \t]+\n/gu, '\n')
          .replace(/\n{3,}/gu, '\n\n')
          .trim();

        pages.push({ pageNumber, rawText });
      } finally {
        const cleanupFn = (page as { cleanup?: () => void }).cleanup;
        if (typeof cleanupFn === 'function') {
          cleanupFn.call(page);
        }
      }
    }

    return pages;
  } catch (err) {
    if (err instanceof PdfUnreadableError) {
      throw err;
    }
    const message = err instanceof Error ? err.message : String(err);
    throw new PdfUnreadableError(`Impossible de lire le PDF via pdfjs-dist : ${message}`);
  } finally {
    if (docToDestroy !== null) {
      await docToDestroy.destroy().catch(() => undefined);
    }
  }
}

const SubprocessPdfPagesSchema = z.array(
  z.object({
    pageNumber: z.number().int().positive(),
    rawText: z.string(),
  }),
);

const PDFJS_JSON_START_MARKER = '__CLAIRFLUX_PDFJS_JSON_START__';
const PDFJS_JSON_END_MARKER = '__CLAIRFLUX_PDFJS_JSON_END__';

const PDFJS_SUBPROCESS_SCRIPT = `
const forwardToStderr = (...args) => console.error(...args);
console.log = forwardToStderr;
console.info = forwardToStderr;
console.warn = forwardToStderr;
const chunks = [];
for await (const chunk of process.stdin) {
  chunks.push(chunk);
}
const pdfBytes = new Uint8Array(Buffer.concat(chunks));
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
const loadingTask = pdfjs.getDocument({
  data: pdfBytes,
  useSystemFonts: false,
  disableFontFace: true,
  isEvalSupported: false,
  verbosity: 0,
});
const doc = await loadingTask.promise;
try {
  if (doc.numPages <= 0) {
    throw new Error('Le document PDF ne contient aucune page.');
  }
  const pages = [];
  for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
    const page = await doc.getPage(pageNumber);
    try {
      const content = await page.getTextContent();
      const parts = [];
      for (const item of content.items) {
        if (typeof item === 'object' && item !== null && 'str' in item && typeof item.str === 'string') {
          parts.push(item.str);
          if (item.hasEOL === true) {
            parts.push('\\n');
          } else if (item.str.length > 0 && !item.str.endsWith(' ')) {
            parts.push(' ');
          }
        }
      }
      const rawText = parts.join('').replace(/[ \\t]+\\n/gu, '\\n').replace(/\\n{3,}/gu, '\\n\\n').trim();
      pages.push({ pageNumber, rawText });
    } finally {
      if (typeof page.cleanup === 'function') {
        page.cleanup();
      }
    }
  }
  process.stdout.write('${PDFJS_JSON_START_MARKER}\\n' + JSON.stringify(pages) + '\\n${PDFJS_JSON_END_MARKER}');
} finally {
  await doc.destroy().catch(() => undefined);
}
`;

const DEFAULT_SUBPROCESS_PDF_TIMEOUT_MS = 45_000;

export function parseSubprocessPdfStdout(rawStdout: string): readonly PdfPageText[] {
  const startIdx = rawStdout.indexOf(PDFJS_JSON_START_MARKER);
  const endIdx = rawStdout.lastIndexOf(PDFJS_JSON_END_MARKER);
  const jsonPayload =
    startIdx !== -1 && endIdx > startIdx
      ? rawStdout.slice(startIdx + PDFJS_JSON_START_MARKER.length, endIdx).trim()
      : rawStdout.trim();

  const rawJson: unknown = JSON.parse(jsonPayload);
  const parsed = SubprocessPdfPagesSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new PdfUnreadableError('Sortie JSON pdfjs invalide.');
  }
  return parsed.data;
}

/**
 * Runs `pdfjs-dist` in an isolated Node subprocess with bounded heap (`256 MB`)
 * so a native crash, OOM, or malformed PDF stream never terminates the worker process.
 */
export async function extractPdfPagesInSubprocess(
  pdfBytes: Uint8Array,
  timeoutMs: number = DEFAULT_SUBPROCESS_PDF_TIMEOUT_MS,
): Promise<readonly PdfPageText[]> {
  if (pdfBytes.byteLength === 0) {
    throw new PdfUnreadableError('Le contenu binaire du PDF est vide.');
  }

  return new Promise<readonly PdfPageText[]>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--max-old-space-size=256', '--input-type=module', '-e', PDFJS_SUBPROCESS_SCRIPT],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const finishReject = (message: string): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      reject(new PdfUnreadableError(message));
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finishReject(`Délai dépassé (${timeoutMs} ms) dans le sous-processus pdfjs.`);
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });
    child.on('error', (err: Error) => {
      finishReject(`Impossible de lancer le sous-processus pdfjs : ${err.message}`);
    });
    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);

      if (code !== 0) {
        const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim().slice(0, 240);
        const detail = stderrText.length > 0 ? ` — ${stderrText}` : '';
        reject(
          new PdfUnreadableError(
            `Sous-processus pdfjs interrompu (code=${String(code)}, signal=${String(signal)})${detail}`,
          ),
        );
        return;
      }

      try {
        resolve(parseSubprocessPdfStdout(Buffer.concat(stdoutChunks).toString('utf8')));
      } catch (err) {
        if (err instanceof PdfUnreadableError) {
          reject(err);
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        reject(new PdfUnreadableError(`Erreur de parsing sortie pdfjs : ${msg}`));
      }
    });

    child.stdin.on('error', () => undefined);
    child.stdin.end(Buffer.from(pdfBytes));
  });
}

// ============================================================================
// Banking Boilerplate Removal & Bounded Batch Splitting
// ============================================================================

const TRANSACTION_OR_BALANCE_GUARD_PATTERN =
  /(?:\b\d{2}[/.]\d{2}(?:[/.]\d{2,4})?\b|\b\d{4}-\d{2}-\d{2}\b)[^\r\n]{0,180}(?:[+-]?\d[\d\s.,]{0,24}\d\s*(?:€|\$|EUR|USD)|solde|balance)/iu;

const BOILERPLATE_LINE_PATTERNS: readonly RegExp[] = [
  /^page\s+\d+(?:\s*(?:\/|sur|of)\s*\d+)?$/iu,
  /^\d+\s*\/\s*\d+$/u,
  /\bsa\s+au\s+capital\s+de\b/iu,
  /\brcs\s+nanterre\b/iu,
  /\borias\s+n[°o]?\s*\d+/iu,
  /\bfonds\s+de\s+garantie\s+des\s+depots\b/iu,
  /\bmediateur\s+(?:de\s+la\s+consommation|bancaire|fne|boursobank)\b/iu,
  /\bsiege\s+social\s*:/iu,
  /\brevolut\s+bank\s+uab\b/iu,
  /\bkonstitucijos\s+ave\b/iu,
  /\bbank\s+of\s+lithuania\b/iu,
  /\bdeposit\s+guarantee\s+scheme\b/iu,
  /\breport\s+lost\s+or\s+stolen\s+card\b/iu,
  /\bget\s+help\s+directly\s+in\s+the\s+app\b/iu,
  /^(?:©|\(c\))\s*\d{4}\s+revolut\b/iu,
  /^generated\s+on\s+\d{1,2}\s+\w+\s+\d{4}\b/iu,
  /\breglement\s+(?:ue|general)\s+sur\s+la\s+protection\s+des\s+donnees\b/iu,
  /\brgpd\b.*\bdonnees\s+personnelles\b/iu,
  /\bdocument\s+a\s+conserver\s+(?:sans\s+limitation|pendant)\b/iu,
  /^(?:iban|bic)\s*:\s*[A-Z0-9\s]{8,}$/iu,
  /^sous\s+reserve\s+d['’]operations\s+en\s+cours\b/iu,
  /^les\s+ecritures\s+ci-dessus\s+sauf\s+erreur\b/iu,
] as const;

function normalizeLineForBoilerplateMatch(line: string): string {
  return line
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .replace(/\s+/gu, ' ');
}

function isExplicitBoilerplateLine(rawLine: string): boolean {
  const trimmed = rawLine.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (TRANSACTION_OR_BALANCE_GUARD_PATTERN.test(trimmed)) {
    return false;
  }
  const normalized = normalizeLineForBoilerplateMatch(trimmed);
  return BOILERPLATE_LINE_PATTERNS.some((pattern) => pattern.test(normalized));
}

export interface CleanedPdfPages {
  readonly pages: readonly PdfPageText[];
  readonly totalPages: number;
  readonly removedLineCount: number;
}

const INLINE_IBAN_REDACT_PATTERN = /\b[A-Z]{2}\d{2}(?:[\s-]?[A-Z0-9]{2,4}){3,7}\b/giu;
const INLINE_BIC_REDACT_PATTERN = /\b(?:BIC|SWIFT)\s*[:#-]?\s*[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?\b/giu;
const INLINE_CARD_PAN_REDACT_PATTERN = /\b\d(?:[ -]?\d){12,18}\b/gu;
const INLINE_LONG_DIGITS_REDACT_PATTERN = /\b\d{8,}\b/gu;

export function redactBankingPiiLine(line: string): string {
  return line
    .replace(INLINE_BIC_REDACT_PATTERN, '[BIC]')
    .replace(INLINE_IBAN_REDACT_PATTERN, '[IBAN]')
    .replace(INLINE_CARD_PAN_REDACT_PATTERN, '[CARTE]')
    .replace(INLINE_LONG_DIGITS_REDACT_PATTERN, '[REF]');
}

/**
 * Strips repetitive legal headers/footers, GDPR/RGPD notices, repeated IBAN/RIB footers,
 * and pagination lines from extracted PDF pages while keeping operations and balances intact.
 */
export function stripBankingBoilerplate(
  pages: readonly PdfPageText[],
): CleanedPdfPages {
  const pageLinesList = pages.map((page) =>
    page.rawText
      .replace(/\r\n/gu, '\n')
      .split('\n')
      .map((line) => line.trim()),
  );

  // Count how many distinct pages each non-transaction line appears on (top/bottom repeats)
  const linePageFrequency = new Map<string, number>();
  if (pages.length >= 2) {
    for (const lines of pageLinesList) {
      const seenOnThisPage = new Set<string>();
      for (const line of lines) {
        if (line.length < 12) {
          continue;
        }
        if (TRANSACTION_OR_BALANCE_GUARD_PATTERN.test(line)) {
          continue;
        }
        const normalized = normalizeLineForBoilerplateMatch(line);
        if (!seenOnThisPage.has(normalized)) {
          seenOnThisPage.add(normalized);
          linePageFrequency.set(normalized, (linePageFrequency.get(normalized) ?? 0) + 1);
        }
      }
    }
  }

  let removedLineCount = 0;
  const cleanedPages: PdfPageText[] = [];

  for (let idx = 0; idx < pages.length; idx += 1) {
    const originalPage = pages[idx];
    const lines = pageLinesList[idx];
    if (originalPage === undefined || lines === undefined) {
      continue;
    }

    const keptLines: string[] = [];
    for (const line of lines) {
      if (line.length === 0) {
        continue;
      }
      const normalized = normalizeLineForBoilerplateMatch(line);
      const repeatedAcrossPages =
        pages.length >= 2 &&
        (linePageFrequency.get(normalized) ?? 0) >= 2 &&
        !/\b(?:ouverture|cloture|opening|closing|solde|balance|periode|period)\b/iu.test(
          normalized,
        );

      if (isExplicitBoilerplateLine(line) || repeatedAcrossPages) {
        removedLineCount += 1;
        continue;
      }

      keptLines.push(redactBankingPiiLine(line));
    }

    cleanedPages.push({
      pageNumber: originalPage.pageNumber,
      rawText: keptLines.join('\n'),
    });
  }

  return {
    pages: cleanedPages,
    totalPages: pages.length,
    removedLineCount,
  };
}

export const BatchingOptionsSchema = z.object({
  maxPagesPerBatch: z.number().int().min(1).max(20).default(DEFAULT_MAX_PAGES_PER_BATCH),
  maxCharsPerBatch: z
    .number()
    .int()
    .min(200)
    .max(100_000)
    .default(DEFAULT_MAX_CHARS_PER_BATCH),
});

export type BatchingOptions = z.input<typeof BatchingOptionsSchema>;

export interface PdfTextBatch {
  readonly batchIndex: number;
  readonly totalBatches: number;
  readonly pageStart: number;
  readonly pageEnd: number;
  readonly text: string;
  readonly charCount: number;
}

function splitOversizedPageByLine(
  pageText: string,
  maxCharsPerBatch: number,
): readonly string[] {
  const lines = pageText.split('\n');
  const chunks: string[] = [];
  let currentChunk = '';

  for (const line of lines) {
    const candidate = currentChunk.length === 0 ? line : `${currentChunk}\n${line}`;
    if (candidate.length > maxCharsPerBatch && currentChunk.length > 0) {
      chunks.push(currentChunk);
      currentChunk = line;
    } else {
      currentChunk = candidate;
    }
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }
  return chunks;
}

/**
 * Splits cleaned PDF pages into bounded batches (`maxPagesPerBatch` & `maxCharsPerBatch`)
 * to prevent Gemini 504 timeouts and network fetch failures on large bank statements.
 */
export function splitPagesIntoBatches(
  pages: readonly PdfPageText[],
  options: BatchingOptions = {},
): readonly PdfTextBatch[] {
  const parsedOptions = BatchingOptionsSchema.parse(options);
  const nonEmptyPages = pages.filter((p) => p.rawText.trim().length > 0);
  if (nonEmptyPages.length === 0) {
    throw new PdfUnreadableError('Aucun texte exploitable extrait après nettoyage du PDF.');
  }

  interface DraftBatch {
    readonly pageStart: number;
    readonly pageEnd: number;
    readonly segments: string[];
    readonly charCount: number;
  }

  const drafts: Array<{
    pageStart: number;
    pageEnd: number;
    pageCount: number;
    segments: string[];
    charCount: number;
  }> = [];

  for (const page of nonEmptyPages) {
    const labeledPage = `--- PAGE ${page.pageNumber} ---\n${page.rawText}`;

    if (labeledPage.length > parsedOptions.maxCharsPerBatch) {
      const subChunks = splitOversizedPageByLine(
        labeledPage,
        parsedOptions.maxCharsPerBatch,
      );
      for (const chunk of subChunks) {
        drafts.push({
          pageStart: page.pageNumber,
          pageEnd: page.pageNumber,
          pageCount: 1,
          segments: [chunk],
          charCount: chunk.length,
        });
      }
      continue;
    }

    const lastDraft = drafts[drafts.length - 1];
    const separatorLength = lastDraft !== undefined ? 2 : 0;
    const fitsExisting =
      lastDraft !== undefined &&
      lastDraft.pageCount < parsedOptions.maxPagesPerBatch &&
      lastDraft.charCount + separatorLength + labeledPage.length <=
        parsedOptions.maxCharsPerBatch;

    if (fitsExisting) {
      lastDraft.segments.push(labeledPage);
      lastDraft.pageEnd = page.pageNumber;
      lastDraft.pageCount += 1;
      lastDraft.charCount += separatorLength + labeledPage.length;
    } else {
      const nextDraft: DraftBatch & { pageCount: number } = {
        pageStart: page.pageNumber,
        pageEnd: page.pageNumber,
        pageCount: 1,
        segments: [labeledPage],
        charCount: labeledPage.length,
      };
      drafts.push(nextDraft);
    }
  }

  const totalBatches = drafts.length;
  return drafts.map((draft, index) => {
    const text = draft.segments.join('\n\n');
    return {
      batchIndex: index,
      totalBatches,
      pageStart: draft.pageStart,
      pageEnd: draft.pageEnd,
      text,
      charCount: text.length,
    };
  });
}

export interface PreparedPdfStatement {
  readonly file: DiscoveredDrivePdf;
  readonly metadata: AccountMetadataInference;
  readonly totalPages: number;
  readonly removedBoilerplateLines: number;
  readonly batches: readonly PdfTextBatch[];
}

export async function prepareDrivePdfBatches(input: {
  readonly file: DiscoveredDrivePdf;
  readonly pdfBytes: Uint8Array;
  readonly extractPdfPages?: PdfTextExtractor | undefined;
  readonly batchingOptions?: BatchingOptions | undefined;
}): Promise<PreparedPdfStatement> {
  assertAllowedDriveFolderId(input.file.driveFolderId);

  const extractor = input.extractPdfPages ?? extractPdfPagesWithPdfjs;
  const rawPages = await extractor(input.pdfBytes);
  const cleaned = stripBankingBoilerplate(rawPages);
  const batches = splitPagesIntoBatches(cleaned.pages, input.batchingOptions);
  const sampleText = cleaned.pages
    .slice(0, 2)
    .map((p) => p.rawText)
    .join('\n');

  const metadata = inferAccountMetadata({
    bank: input.file.bank,
    fileName: input.file.fileName,
    textSample: sampleText,
  });

  return {
    file: input.file,
    metadata,
    totalPages: cleaned.totalPages,
    removedBoilerplateLines: cleaned.removedLineCount,
    batches,
  };
}
