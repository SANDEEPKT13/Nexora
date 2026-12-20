import { createLocalStorageService } from './localStorage.js';
import { createS3StorageService } from './s3Storage.js';

/**
 * Storage factory decoupling application logic from the physical file store.
 * Supports local disk for development and private S3-compatible object storage
 * (AWS S3, Cloudflare R2, MinIO) for production behind the same interface.
 */
export function createStorageService(config) {
  if (config.STORAGE_DRIVER === 'local') {
    return createLocalStorageService(config.LOCAL_UPLOAD_DIR);
  }
  if (config.STORAGE_DRIVER === 's3') {
    return createS3StorageService(config);
  }

  throw new Error(`Unsupported storage driver: ${config.STORAGE_DRIVER}`);
}
