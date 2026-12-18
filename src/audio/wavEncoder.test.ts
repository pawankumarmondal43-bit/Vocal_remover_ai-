import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeStereoPcmWav,
  encodeStereoWav,
  encodeMonoPreviewWavBase64,
} from './wavEncoder';

function readAscii(view: DataView, start: number, len: number): string {
  let out = '';
  for (let i = 0; i < len; i++) {
    out += String.fromCharCode(view.getUint8(start + i));
  }
  return out;
}

test('encodeStereoWav writes valid 16-bit PCM WAV header and clamps overflow', () => {
  const left = new Float32Array([0, 0.5, -0.5, 1.5, -2.0]);
  const right = new Float32Array([0, -0.5, 0.5, -1.5, 2.0]);

  const buf = encodeStereoWav(left, right, 44100, 16);
  const view = new DataView(buf);

  assert.equal(buf.byteLength, 44 + 5 * 4);
  assert.equal(readAscii(view, 0, 4), 'RIFF');
  assert.equal(readAscii(view, 8, 4), 'WAVE');
  assert.equal(readAscii(view, 12, 4), 'fmt ');
  assert.equal(readAscii(view, 36, 4), 'data');
  assert.equal(view.getUint16(22, true), 2); // stereo
  assert.equal(view.getUint32(24, true), 44100);
  assert.equal(view.getUint16(34, true), 16);

  // Sample 3 clamped to +1.0 / -1.0
  assert.equal(view.getInt16(44 + 3 * 4, true), 32767);
  assert.equal(view.getInt16(44 + 3 * 4 + 2, true), -32768);
});

test('encodeStereoWav writes valid 24-bit PCM WAV header and exact byte size', () => {
  const left = new Float32Array(128).fill(0.25);
  const right = new Float32Array(128).fill(-0.25);

  const buf = encodeStereoWav(left, right, 48000, 24);
  const view = new DataView(buf);

  assert.equal(buf.byteLength, 44 + 128 * 6);
  assert.equal(view.getUint32(24, true), 48000);
  assert.equal(view.getUint16(34, true), 24);
  assert.equal(view.getUint32(40, true), 128 * 6);
});

test('encodeMonoPreviewWavBase64 produces valid base64 WAV preview', () => {
  const left = new Float32Array(44100).fill(0.1);
  const right = new Float32Array(44100).fill(0.1);
  const b64 = encodeMonoPreviewWavBase64(left, right, 44100, 2);

  assert.ok(b64.length > 100);
  const raw = Buffer.from(b64, 'base64');
  assert.equal(raw.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(raw.subarray(8, 12).toString('ascii'), 'WAVE');
});

test('decodeStereoPcmWav round-trips 16-bit and 24-bit stereo WAV buffers accurately', () => {
  const left = new Float32Array([0, 0.25, -0.5, 0.75, -0.125]);
  const right = new Float32Array([0.1, -0.25, 0.5, -0.75, 0.375]);

  for (const depth of [16, 24] as const) {
    const encoded = encodeStereoWav(left, right, 44100, depth);
    const decoded = decodeStereoPcmWav(encoded);
    assert.equal(decoded.sampleRate, 44100);
    assert.equal(decoded.channels, 2);
    assert.equal(decoded.left.length, left.length);
    const tol = depth === 16 ? 1e-3 : 1e-5;
    for (let i = 0; i < left.length; i++) {
      assert.ok(Math.abs(decoded.left[i] - left[i]) < tol, `${depth}-bit L[${i}] mismatch`);
      assert.ok(Math.abs(decoded.right[i] - right[i]) < tol, `${depth}-bit R[${i}] mismatch`);
    }
  }
});

