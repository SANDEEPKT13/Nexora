import path from 'node:path';
import { AppError } from '../../utils/AppError.js';

const SHARED_FILE_TYPES = Object.freeze({
  '.pdf': {
    mimes: ['application/pdf'],
    canonicalMime: 'application/pdf',
  },
  '.docx': {
    mimes: [
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/octet-stream', // Some browsers omit DOCX MIME on drag-and-drop.
    ],
    canonicalMime:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  },
  '.txt': {
    mimes: ['text/plain'],
    canonicalMime: 'text/plain',
  },
  '.png': {
    mimes: ['image/png'],
    canonicalMime: 'image/png',
  },
  '.jpg': {
    mimes: ['image/jpeg', 'image/pjpeg'],
    canonicalMime: 'image/jpeg',
  },
  '.jpeg': {
    mimes: ['image/jpeg', 'image/pjpeg'],
    canonicalMime: 'image/jpeg',
  },
});

const RESUME_FILE_TYPES = Object.freeze({
  '.pdf': SHARED_FILE_TYPES['.pdf'],
});

function matchesMagicBytes(ext, buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false;

  if (ext === '.pdf') {
    // PDF header: "%PDF-"
    return (
      buffer.length >= 5 &&
      buffer[0] === 0x25 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x44 &&
      buffer[3] === 0x46 &&
      buffer[4] === 0x2d
    );
  }

  if (ext === '.png') {
    // PNG signature: 89 50 4E 47 0D 0A 1A 0A
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    return buffer.length >= sig.length && sig.every((byte, idx) => buffer[idx] === byte);
  }

  if (ext === '.jpg' || ext === '.jpeg') {
    // JPEG SOI marker: FF D8 FF
    return (
      buffer.length >= 3 &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff
    );
  }

  if (ext === '.docx') {
    // DOCX is a ZIP container containing XML parts; reject arbitrary ZIPs renamed to .docx.
    const isZip =
      buffer.length >= 4 &&
      buffer[0] === 0x50 &&
      buffer[1] === 0x4b &&
      (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07) &&
      (buffer[3] === 0x04 || buffer[3] === 0x06 || buffer[3] === 0x08);
    if (!isZip) return false;

    const preview = buffer.toString('latin1');
    return preview.includes('[Content_Types].xml') && preview.includes('word/');
  }

  if (ext === '.txt') {
    // Reject binary payloads masquerading as plain text (null bytes).
    if (buffer.includes(0x00)) return false;
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Strips directory paths, quotes, control chars, and overly long names for safe
 * display and Content-Disposition headers.
 */
export function sanitizeOriginalFilename(rawName) {
  const base = path.basename(String(rawName || 'file').replace(/\\/g, '/'));
  const cleaned = base
    .replace(/[\r\n\t\0"]/g, '')
    .replace(/[^a-zA-Z0-9._\- ()]/g, '_')
    .trim();

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'file';
  }
  return cleaned.slice(0, 150);
}

/**
 * Verifies extension allowlist, declared MIME type, size limit, and actual file
 * signature (magic bytes). Treats every uploaded file as untrusted data.
 */
export function validateUploadedFile(file, { purpose, maxBytes }) {
  if (!file || !file.buffer) {
    throw new AppError(400, 'FILE_REQUIRED', 'Please select a file to upload');
  }

  if (file.size === 0 || file.buffer.length === 0) {
    throw new AppError(400, 'FILE_EMPTY', 'Uploaded file is empty');
  }

  if (file.size > maxBytes || file.buffer.length > maxBytes) {
    throw new AppError(
      413,
      'FILE_TOO_LARGE',
      `File exceeds the maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB`
    );
  }

  const sanitizedName = sanitizeOriginalFilename(file.originalname);
  const ext = path.extname(sanitizedName).toLowerCase();
  const allowMap = purpose === 'resume' ? RESUME_FILE_TYPES : SHARED_FILE_TYPES;
  const spec = allowMap[ext];

  if (!spec) {
    const allowed =
      purpose === 'resume' ? 'PDF' : 'PDF, DOCX, TXT, PNG, JPEG';
    throw new AppError(
      400,
      'UNSUPPORTED_FILE_TYPE',
      `Unsupported file type. Allowed formats: ${allowed}`
    );
  }

  const declaredMime = String(file.mimetype || '').toLowerCase();
  if (!spec.mimes.includes(declaredMime)) {
    throw new AppError(
      400,
      'INVALID_FILE_MIME',
      `File MIME type "${declaredMime || 'unknown'}" does not match extension "${ext}"`
    );
  }

  if (!matchesMagicBytes(ext, file.buffer)) {
    throw new AppError(
      400,
      'INVALID_FILE_CONTENT',
      'File content does not match its declared file type'
    );
  }

  return {
    originalName: sanitizedName,
    extension: ext,
    mimeType: spec.canonicalMime,
    sizeBytes: file.buffer.length,
  };
}
