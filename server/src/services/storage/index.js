import { createLocalStorageService } from './localStorage.js';

/**
 * Storage factory decoupling application logic from the physical file store.
 * Starts on local disk; migrating to S3/R2/MinIO only requires adding a sibling
 * driver implementing `{ driver, saveFile, getFileStream, deleteFile }`.
 */
export function createStorageService(config) {
  if (config.STORAGE_DRIVER === 'local') {
    return createLocalStorageService(config.LOCAL_UPLOAD_DIR);
  }

  throw new Error(`Unsupported storage driver: ${config.STORAGE_DRIVER}`);
}
