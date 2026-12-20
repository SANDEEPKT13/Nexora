import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

/**
 * Local disk implementation of the NEXORA storage abstraction.
 *
 * Interface contract (shared with future S3-compatible driver):
 *   - saveFile(storageKey, buffer, contentType) -> Promise<void>
 *   - getFileStream(storageKey) -> Promise<ReadableStream>
 *   - deleteFile(storageKey) -> Promise<void>
 *
 * Security invariant: every resolved path is checked to remain strictly inside
 * `baseDir` to block path traversal (`../`) attacks, and files are stored outside
 * any publicly served directory.
 */
export function createLocalStorageService(uploadDir) {
  const baseDir = path.resolve(uploadDir);

  function resolveSafePath(storageKey) {
    if (!storageKey || typeof storageKey !== 'string') {
      throw new Error('Invalid storage key');
    }

    const normalized = storageKey.replace(/\\/g, '/');
    if (normalized.startsWith('/') || normalized.includes('..') || normalized.includes('\0')) {
      throw new Error('Unsafe storage key rejected');
    }

    const fullPath = path.resolve(baseDir, normalized);
    const expectedPrefix = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
    if (!fullPath.startsWith(expectedPrefix)) {
      throw new Error('Storage path traversal blocked');
    }

    return fullPath;
  }

  return {
    driver: 'local',

    async saveFile(storageKey, buffer, _contentType) {
      const targetPath = resolveSafePath(storageKey);
      await fsp.mkdir(path.dirname(targetPath), { recursive: true });
      await fsp.writeFile(targetPath, buffer);
    },

    async getFileStream(storageKey) {
      const targetPath = resolveSafePath(storageKey);
      await fsp.access(targetPath, fs.constants.R_OK);
      return fs.createReadStream(targetPath);
    },

    async getFileBuffer(storageKey) {
      const targetPath = resolveSafePath(storageKey);
      return fsp.readFile(targetPath);
    },

    async deleteFile(storageKey) {
      const targetPath = resolveSafePath(storageKey);
      try {
        await fsp.unlink(targetPath);
      } catch (err) {
        // Treat missing file as already cleaned up so delete/cleanup paths stay idempotent.
        if (err?.code !== 'ENOENT') {
          throw err;
        }
      }
    },
  };
}
