import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import {
  cleanupChunkedSession,
  finalizeChunkedUpload,
  initChunkedUpload,
  writeUploadChunk,
} from './chunkedUpload';

test('chunkedUpload assembles out-of-order binary parts identically to original file', () => {
  const chunkSize = 64 * 1024; // 64 KB test chunk size
  const payload = crypto.randomBytes(chunkSize * 2 + 1337);

  const { uploadId, totalChunks } = initChunkedUpload({
    fileName: 'BM4178.mp4',
    totalBytes: payload.length,
    chunkSize,
  });
  assert.equal(totalChunks, 3);

  // Write parts out of order (2, 0, 1) to verify exact offset writing for parallel browser uploads
  writeUploadChunk(uploadId, 2, payload.subarray(chunkSize * 2));
  writeUploadChunk(uploadId, 0, payload.subarray(0, chunkSize));
  const status = writeUploadChunk(uploadId, 1, payload.subarray(chunkSize, chunkSize * 2));
  assert.equal(status.receivedParts, 3);
  assert.equal(status.receivedBytes, payload.length);

  const result = finalizeChunkedUpload(uploadId);
  try {
    const assembled = fs.readFileSync(result.filePath);
    assert.equal(assembled.length, payload.length);
    assert.equal(Buffer.compare(assembled, payload), 0);
  } finally {
    if (fs.existsSync(result.filePath)) fs.unlinkSync(result.filePath);
  }
});

test('chunkedUpload rejects oversized uploads and invalid chunk indices', () => {
  assert.throws(
    () => initChunkedUpload({ fileName: 'huge.mov', totalBytes: 600 * 1024 * 1024 }),
    /maximum supported size/i
  );

  const { uploadId } = initChunkedUpload({
    fileName: 'clip.mp4',
    totalBytes: 128 * 1024,
    chunkSize: 64 * 1024,
  });

  try {
    assert.throws(
      () => writeUploadChunk(uploadId, 5, Buffer.alloc(1024)),
      /Invalid chunk index/i
    );
    assert.throws(
      () => finalizeChunkedUpload(uploadId),
      /Incomplete upload/i
    );
  } finally {
    cleanupChunkedSession(uploadId, true);
  }
});
