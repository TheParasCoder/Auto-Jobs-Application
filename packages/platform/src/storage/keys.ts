import { StorageError } from './port';

export const CV_STORAGE_STAGES = ['quarantine', 'clean'] as const;
export type CvStorageStage = (typeof CV_STORAGE_STAGES)[number];

export const CV_OBJECT_EXTENSIONS = ['pdf', 'docx'] as const;
export type CvObjectExtension = (typeof CV_OBJECT_EXTENSIONS)[number];

export const CV_OBJECT_CONTENT_TYPES: Readonly<Record<CvObjectExtension, string>> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertStage(stage: string): asserts stage is CvStorageStage {
  if (!(CV_STORAGE_STAGES as readonly string[]).includes(stage)) {
    throw new StorageError('invalid_key', 'Unknown CV storage stage.');
  }
}

function assertUuid(value: string, what: string): void {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new StorageError('invalid_key', `${what} must be a lower-case UUID.`);
  }
}

/**
 * `quarantine/<userId>/<assetId>/original.<ext>` until the upload is validated, then
 * `clean/<userId>/<assetId>/original.<ext>`. Built only from UUIDs and the sniffed file type:
 * nothing the uploader typed (file name, declared type) can reach a storage key.
 */
export function cvObjectKey(
  stage: CvStorageStage,
  userId: string,
  assetId: string,
  ext: CvObjectExtension,
): string {
  assertStage(stage);
  assertUuid(userId, 'userId');
  assertUuid(assetId, 'assetId');
  if (!(CV_OBJECT_EXTENSIONS as readonly string[]).includes(ext)) {
    throw new StorageError('invalid_key', 'Unknown CV file extension.');
  }
  return `${stage}/${userId}/${assetId}/original.${ext}`;
}

/** Prefix of every object of one user in one stage, for the erasure sweep (`list(prefix)`). */
export function cvObjectPrefix(stage: CvStorageStage, userId: string): string {
  assertStage(stage);
  assertUuid(userId, 'userId');
  return `${stage}/${userId}/`;
}

/**
 * RFC 6266 / RFC 8187 Content-Disposition value. A raw user file name is not a legal header value,
 * and a truncated name can end in a lone surrogate, hence the normalisation.
 */
export function contentDisposition(filename: string, type: 'attachment' | 'inline' = 'attachment'): string {
  const base = (
    filename
      .normalize('NFC')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f/\\]/g, '_')
      .slice(0, 150) || 'download'
  ).toWellFormed();
  const ascii = base.replace(/[^\x20-\x7e]/g, '_').replace(/["%]/g, '_');
  const utf8 = encodeURIComponent(base).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}
