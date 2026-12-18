import { ExportBitDepth } from '../types/audio';

function writeString(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

/**
 * Encodes stereo Float32Audio channels into a standard PCM WAV ArrayBuffer (16-bit or 24-bit).
 */
export function encodeStereoWav(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  bitDepth: ExportBitDepth = 16
): ArrayBuffer {
  const numChannels = 2;
  const numSamples = Math.min(left.length, right.length);
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  // RIFF chunk descriptor
  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');

  // fmt sub-chunk
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);

  // data sub-chunk
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  if (bitDepth === 16) {
    for (let i = 0; i < numSamples; i++) {
      const l = Math.max(-1, Math.min(1, left[i]));
      const r = Math.max(-1, Math.min(1, right[i]));
      view.setInt16(offset, l < 0 ? Math.round(l * 0x8000) : Math.round(l * 0x7fff), true);
      offset += 2;
      view.setInt16(offset, r < 0 ? Math.round(r * 0x8000) : Math.round(r * 0x7fff), true);
      offset += 2;
    }
  } else {
    // 24-bit signed little-endian PCM
    for (let i = 0; i < numSamples; i++) {
      const l = Math.max(-1, Math.min(1, left[i]));
      const r = Math.max(-1, Math.min(1, right[i]));
      const lInt = l < 0 ? Math.round(l * 0x800000) : Math.round(l * 0x7fffff);
      const rInt = r < 0 ? Math.round(r * 0x800000) : Math.round(r * 0x7fffff);

      view.setUint8(offset, lInt & 0xff);
      view.setUint8(offset + 1, (lInt >> 8) & 0xff);
      view.setUint8(offset + 2, (lInt >> 16) & 0xff);
      offset += 3;

      view.setUint8(offset, rInt & 0xff);
      view.setUint8(offset + 1, (rInt >> 8) & 0xff);
      view.setUint8(offset + 2, (rInt >> 16) & 0xff);
      offset += 3;
    }
  }

  return buffer;
}

/**
 * Encodes a compact mono 16kHz 16-bit WAV preview clip (max ~10s) for fast AI acoustic profiling.
 */
export function encodeMonoPreviewWavBase64(
  left: Float32Array,
  right: Float32Array,
  sourceSampleRate: number,
  maxDurationSec = 4
): string {
  const targetRate = 8000;
  const maxSourceSamples = Math.min(left.length, Math.floor(sourceSampleRate * maxDurationSec));
  // Start slightly into the track (15% offset) if long enough so we sample the main chorus/groove
  const startSample =
    left.length > maxSourceSamples * 2 ? Math.floor(left.length * 0.15) : 0;
  const clipSourceLen = Math.min(left.length - startSample, maxSourceSamples);
  const ratio = sourceSampleRate / targetRate;
  const outSamples = Math.max(1, Math.floor(clipSourceLen / ratio));

  const dataSize = outSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < outSamples; i++) {
    const srcIdx = startSample + Math.floor(i * ratio);
    const mono = 0.5 * ((left[srcIdx] ?? 0) + (right[srcIdx] ?? 0));
    const clamped = Math.max(-1, Math.min(1, mono));
    view.setInt16(
      offset,
      clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff),
      true
    );
    offset += 2;
  }

  // Convert ArrayBuffer to base64
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Decodes a 16-bit or 24-bit PCM WAV ArrayBuffer directly into stereo Float32Array channels.
 */
export function decodeStereoPcmWav(buffer: ArrayBuffer): {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  channels: number;
} {
  const view = new DataView(buffer);
  if (buffer.byteLength < 44) {
    throw new Error('Invalid WAV buffer: too short.');
  }

  let offset = 12;
  let numChannels = 2;
  let sampleRate = 44100;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buffer.byteLength) {
    const id =
      String.fromCharCode(view.getUint8(offset)) +
      String.fromCharCode(view.getUint8(offset + 1)) +
      String.fromCharCode(view.getUint8(offset + 2)) +
      String.fromCharCode(view.getUint8(offset + 3));
    const chunkSize = view.getUint32(offset + 4, true);

    if (id === 'fmt ') {
      numChannels = view.getUint16(offset + 10, true);
      sampleRate = view.getUint32(offset + 12, true);
      bitsPerSample = view.getUint16(offset + 22, true);
    } else if (id === 'data') {
      dataOffset = offset + 8;
      dataSize = Math.min(chunkSize, buffer.byteLength - dataOffset);
      break;
    }
    offset += 8 + chunkSize + (chunkSize & 1);
  }

  if (dataOffset < 0) {
    throw new Error('Invalid WAV buffer: missing data chunk.');
  }

  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const numSamples = Math.floor(dataSize / blockAlign);
  const left = new Float32Array(numSamples);
  const right = new Float32Array(numSamples);

  let pos = dataOffset;
  if (bitsPerSample === 16) {
    const inv = 1 / 32768;
    for (let i = 0; i < numSamples; i++) {
      const l = view.getInt16(pos, true) * inv;
      pos += 2;
      const r = numChannels > 1 ? view.getInt16(pos, true) * inv : l;
      if (numChannels > 1) pos += (numChannels - 1) * 2;
      left[i] = l;
      right[i] = r;
    }
  } else if (bitsPerSample === 24) {
    const inv = 1 / 8388608;
    const readInt24 = (p: number) => {
      const b0 = view.getUint8(p);
      const b1 = view.getUint8(p + 1);
      const b2 = view.getUint8(p + 2);
      const raw = b0 | (b1 << 8) | (b2 << 16);
      return raw & 0x800000 ? raw | ~0xffffff : raw;
    };
    for (let i = 0; i < numSamples; i++) {
      const l = readInt24(pos) * inv;
      pos += 3;
      const r = numChannels > 1 ? readInt24(pos) * inv : l;
      if (numChannels > 1) pos += (numChannels - 1) * 3;
      left[i] = l;
      right[i] = r;
    }
  } else {
    throw new Error(`Unsupported PCM WAV bit depth: ${bitsPerSample}`);
  }

  return { left, right, sampleRate, channels: numChannels };
}

