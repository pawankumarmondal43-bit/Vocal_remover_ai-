import test from 'node:test';
import assert from 'node:assert/strict';
import { fft, separateStemsDSP, computeWaveformStats } from './dspCore';

function rmsSlice(buf: Float32Array, start: number, end: number): number {
  let sum = 0;
  for (let i = start; i < end; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, end - start));
}

function goertzelMag(buf: Float32Array, sampleRate: number, freqHz: number, start: number, end: number): number {
  const n = end - start;
  const omega = (2 * Math.PI * freqHz) / sampleRate;
  let re = 0;
  let im = 0;
  for (let i = 0; i < n; i++) {
    const sample = buf[start + i];
    re += sample * Math.cos(omega * i);
    im -= sample * Math.sin(omega * i);
  }
  return (2 / n) * Math.hypot(re, im);
}

test('FFT and IFFT round-trip reconstructs signal within 1e-4', () => {
  const n = 2048;
  const orig = new Float32Array(n);
  const re = new Float32Array(n);
  const im = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const val = Math.sin((2 * Math.PI * 17 * i) / n) + 0.5 * Math.cos((2 * Math.PI * 63 * i) / n);
    orig[i] = val;
    re[i] = val;
  }

  fft(re, im, false);
  fft(re, im, true);

  let maxErr = 0;
  for (let i = 0; i < n; i++) {
    maxErr = Math.max(maxErr, Math.abs(re[i] - orig[i]));
  }
  assert.ok(maxErr < 1e-4, `Expected max FFT round-trip error < 1e-4, got ${maxErr}`);
});

test('3-stem strict separation yields vocals, instrument, and sfx with exact reconstruction', () => {
  const sampleRate = 44100;
  const length = 44100;
  const left = new Float32Array(length);
  const right = new Float32Array(length);

  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const vocal = 0.42 * Math.sin(2 * Math.PI * 580 * t);
    const bass = 0.35 * Math.sin(2 * Math.PI * 85 * t);
    const sideInst = 0.36 * Math.sin(2 * Math.PI * 1420 * t);
    left[i] = vocal + bass + sideInst;
    right[i] = vocal + bass - sideInst;
  }

  const out = separateStemsDSP(left, right, sampleRate, '3-stem', { strength: 'strict' });

  const s = 4096;
  const e = length - 4096;

  // 1. Exact 3-stem reconstruction: Vocal + Instrument + SFX === Original
  let maxReconErr = 0;
  for (let i = s; i < e; i++) {
    maxReconErr = Math.max(
      maxReconErr,
      Math.abs(out.vocals.left[i] + out.instrument.left[i] + out.sfx.left[i] - left[i]),
      Math.abs(out.vocals.right[i] + out.instrument.right[i] + out.sfx.right[i] - right[i])
    );
  }
  assert.ok(maxReconErr < 0.01, `Expected 75%-overlap COLA reconstruction error < 0.01, got ${maxReconErr}`);

  // 2. Vocal stem: preserves 580 Hz vocal while rejecting stereo instrument & bass
  const vocInVocal = goertzelMag(out.vocals.left, sampleRate, 580, s, e);
  const instInVocal = goertzelMag(out.vocals.left, sampleRate, 1420, s, e);
  const bassInVocal = goertzelMag(out.vocals.left, sampleRate, 85, s, e);

  assert.ok(vocInVocal > 0.36, `Expected strong vocal preservation (>0.36), got ${vocInVocal}`);
  assert.ok(instInVocal < 0.01, `Expected near-zero stereo instrument bleed in Vocal (<0.01), got ${instInVocal}`);
  assert.ok(bassInVocal < 0.015, `Expected near-zero bass bleed in Vocal (<0.015), got ${bassInVocal}`);

  // 3. Instrument stem preserves bass & wide stereo tone without vocal bleed
  const vocInInst = goertzelMag(out.instrument.left, sampleRate, 580, s, e);
  const bassInInst = goertzelMag(out.instrument.left, sampleRate, 85, s, e);
  assert.ok(vocInInst < 0.06, `Expected strong vocal removal in Instrument (<0.06), got ${vocInInst}`);
  assert.ok(bassInInst > 0.32, `Expected bass preservation in Instrument (>0.32), got ${bassInInst}`);
});

test('3-stem VAD silences vocal stem during pure instrumental sections', () => {
  const sampleRate = 44100;
  const length = 44100;
  const left = new Float32Array(length);
  const right = new Float32Array(length);

  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const bass = 0.35 * Math.sin(2 * Math.PI * 90 * t);
    const padL = 0.32 * Math.sin(2 * Math.PI * 520 * t);
    const padR = 0.32 * Math.sin(2 * Math.PI * 520 * t + 2.4);
    left[i] = bass + padL;
    right[i] = bass + padR;
  }

  const out = separateStemsDSP(left, right, sampleRate, '3-stem', { strength: 'strict' });
  const vocalBleedRms = rmsSlice(out.vocals.left, 8192, length - 8192);
  const instRms = rmsSlice(out.instrument.left, 8192, length - 8192);

  assert.ok(vocalBleedRms < 0.01, `Expected near-silent vocal stem during instrumental break, got RMS=${vocalBleedRms}`);
  assert.ok(instRms > 0.25, `Expected full instrument stem during break, got RMS=${instRms}`);
});

test('computeWaveformStats handles empty and populated buffers cleanly', () => {
  const empty = computeWaveformStats(new Float32Array(0), new Float32Array(0), 64);
  assert.equal(empty.peaks.length, 64);
  assert.equal(empty.rmsDb, -96);

  const tone = new Float32Array(4096).fill(0.5);
  const stats = computeWaveformStats(tone, tone, 32);
  assert.equal(stats.peaks.length, 32);
  assert.ok(Math.abs(stats.peaks[0] - 0.5) < 1e-5);
});
