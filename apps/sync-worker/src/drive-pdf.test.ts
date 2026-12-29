import { ALLOWED_DRIVE_FOLDERS } from '@clairflux/shared';
import { describe, expect, it } from 'vitest';
import {
  DriveDownloadError,
  buildDuplicateArchiveFileName,
  createGoogleDriveClient,
  isSupportedStatementFile,
  redactBankingPiiLine,
  resolveAllowedGoogleTokenUri,
  stripBankingBoilerplate,
} from './drive-pdf.js';

describe('drive-pdf security, PII redaction, size cap & cache invalidation', () => {
  it('masque IBAN, BIC, PAN carte et longues références numériques avant envoi LLM', () => {
    const masked = redactBankingPiiLine(
      'Virement IBAN FR76 3000 6000 0112 3456 7890 189 BIC AGRIFRPPXXX Carte 4970 1234 5678 9012 Ref 987654321012',
    );
    expect(masked).not.toContain('FR76');
    expect(masked).not.toContain('AGRIFRPPXXX');
    expect(masked).not.toContain('4970 1234 5678 9012');
    expect(masked).not.toContain('987654321012');
    expect(masked).toContain('[IBAN]');
    expect(masked).toContain('[BIC]');
    expect(masked).toContain('[CARTE]');
    expect(masked).toContain('[REF]');
  });

  it('supprime le boilerplate multi-pages tout en conservant soldes et opérations avec PII masqués', () => {
    const cleaned = stripBankingBoilerplate([
      {
        pageNumber: 1,
        rawText:
          'Page 1/2\nBoursoBank SA RCS Nanterre\nSolde au 31/10/2026 : 1200,00 EUR\n02/11/2026 CARTE 4970 1111 2222 3333 AMAZON -25,00',
      },
      {
        pageNumber: 2,
        rawText:
          'Page 2/2\nBoursoBank SA RCS Nanterre\n05/11/2026 VIR FR76 3000 6000 0112 3456 7890 189 +500,00',
      },
    ]);
    expect(cleaned.removedLineCount).toBeGreaterThanOrEqual(2);
    expect(cleaned.pages[0]?.rawText).not.toContain('Page 1/2');
    expect(cleaned.pages[0]?.rawText).toContain('[CARTE]');
    expect(cleaned.pages[0]?.rawText).toContain('Solde au 31/10/2026');
    expect(cleaned.pages[1]?.rawText).toContain('[IBAN]');
  });

  it('bloque toute token_uri hors allowlist OAuth Google', () => {
    expect(resolveAllowedGoogleTokenUri(undefined)).toBe('https://oauth2.googleapis.com/token');
    expect(resolveAllowedGoogleTokenUri('https://www.googleapis.com/oauth2/v4/token')).toBe(
      'https://www.googleapis.com/oauth2/v4/token',
    );
    expect(() => resolveAllowedGoogleTokenUri('https://evil.example.com/token')).toThrow(
      DriveDownloadError,
    );
  });

  it('rejette les PDF dépassant 25 Mo dès l en-tête Content-Length', async () => {
    const client = createGoogleDriveClient({
      getAccessToken: async () => 'test-token',
      fetchFn: async () =>
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'Content-Length': String(26 * 1024 * 1024) },
        }),
    });

    await expect(
      client.downloadPdfFile({
        driveFileId: '1AbCdEfGhIjKlMnOpQrStUvWxYz12345',
        driveFolderId: ALLOWED_DRIVE_FOLDERS.boursobank,
      }),
    ).rejects.toThrow(/25 Mo/);
  });

  it('invalide le cache du dossier Archives et recrée le dossier sur 404 Drive', async () => {
    let listCalls = 0;
    let createFolderCalls = 0;
    let moveCalls = 0;

    const client = createGoogleDriveClient({
      getAccessToken: async () => 'test-token',
      fetchFn: async (url, init) => {
        const strUrl = typeof url === 'string' ? url : url.toString();
        const method = init?.method ?? 'GET';
        if (strUrl.includes('mimeType') && strUrl.includes('drive/v3/files?q=')) {
          listCalls += 1;
          return new Response(
            JSON.stringify({
              files: listCalls === 1 ? [{ id: 'stale-archive-id', name: 'Archives' }] : [],
            }),
            { status: 200 },
          );
        }
        if (method === 'POST') {
          createFolderCalls += 1;
          return new Response(JSON.stringify({ id: 'fresh-archive-id', name: 'Archives' }), {
            status: 200,
          });
        }
        if (method === 'PATCH') {
          moveCalls += 1;
          if (moveCalls === 1) {
            return new Response(JSON.stringify({ error: { message: 'File not found' } }), {
              status: 404,
            });
          }
          return new Response(JSON.stringify({ id: 'pdf-1', name: 'Releve.pdf' }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ files: [] }), { status: 200 });
      },
    });

    const result = await client.archivePdfFile({
      driveFileId: '1AbCdEfGhIjKlMnOpQrStUvWxYz99999',
      driveFolderId: ALLOWED_DRIVE_FOLDERS.boursobank,
      fileName: 'Releve.pdf',
      md5Checksum: '0123456789abcdef0123456789abcdef',
    });

    expect(result.archivedFileName).toBe('Releve.pdf');
    expect(result.archivesFolderId).toBe('fresh-archive-id');
    expect(createFolderCalls).toBe(1);
    expect(moveCalls).toBe(2);
  });

  it('reconnaît PDF et CSV (Revolut/BoursoBank) tout en ignorant les autres types et préserve .csv à l archivage', async () => {
    expect(isSupportedStatementFile({ name: 'releve.pdf', mimeType: 'application/pdf' })).toBe('pdf');
    expect(isSupportedStatementFile({ name: 'account-statement.csv', mimeType: 'text/csv' })).toBe('csv');
    expect(
      isSupportedStatementFile({ name: 'export.CSV', mimeType: 'application/vnd.ms-excel' }),
    ).toBe('csv');
    expect(
      isSupportedStatementFile({ name: 'android.csv', mimeType: 'application/octet-stream' }),
    ).toBe('csv');
    expect(
      isSupportedStatementFile({ name: 'rfc.csv', mimeType: 'text/comma-separated-values' }),
    ).toBe('csv');
    expect(isSupportedStatementFile({ name: 'notes.txt', mimeType: 'text/plain' })).toBeNull();
    expect(isSupportedStatementFile({ name: 'photo.png', mimeType: 'image/png' })).toBeNull();

    expect(
      buildDuplicateArchiveFileName('account-statement.csv', '0123456789abcdef0123456789abcdef'),
    ).toBe('account-statement_copie_01234567.csv');

    let capturedQuery = '';
    const client = createGoogleDriveClient({
      getAccessToken: async () => 'test-token',
      fetchFn: async (url) => {
        capturedQuery = new URL(String(url)).searchParams.get('q') ?? '';
        return new Response(
          JSON.stringify({
            files: [
              {
                id: 'drive-csv-1',
                name: 'account-statement_2026-07.csv',
                mimeType: 'application/octet-stream',
                md5Checksum: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                size: '2048',
                modifiedTime: '2026-12-29T10:00:00.000Z',
                parents: [ALLOWED_DRIVE_FOLDERS.revolut],
              },
              {
                id: 'drive-txt-ignore',
                name: 'readme.txt',
                mimeType: 'text/plain',
                md5Checksum: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
                size: '128',
                modifiedTime: '2026-12-29T10:00:00.000Z',
                parents: [ALLOWED_DRIVE_FOLDERS.revolut],
              },
            ],
          }),
          { status: 200 },
        );
      },
    });

    const files = await client.listFolderPdfFiles(ALLOWED_DRIVE_FOLDERS.revolut);
    expect(capturedQuery).toContain("mimeType = 'application/octet-stream'");
    expect(capturedQuery).toContain("mimeType = 'text/comma-separated-values'");
    expect(files).toHaveLength(1);
    expect(files[0]?.fileName).toBe('account-statement_2026-07.csv');
    expect(files[0]?.fileFormat).toBe('csv');
  });
});
