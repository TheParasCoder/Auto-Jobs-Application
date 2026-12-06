import { MemoryObjectStorage } from './memory';
import type { ObjectStorage } from './port';
import { S3ObjectStorage } from './s3';
import type { S3StorageConfig } from './s3';

export type StorageConfig =
  { readonly driver: 'memory'; readonly bucket: string } | ({ readonly driver: 's3' } & S3StorageConfig);

/** Builds the storage adapter the configuration asks for. Accepts the storage group or the whole AppConfig. */
export function createObjectStorage(
  config: StorageConfig | { readonly storage: StorageConfig },
): ObjectStorage {
  const storage = 'storage' in config ? config.storage : config;
  switch (storage.driver) {
    case 'memory':
      return new MemoryObjectStorage({ bucket: storage.bucket });
    case 's3':
      return new S3ObjectStorage(storage);
  }
}

export { MemoryObjectStorage } from './memory';
export type { MemoryObjectStorageOptions } from './memory';
export { createS3Client, S3ObjectStorage } from './s3';
export type { S3StorageConfig } from './s3';
export {
  assertListPrefix,
  assertObjectKey,
  MAX_PRESIGN_SECONDS,
  STORAGE_ERROR_CODES,
  StorageError,
} from './port';
export type {
  GetObjectResult,
  ObjectInfo,
  ObjectStorage,
  PresignOptions,
  PutOptions,
  StorageErrorCode,
} from './port';
export {
  contentDisposition,
  CV_OBJECT_CONTENT_TYPES,
  CV_OBJECT_EXTENSIONS,
  CV_STORAGE_STAGES,
  cvObjectKey,
  cvObjectPrefix,
} from './keys';
export type { CvObjectExtension, CvStorageStage } from './keys';
