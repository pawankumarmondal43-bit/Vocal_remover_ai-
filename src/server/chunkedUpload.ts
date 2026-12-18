import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { UPLOAD_TEMP_DIR, isValidJobId } from './separationService';

export const CHUNK_SIZE_BYTES = 8 * 1024 * 1024; // 8 MB per HTTP request (well under 32 MB proxy limit)
export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024; // 500 MB max audio/video file
const MAX_CHUNK_BYTES = 12 * 1024 * 1024; // 12 MB hard cap per part
const SESSION_TTL_MS = 15 * 60 * 1000; // 15 minutes

export interface ChunkedUploadSession {
  uploadId: string;
  filePath: string;
  fileName: string;
  totalBytes: number;
  chunkSize: number;
  totalChunks: number;
  receivedParts: Set<number>;
  receivedBytes: number;
  createdAt: number;
}

const sessions = new Map<string, ChunkedUploadSession>();

function confineToUploadDir(targetPath: string): string {
  const base = path.resolve(UPLOAD_TEMP_DIR);
  const resolved = path.resolve(targetPath);
  if (!resolved.startsWith(base + path.sep)) {
    throw new Error('Invalid upload path.');
  }
  return resolved;
}

export function cleanupChunkedSession(uploadId: string, deleteFile = true): void {
  const s = sessions.get(uploadId);
  if (!s) return;
  sessions.delete(uploadId);
  if (deleteFile) {
    try {
      const safe = confineToUploadDir(s.filePath);
      if (fs.existsSync(safe)) fs.unlinkSync(safe);
    } catch {
      // ignore cleanup error
    }
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions.entries()) {
    if (now - s.createdAt > SESSION_TTL_MS) {
      cleanupChunkedSession(id, true);
    }
  }
}, 5 * 60 * 1000).unref();

export function initChunkedUpload(params: {
  fileName: string;
  totalBytes: number;
  chunkSize?: number;
}): { uploadId: string; chunkSize: number; totalChunks: number } {
  const totalBytes = Math.floor(Number(params.totalBytes));
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
    throw new Error('Invalid file size.');
  }
  if (totalBytes > MAX_UPLOAD_BYTES) {
    throw new Error('File exceeds maximum supported size (500 MB).');
  }

  const chunkSize =
    params.chunkSize && Number.isFinite(params.chunkSize)
      ? Math.max(64 * 1024, Math.min(MAX_CHUNK_BYTES, Math.floor(params.chunkSize)))
      : CHUNK_SIZE_BYTES;
  const totalChunks = Math.ceil(totalBytes / chunkSize);

  const uploadId = crypto.randomUUID();
  fs.mkdirSync(UPLOAD_TEMP_DIR, { recursive: true });
  const filePath = confineToUploadDir(path.join(UPLOAD_TEMP_DIR, `${uploadId}.media`));

  // Create empty sparse/zero target file
  const fd = fs.openSync(filePath, 'w');
  fs.closeSync(fd);

  const session: ChunkedUploadSession = {
    uploadId,
    filePath,
    fileName: String(params.fileName || 'media').slice(0, 160),
    totalBytes,
    chunkSize,
    totalChunks,
    receivedParts: new Set(),
    receivedBytes: 0,
    createdAt: Date.now(),
  };
  sessions.set(uploadId, session);

  return { uploadId, chunkSize, totalChunks };
}

export function writeUploadChunk(
  uploadId: string,
  partIndex: number,
  data: Buffer
): { receivedParts: number; totalChunks: number; receivedBytes: number } {
  if (!isValidJobId(uploadId)) {
    throw new Error('Invalid upload ID.');
  }
  const session = sessions.get(uploadId);
  if (!session) {
    throw new Error('Upload session not found or expired.');
  }
  if (!Number.isInteger(partIndex) || partIndex < 0 || partIndex >= session.totalChunks) {
    throw new Error('Invalid chunk index.');
  }
  if (!Buffer.isBuffer(data) || data.length === 0 || data.length > MAX_CHUNK_BYTES) {
    throw new Error('Invalid chunk payload size.');
  }

  const offset = partIndex * session.chunkSize;
  const expectedMaxLen = Math.min(session.chunkSize, session.totalBytes - offset);
  if (data.length !== expectedMaxLen) {
    throw new Error(`Chunk ${partIndex} length mismatch: expected ${expectedMaxLen}, got ${data.length}.`);
  }

  const safePath = confineToUploadDir(session.filePath);
  const fd = fs.openSync(safePath, 'r+');
  try {
    fs.writeSync(fd, data, 0, data.length, offset);
  } finally {
    fs.closeSync(fd);
  }

  if (!session.receivedParts.has(partIndex)) {
    session.receivedParts.add(partIndex);
    session.receivedBytes += data.length;
  }

  return {
    receivedParts: session.receivedParts.size,
    totalChunks: session.totalChunks,
    receivedBytes: session.receivedBytes,
  };
}

export function finalizeChunkedUpload(uploadId: string): {
  filePath: string;
  fileName: string;
  totalBytes: number;
} {
  if (!isValidJobId(uploadId)) {
    throw new Error('Invalid upload ID.');
  }
  const session = sessions.get(uploadId);
  if (!session) {
    throw new Error('Upload session not found or expired.');
  }
  if (session.receivedParts.size !== session.totalChunks) {
    throw new Error(
      `Incomplete upload: received ${session.receivedParts.size} of ${session.totalChunks} chunks.`
    );
  }

  const safePath = confineToUploadDir(session.filePath);
  const stat = fs.statSync(safePath);
  if (stat.size !== session.totalBytes) {
    throw new Error('Assembled file size mismatch.');
  }

  // Hand file ownership to separationService (do not delete file on session removal)
  sessions.delete(uploadId);
  return {
    filePath: safePath,
    fileName: session.fileName,
    totalBytes: session.totalBytes,
  };
}
