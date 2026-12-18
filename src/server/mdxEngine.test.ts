import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePyTorchIstft,
  computePyTorchStft,
  createMixedRadixFftPlan,
  createPeriodicHannWindow,
  forwardFft,
  inverseFft,
} from './mixedRadixFft';
import { MDX_MODEL_CONFIG, separateAudioWithMdxNet } from './mdxEngine';
import { resampleLinearSinc, separateInstrumentAndSfxWithBandit } from './banditEngine';

function rms(arr: Float32Array): number {
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i] * arr[i];
  return Math.sqrt(s / Math.max(1, arr.length));
}

function siSdrDb(target: Float32Array, est: Float32Array): number {
  let dot = 0;
  let tSq = 0;
  for (let i = 0; i < target.length; i++) {
    dot += target[i] * est[i];
    tSq += target[i] * target[i];
  }
  const scale = dot / (tSq + 1e-12);
  let sigSq = 0;
  let errSq = 0;
  for (let i = 0; i < target.length; i++) {
    const s = scale * target[i];
    const e = est[i] - s;
    sigSq += s * s;
    errSq += e * e;
  }
  return 10 * Math.log10((sigSq + 1e-12) / (errSq + 1e-12));
}

test('Mixed-Radix FFT N=7680 exact round-trip and known sinusoid frequency bin', () => {
  const n = 7680;
  const plan = createMixedRadixFftPlan(n);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const orig = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const val =
      0.6 * Math.cos((2 * Math.PI * 17 * i) / n) +
      0.35 * Math.sin((2 * Math.PI * 311 * i) / n);
    re[i] = val;
    orig[i] = val;
  }

  forwardFft(plan, re, im);

  assert.ok(
    Math.abs(re[17] - (n / 2) * 0.6) < 1e-7,
    `Expected Re[17] ≈ ${(n / 2) * 0.6}, got ${re[17]}`
  );
  assert.ok(
    Math.abs(im[311] - -(n / 2) * 0.35) < 1e-7,
    `Expected Im[311] ≈ ${-(n / 2) * 0.35}, got ${im[311]}`
  );

  inverseFft(plan, re, im);

  let maxErr = 0;
  for (let i = 0; i < n; i++) {
    maxErr = Math.max(maxErr, Math.abs(re[i] - orig[i]), Math.abs(im[i]));
  }
  assert.ok(maxErr < 1e-10, `Expected FFT round-trip error < 1e-10, got ${maxErr}`);
});

test('PyTorch-compatible STFT -> ISTFT exact reconstruction for N=7680, hop=1024, dimF=3072, dimT=256', () => {
  const { nFft, hopLength, dimF, dimT, chunkSize, trim } = MDX_MODEL_CONFIG;
  const plan = createMixedRadixFftPlan(nFft);
  const win = createPeriodicHannWindow(nFft);

  const signal = new Float32Array(chunkSize);
  const sr = 44100;
  for (let i = 0; i < chunkSize; i++) {
    const t = i / sr;
    signal[i] =
      0.4 * Math.sin(2 * Math.PI * 220 * t) +
      0.3 * Math.sin(2 * Math.PI * 880 * t) +
      0.2 * Math.cos(2 * Math.PI * 3520 * t);
  }

  const specRe = new Float32Array(dimF * dimT);
  const specIm = new Float32Array(dimF * dimT);
  computePyTorchStft(signal, nFft, hopLength, dimF, dimT, plan, win, specRe, specIm);

  const recon = computePyTorchIstft(specRe, specIm, nFft, hopLength, dimF, dimT, chunkSize, plan, win);

  let maxErr = 0;
  for (let i = trim; i < chunkSize - trim; i++) {
    maxErr = Math.max(maxErr, Math.abs(recon[i] - signal[i]));
  }
  assert.ok(maxErr < 1e-4, `Expected STFT/ISTFT interior reconstruction error < 1e-4, got ${maxErr}`);
});

test('Lanczos-6 resampler round-trips 44.1 kHz -> 48 kHz -> 44.1 kHz cleanly', () => {
  const sr = 44100;
  const n = 4410;
  const sig = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    sig[i] =
      0.5 * Math.sin(2 * Math.PI * 440 * t) +
      0.3 * Math.cos(2 * Math.PI * 2200 * t) +
      0.2 * Math.sin(2 * Math.PI * 6000 * t);
  }
  const up = resampleLinearSinc(sig, 44100, 48000);
  const back = resampleLinearSinc(up, 48000, 44100, n);

  let maxErr = 0;
  for (let i = 64; i < n - 64; i++) {
    maxErr = Math.max(maxErr, Math.abs(back[i] - sig[i]));
  }
  assert.ok(maxErr < 2e-3, `Expected 44.1k->48k->44.1k round-trip error < 2e-3, got ${maxErr}`);
});

test('BandIt v2 neural engine cleanly separates overlapping stereo Music (Instrument) and SFX without instrument bleed', async () => {
  const sr = 44100;
  const n = sr * 5;
  let rng = 12345;
  const rand = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return (rng / 4294967296) * 2 - 1;
  };

  const chords = [
    [261.63, 329.63, 392.0],
    [220.0, 261.63, 329.63],
    [174.61, 220.0, 261.63],
    [196.0, 246.94, 293.66],
  ];
  const bassNotes = [130.81, 110.0, 87.31, 98.0];
  const musicL = new Float32Array(n);
  const musicR = new Float32Array(n);
  const sfxL = new Float32Array(n);
  const sfxR = new Float32Array(n);

  let lp1 = 0;
  let lp2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const bar = Math.floor(t / 1.25) % 4;
    const beatPos = (t * 2) % 1;
    const beatIdx = Math.floor(t * 2) % 4;

    let kick = 0;
    if ((beatIdx === 0 || beatIdx === 2) && beatPos < 0.25) {
      kick = 0.35 * Math.sin(2 * Math.PI * (140 * Math.exp(-beatPos * 28) + 48) * beatPos) * Math.exp(-beatPos * 14);
    }
    let snare = 0;
    if ((beatIdx === 1 || beatIdx === 3) && beatPos < 0.18) {
      snare = (0.18 * Math.sin(2 * Math.PI * 200 * beatPos) + 0.16 * rand()) * Math.exp(-beatPos * 22);
    }
    const bf = bassNotes[bar];
    const bass =
      0.22 * (Math.sin(2 * Math.PI * bf * t) + 0.35 * Math.sin(2 * Math.PI * bf * 2 * t)) * Math.exp(-beatPos * 2.5);
    let padL = 0;
    let padR = 0;
    for (const f of chords[bar]) {
      const env = Math.min(1, (t % 1.25) / 0.04) * Math.exp(-((t % 1.25) * 1.1));
      padL += 0.09 * env * (Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(2 * Math.PI * f * 2 * t));
      padR += 0.09 * env * (Math.sin(2 * Math.PI * (f * 1.003) * t + 0.4) + 0.3 * Math.sin(2 * Math.PI * (f * 2.003) * t));
    }
    musicL[i] = kick + snare + bass + padL;
    musicR[i] = kick + snare + bass + padR;

    const n1 = rand();
    const n2 = rand();
    lp1 = 0.88 * lp1 + 0.12 * n1;
    lp2 = 0.72 * lp2 + 0.28 * n2;
    let impact = 0;
    for (const hit of [0.6, 1.9, 3.2, 4.3]) {
      const dt = t - hit;
      if (dt >= 0 && dt < 0.22) {
        impact += 0.55 * (n1 * Math.exp(-dt * 25) + 0.4 * lp1 * Math.exp(-dt * 12));
      }
    }
    const whoosh = Math.exp(-Math.pow((t - 2.5) / 0.35, 2)) * 0.45;
    sfxL[i] = 0.2 * lp1 + impact + whoosh * lp2;
    sfxR[i] = 0.16 * lp2 + impact * 0.8 + whoosh * lp1;
  }

  const mixL = new Float32Array(n);
  const mixR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    mixL[i] = musicL[i] + sfxL[i];
    mixR[i] = musicR[i] + sfxR[i];
  }

  const lock = <T>(fn: () => Promise<T>) => fn();
  const mixedRes = await separateInstrumentAndSfxWithBandit(mixL, mixR, sr, 'strict', lock);

  const instGain = siSdrDb(musicL, mixedRes.instrument.left) - siSdrDb(musicL, mixL);
  const sfxGain = siSdrDb(sfxL, mixedRes.sfx.left) - siSdrDb(sfxL, mixL);

  assert.ok(instGain > 3.0, `Expected Instrument SI-SDR gain > 3.0 dB, got ${instGain.toFixed(2)} dB`);
  assert.ok(sfxGain > 5.0, `Expected SFX SI-SDR gain > 5.0 dB, got ${sfxGain.toFixed(2)} dB`);

  // Exact energy conservation: Instrument + SFX === Non-Vocal
  let maxErr = 0;
  for (let i = 0; i < n; i++) {
    maxErr = Math.max(maxErr, Math.abs(mixedRes.instrument.left[i] + mixedRes.sfx.left[i] - mixL[i]));
  }
  assert.ok(maxErr < 1e-5, `Expected exact conservation |Inst + SFX - Mix| < 1e-5, got ${maxErr}`);
});

test('Full dual-neural pipeline (Kim_Vocal_2 + BandIt v2) isolates pure music into Instrument with minimal Vocal & SFX bleed', async () => {
  const sr = 44100;
  const durSec = 4;
  const n = sr * durSec;
  const left = new Float32Array(n);
  const right = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const beatPhase = (t * 2) % 1;
    const kick =
      Math.sin(2 * Math.PI * (55 + 95 * Math.exp(-beatPhase * 28)) * beatPhase) *
      Math.exp(-beatPhase * 12) *
      0.4;
    const snarePhase = (t * 2 + 0.5) % 1;
    const snareNoise = Math.sin(i * 12.9898) * Math.cos(i * 78.233);
    const snare = snareNoise * Math.exp(-snarePhase * 24) * 0.25;
    const bass = Math.sin(2 * Math.PI * 98 * t) * 0.25;
    const padL = (Math.sin(2 * Math.PI * 261.63 * t) + Math.sin(2 * Math.PI * 329.63 * t)) * 0.14;
    const padR = (Math.sin(2 * Math.PI * 329.63 * t) + Math.sin(2 * Math.PI * 392.0 * t)) * 0.14;

    left[i] = kick + snare + bass + padL;
    right[i] = kick + snare + bass + padR;
  }

  const stageLabels: string[] = [];
  const res = await separateAudioWithMdxNet(left, right, '3-stem', 'strict', (ev) => {
    stageLabels.push(ev.stageLabel);
  });

  assert.deepEqual(res.stemOrder, ['vocals', 'instrument', 'sfx']);
  assert.ok(
    stageLabels.some((s) => s.includes('vocal')) && stageLabels.some((s) => s.includes('Instrument & SFX')),
    'Expected progress events for both neural Vocal and Instrument & SFX stages'
  );

  const vL = res.stems.vocals.left;
  const iL = res.stems.instrument.left;
  const sL = res.stems.sfx.left;
  assert.equal(vL.length, n);
  assert.equal(iL.length, n);
  assert.equal(sL.length, n);

  for (let i = 0; i < n; i++) {
    assert.ok(Number.isFinite(vL[i]) && Number.isFinite(iL[i]) && Number.isFinite(sL[i]), 'No NaN/Inf');
  }

  const rmsIn = rms(left);
  const rmsVoc = rms(vL);
  const rmsInst = rms(iL);
  const rmsSfx = rms(sL);

  const vocalBleedDb = 20 * Math.log10((rmsVoc + 1e-9) / (rmsIn + 1e-9));
  const sfxBleedDb = 20 * Math.log10((rmsSfx + 1e-9) / (rmsIn + 1e-9));
  const instRetentionDb = 20 * Math.log10((rmsInst + 1e-9) / (rmsIn + 1e-9));

  assert.ok(vocalBleedDb < -18, `Expected Vocal bleed < -18 dB, got ${vocalBleedDb.toFixed(2)} dB`);
  assert.ok(sfxBleedDb < -18, `Expected Instrument bleed into SFX < -18 dB, got ${sfxBleedDb.toFixed(2)} dB`);
  assert.ok(instRetentionDb > -1.0, `Expected Instrument retention > -1.0 dB, got ${instRetentionDb.toFixed(2)} dB`);
});
