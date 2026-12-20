/**
 * S3-compatible object storage adapter (AWS S3, Cloudflare R2, MinIO) — Module 11D.
 *
 * Security invariants:
 * - Objects are ALWAYS private (no public URLs or public-read ACLs).
 * - Downloads stream strictly through authenticated Express endpoints.
 * - Storage keys are validated to block path traversal (`..`, leading `/`, null bytes).
 * - Uses lazy dynamic import of `@aws-sdk/client-s3` (or an injected client for tests)
 *   so local development stays lightweight without mandatory cloud SDK installs.
 */
function sanitizeStorageKey(storageKey) {
  if (!storageKey || typeof storageKey !== 'string') {
    throw new Error('Invalid storage key');
  }
  const normalized = storageKey.replace(/\\/g, '/').trim();
  if (normalized.startsWith('/') || normalized.includes('..') || normalized.includes('\0')) {
    throw new Error('Unsafe storage key rejected');
  }
  return normalized;
}

export function createS3StorageService(config, { s3Client: injectedClient = null } = {}) {
  const bucket = config.S3_BUCKET;
  if (!bucket && !injectedClient) {
    throw new Error('S3_BUCKET is required when STORAGE_DRIVER=s3');
  }

  let clientPromise = injectedClient ? Promise.resolve(injectedClient) : null;
  let commandsPromise = null;

  async function loadSdk() {
    if (!commandsPromise) {
      commandsPromise = import('@aws-sdk/client-s3').catch(() => {
        throw new Error(
          'Missing dependency "@aws-sdk/client-s3". Install it in server/ before enabling STORAGE_DRIVER=s3.'
        );
      });
    }
    const sdk = await commandsPromise;
    if (!clientPromise) {
      const clientConfig = {
        region: config.S3_REGION || 'us-east-1',
        ...(config.S3_ENDPOINT ? { endpoint: config.S3_ENDPOINT, forcePathStyle: Boolean(config.S3_FORCE_PATH_STYLE) } : {}),
        ...(config.S3_ACCESS_KEY_ID && config.S3_SECRET_ACCESS_KEY
          ? {
              credentials: {
                accessKeyId: config.S3_ACCESS_KEY_ID,
                secretAccessKey: config.S3_SECRET_ACCESS_KEY,
              },
            }
          : {}),
      };
      clientPromise = Promise.resolve(new sdk.S3Client(clientConfig));
    }
    return { sdk, client: await clientPromise };
  }

  return {
    driver: 's3',

    async saveFile(storageKey, buffer, contentType) {
      const key = sanitizeStorageKey(storageKey);
      const { sdk, client } = await loadSdk();
      // Private object by default — never set public-read ACL.
      await client.send(
        new sdk.PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: buffer,
          ContentType: contentType || 'application/octet-stream',
          ServerSideEncryption: config.S3_SSE || 'AES256',
        })
      );
    },

    async getFileStream(storageKey) {
      const key = sanitizeStorageKey(storageKey);
      const { sdk, client } = await loadSdk();
      const response = await client.send(
        new sdk.GetObjectCommand({
          Bucket: bucket,
          Key: key,
        })
      );
      return response.Body;
    },

    async getFileBuffer(storageKey) {
      const stream = await this.getFileStream(storageKey);
      if (Buffer.isBuffer(stream)) return stream;
      if (typeof stream?.transformToByteArray === 'function') {
        const bytes = await stream.transformToByteArray();
        return Buffer.from(bytes);
      }
      const chunks = [];
      for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    },

    async deleteFile(storageKey) {
      const key = sanitizeStorageKey(storageKey);
      const { sdk, client } = await loadSdk();
      await client.send(
        new sdk.DeleteObjectCommand({
          Bucket: bucket,
          Key: key,
        })
      );
    },
  };
}
