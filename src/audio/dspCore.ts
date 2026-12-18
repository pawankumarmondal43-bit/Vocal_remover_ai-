import {
  DEFAULT_SEPARATION_PARAMS,
  SeparationParams,
  StemId,
  StemMode,
  getStemIdsForMode,
} from '../types/audio';

export interface StemChannels {
  left: Float32Array;
  right: Float32Array;
  peaks: number[];
  rmsDb: number;
}

export type SeparationOutput = Record<StemId, StemChannels>;

const FFT_SIZE = 2048;
const HOP_SIZE = FFT_SIZE / 4; // 75% overlap with dual Hann window = exact COLA unity & zero metallic frame-edge artifacts
const HALF_BINS = FFT_SIZE / 2 + 1;
const COLA_GAIN = 2 / 3; // sum_{m=0..3} Hann^2(n + m*N/4) === 1.5 identically -> scale by 2/3

// Precomputed Hann window for dual analysis + synthesis COLA overlap-add
const HANN_WINDOW = new Float32Array(FFT_SIZE);
const SYNTH_WINDOW = new Float32Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
  const h = 0.5 * (1 - Math.cos((2 * Math.PI * i) / FFT_SIZE));
  HANN_WINDOW[i] = h;
  SYNTH_WINDOW[i] = h * COLA_GAIN;
}

// Precomputed bit-reversal and twiddle factors for fast Radix-2 FFT
const BIT_REV = new Uint32Array(FFT_SIZE);
const LOG2_N = Math.log2(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
  let rev = 0;
  let n = i;
  for (let b = 0; b < LOG2_N; b++) {
    rev = (rev << 1) | (n & 1);
    n >>= 1;
  }
  BIT_REV[i] = rev;
}

const COS_TABLE = new Float32Array(FFT_SIZE / 2);
const SIN_TABLE = new Float32Array(FFT_SIZE / 2);
for (let i = 0; i < FFT_SIZE / 2; i++) {
  const angle = (-2 * Math.PI * i) / FFT_SIZE;
  COS_TABLE[i] = Math.cos(angle);
  SIN_TABLE[i] = Math.sin(angle);
}

/**
 * In-place Radix-2 Cooley-Tukey FFT / IFFT.
 * For inverse=true, divides output by N.
 */
export function fft(real: Float32Array, imag: Float32Array, inverse = false): void {
  const n = real.length;
  const isDefaultSize = n === FFT_SIZE;

  if (isDefaultSize) {
    for (let i = 0; i < n; i++) {
      const j = BIT_REV[i];
      if (j > i) {
        const tr = real[i];
        real[i] = real[j];
        real[j] = tr;
        const ti = imag[i];
        imag[i] = imag[j];
        imag[j] = ti;
      }
    }
  } else {
    let j = 0;
    for (let i = 0; i < n; i++) {
      if (j > i) {
        const tr = real[i];
        real[i] = real[j];
        real[j] = tr;
        const ti = imag[i];
        imag[i] = imag[j];
        imag[j] = ti;
      }
      let m = n >> 1;
      while (m >= 1 && j >= m) {
        j -= m;
        m >>= 1;
      }
      j += m;
    }
  }

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const tableStep = n / size;
    const sign = inverse ? -1 : 1;

    for (let i = 0; i < n; i += size) {
      let k = 0;
      for (let j = i; j < i + half; j++) {
        let wr: number;
        let wi: number;
        if (isDefaultSize) {
          wr = COS_TABLE[k];
          wi = sign * SIN_TABLE[k];
        } else {
          const angle = (-2 * Math.PI * k * sign) / n;
          wr = Math.cos(angle);
          wi = Math.sin(angle);
        }

        const j2 = j + half;
        const tr = real[j2] * wr - imag[j2] * wi;
        const ti = real[j2] * wi + imag[j2] * wr;

        real[j2] = real[j] - tr;
        imag[j2] = imag[j] - ti;
        real[j] += tr;
        imag[j] += ti;

        k += tableStep;
      }
    }
  }

  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      real[i] *= invN;
      imag[i] *= invN;
    }
  }
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Fast small-array median via insertion sort (zero heap allocation using reusable scratch buffer).
 */
function medianOf(arr: Float32Array, count: number): number {
  for (let i = 1; i < count; i++) {
    const v = arr[i];
    let j = i - 1;
    while (j >= 0 && arr[j] > v) {
      arr[j + 1] = arr[j];
      j--;
    }
    arr[j + 1] = v;
  }
  const mid = count >> 1;
  return (count & 1) === 1 ? arr[mid] : 0.5 * (arr[mid - 1] + arr[mid]);
}

/**
 * Computes downsampled peak amplitude envelope (0..1) and RMS level in dBFS.
 */
export function computeWaveformStats(
  left: Float32Array,
  right: Float32Array,
  numBins = 220
): { peaks: number[]; rmsDb: number } {
  const len = left.length;
  if (len === 0) {
    return { peaks: new Array(numBins).fill(0), rmsDb: -96 };
  }

  const peaks = new Array<number>(numBins);
  const samplesPerBin = Math.max(1, Math.floor(len / numBins));
  let sumSq = 0;
  let counted = 0;

  for (let b = 0; b < numBins; b++) {
    const start = b * samplesPerBin;
    const end = b === numBins - 1 ? len : Math.min(len, start + samplesPerBin);
    let maxVal = 0;
    const stride = Math.max(1, Math.floor((end - start) / 128));
    for (let i = start; i < end; i += stride) {
      const l = left[i];
      const r = right[i];
      const v = Math.max(Math.abs(l), Math.abs(r));
      if (v > maxVal) maxVal = v;
      sumSq += 0.5 * (l * l + r * r);
      counted++;
    }
    peaks[b] = Math.min(1, maxVal);
  }

  const rms = Math.sqrt(sumSq / Math.max(1, counted));
  const rmsDb = rms > 1e-6 ? Math.max(-96, 20 * Math.log10(rms)) : -96;

  return { peaks, rmsDb: Number(rmsDb.toFixed(1)) };
}

/**
 * High-precision complex Mid-Side Spectral Subtraction + True Median-Filter HPSS +
 * Temporal Vocal Activity Gating (VAD) with 75%-overlap Dual-Hann COLA synthesis.
 *
 * Key bleed-elimination guarantees:
 * 1. Wide stereo Side channel S = (L-R)/2 NEVER enters the Vocal stem — 100% of S goes to Instruments/BGM.
 * 2. Center Mid channel M = (L+R)/2 uses Wiener excess-center subtraction (|M|^2 - beta*|S|^2) +
 *    true median-filter HPSS (rejects center kicks/snares/hats) + vocal formant band-pass +
 *    sharp contrast sigmoid + smooth vocal activity gate so vocal phrases isolate cleanly and
 *    disappear cleanly from the Instrument stem (M_inst = M - V).
 * 3. Exact mathematical conservation: Vocal + Instrument(s) === Original Stereo Mix!
 */
export function separateStemsDSP(
  leftIn: Float32Array,
  rightIn: Float32Array,
  sampleRate: number,
  mode: StemMode,
  rawParams?: Partial<SeparationParams>,
  onProgress?: (fraction: number, phase: 'analyzing' | 'separating' | 'reconstructing') => void
): SeparationOutput {
  const params: SeparationParams = {
    ...DEFAULT_SEPARATION_PARAMS,
    ...rawParams,
  };
  const strength = params.strength ?? 'strict';

  const numSamples = leftIn.length;
  const stemIds = getStemIdsForMode(mode);
  const padSamples = FFT_SIZE;
  const paddedLength = numSamples + padSamples * 2;
  const numFrames = Math.max(1, Math.ceil((paddedLength - FFT_SIZE) / HOP_SIZE) + 1);

  const pLeft = new Float32Array(paddedLength);
  const pRight = new Float32Array(paddedLength);
  pLeft.set(leftIn, padSamples);
  pRight.set(rightIn, padSamples);

  // Store complex Mid M=(L+R)/2 and Side S=(L-R)/2 spectra directly (cleaner & faster!)
  const specLen = numFrames * HALF_BINS;
  const mRe = new Float32Array(specLen);
  const mIm = new Float32Array(specLen);
  const sRe = new Float32Array(specLen);
  const sIm = new Float32Array(specLen);
  const magMid = new Float32Array(specLen);
  const magSide = new Float32Array(specLen);

  const fftReL = new Float32Array(FFT_SIZE);
  const fftImL = new Float32Array(FFT_SIZE);
  const fftReR = new Float32Array(FFT_SIZE);
  const fftImR = new Float32Array(FFT_SIZE);

  // Pass 1: 75%-Overlap STFT Analysis -> Mid / Side Spectra (0% -> 30%)
  const progressStep = Math.max(1, Math.floor(numFrames / 40));
  for (let f = 0; f < numFrames; f++) {
    const offset = f * HOP_SIZE;
    for (let i = 0; i < FFT_SIZE; i++) {
      const idx = offset + i;
      const w = HANN_WINDOW[i];
      fftReL[i] = idx < paddedLength ? pLeft[idx] * w : 0;
      fftImL[i] = 0;
      fftReR[i] = idx < paddedLength ? pRight[idx] * w : 0;
      fftImR[i] = 0;
    }

    fft(fftReL, fftImL, false);
    fft(fftReR, fftImR, false);

    const base = f * HALF_BINS;
    for (let k = 0; k < HALF_BINS; k++) {
      const lr = fftReL[k];
      const li = fftImL[k];
      const rr = fftReR[k];
      const ri = fftImR[k];

      const mr = 0.5 * (lr + rr);
      const mi = 0.5 * (li + ri);
      const sr = 0.5 * (lr - rr);
      const si = 0.5 * (li - ri);

      mRe[base + k] = mr;
      mIm[base + k] = mi;
      sRe[base + k] = sr;
      sIm[base + k] = si;

      magMid[base + k] = Math.hypot(mr, mi);
      magSide[base + k] = Math.hypot(sr, si);
    }

    if (onProgress && (f % progressStep === 0 || f === numFrames - 1)) {
      onProgress((f / numFrames) * 0.3, 'analyzing');
    }
  }

  // Measure global stereo side energy to detect true mono / dual-mono tracks
  let globalMidPow = 0;
  let globalSidePow = 0;
  const stride = Math.max(1, Math.floor(specLen / 10000));
  for (let idx = 0; idx < specLen; idx += stride) {
    globalMidPow += magMid[idx] * magMid[idx];
    globalSidePow += magSide[idx] * magSide[idx];
  }
  const trackStereoRatio = globalSidePow / (globalMidPow + globalSidePow + 1e-12);
  const isEffectivelyMono = trackStereoRatio < 0.008;

  // Precompute steep, music-calibrated frequency curves per bin k
  const binHz = sampleRate / FFT_SIZE;
  const vocalBandWeight = new Float32Array(HALF_BINS);
  const bassBandWeight = new Float32Array(HALF_BINS);
  const keysBandWeight = new Float32Array(HALF_BINS);

  const vocalLow = Math.max(115, Math.min(340, params.vocalLowHz));
  const vocalHigh = Math.max(3500, Math.min(10500, params.vocalHighHz));
  const bassCut = Math.max(110, Math.min(280, params.bassCutoffHz));

  const vocalBinStart = Math.max(1, Math.floor(vocalLow / binHz));
  const vocalBinEnd = Math.min(HALF_BINS - 1, Math.ceil(Math.min(5500, vocalHigh) / binHz));

  for (let k = 0; k < HALF_BINS; k++) {
    const hz = k * binHz;
    // Steep vocal high-pass (completely rejects bass & kick fundamental below ~135Hz)
    const vLow = smoothstep(vocalLow * 0.78, vocalLow * 1.12, hz);
    // Gentle air roll-off above vocal sibilance band
    const vHigh = 1 - smoothstep(vocalHigh * 0.86, vocalHigh * 1.25, hz);
    vocalBandWeight[k] = vLow * vHigh;

    // Bass harmonic envelope
    bassBandWeight[k] = 1 - smoothstep(bassCut * 0.76, bassCut * 1.28, hz);

    // Keys / Synth mid-harmonic band
    const kLow = smoothstep(190, 320, hz);
    const kHigh = 1 - smoothstep(2600, 4200, hz);
    keysBandWeight[k] = kLow * kHigh;
  }

  // Strength-calibrated thresholds for maximum bleed rejection
  // sideRejectBeta: how strongly Side energy suppresses overlapping Mid backing instruments
  const sideRejectBeta =
    strength === 'strict' ? 1.65 : strength === 'balanced' ? 1.18 : 0.72;
  const vocalSigmoidCenter =
    strength === 'strict' ? 0.32 : strength === 'balanced' ? 0.28 : 0.22;
  const vocalSigmoidSlope =
    strength === 'strict' ? 14.5 : strength === 'balanced' ? 9.5 : 6.8;
  const sideBleedToVocal =
    strength === 'wide-vocal' ? 0.16 : 0.0; // Strict & Balanced put ZERO side instruments into Vocal!

  // Pass 2: Compute Frame-by-Frame Median HPSS + Complex Mid-Side Vocal Masks + Temporal VAD (30% -> 62%)
  // Store only the compact per-bin masks for Mid and Side so we can apply smooth temporal VAD gating!
  const vocalMidMaskAll = new Float32Array(specLen);
  const sfxMidMaskAll = new Float32Array(specLen);
  const sfxSideMaskAll = new Float32Array(specLen);
  const frameVocalScore = new Float32Array(numFrames);

  const timeRadius = 5; // 11-frame median (~128ms) cleanly preserves vocal vibrato while rejecting snare/kick hits!
  const freqRadius = 6; // 13-bin vertical median (~280Hz) captures broadband transients while rejecting vocal harmonics!
  const medianScratch = new Float32Array(Math.max(timeRadius * 2 + 1, freqRadius * 2 + 1));
  const percGain = 0.75 + params.percussiveSensitivity * 0.85;

  for (let f = 0; f < numFrames; f++) {
    const base = f * HALF_BINS;
    const tStart = Math.max(0, f - timeRadius);
    const tEnd = Math.min(numFrames - 1, f + timeRadius);

    let frameVocalNum = 0;
    let frameTotalDen = 1e-10;

    for (let k = 0; k < HALF_BINS; k++) {
      const mMag = magMid[base + k];
      const sMag = magSide[base + k];

      // 1. True Temporal Median -> Harmonic component of Mid channel
      let tLen = 0;
      for (let t = tStart; t <= tEnd; t++) {
        medianScratch[tLen++] = magMid[t * HALF_BINS + k];
      }
      const harmMid = medianOf(medianScratch, tLen);

      // 2. True Spectral Median -> Percussive ridge of Mid channel
      const fStart = Math.max(0, k - freqRadius);
      const fEnd = Math.min(HALF_BINS - 1, k + freqRadius);
      let fLen = 0;
      for (let b = fStart; b <= fEnd; b++) {
        medianScratch[fLen++] = magMid[base + b];
      }
      const percMid = medianOf(medianScratch, fLen) * percGain;

      // Sharp Wiener HPSS ratio (power p=2.5 strongly separates drums from vocals!)
      const hPow = Math.pow(harmMid, 2.5);
      const pPow = Math.pow(percMid, 2.5);
      const hpDen = hPow + pPow + 1e-15;
      const mHarm = hPow / hpDen;
      const mPerc = pPow / hpDen;

      // 3. Complex Mid-Side Center Excess (Wiener spectral subtraction of stereo backing instruments!)
      const mE = mMag * mMag;
      const sE = sMag * sMag;

      let centerExcess: number;
      if (isEffectivelyMono) {
        // Mono track: use sharp harmonic formant prominence above local spectral floor
        const peakRatio = mMag / (percMid / percGain + 1e-9);
        centerExcess = smoothstep(1.15, 2.35, peakRatio);
      } else {
        // Stereo track: subtract scaled Side energy from Mid energy
        // When only centered Vocal is active (sE ≈ 0), centerExcess -> 1.0 (full extraction, near-zero vocal left in BGM!)
        // When stereo backing instruments dominate (sE >= mE / beta), centerExcess -> 0.0 (zero instrument bleed into Vocal!)
        centerExcess = Math.max(0, (mE - sideRejectBeta * sE) / (mE + 1e-15));
      }

      // 4. Combine Band, Bass Rejection, Harmonic Probability, and Center Excess
      const bassReject = 1 - bassBandWeight[k] * 0.98;
      const rawVocalProb =
        vocalBandWeight[k] * bassReject * centerExcess * mHarm;

      // Sharp logistic contrast curve eliminates mushy 0.5 bleed zones!
      // Maps high-confidence vocal bins cleanly toward ~0.97-0.99 and instrument bins toward ~0.00-0.02
      const sharpVocal =
        rawVocalProb <= 0.01
          ? 0
          : 1 / (1 + Math.exp(-vocalSigmoidSlope * (rawVocalProb - vocalSigmoidCenter)));

      // Preserve exact zero outside vocal band
      const wVocalMid = Math.min(1, sharpVocal * vocalBandWeight[k] * bassReject);
      vocalMidMaskAll[base + k] = wVocalMid;

      if (k >= vocalBinStart && k <= vocalBinEnd) {
        frameVocalNum += mE * wVocalMid;
        frameTotalDen += mE + sE;
      }

      // SFX mask: broadband/transient energy (non-harmonic bursts & foley)
      let sfLen = 0;
      for (let b = fStart; b <= fEnd; b++) {
        medianScratch[sfLen++] = magSide[base + b];
      }
      const percSide = medianOf(medianScratch, sfLen) * percGain;
      let stLen = 0;
      for (let t = tStart; t <= tEnd; t++) {
        medianScratch[stLen++] = magSide[t * HALF_BINS + k];
      }
      const harmSide = medianOf(medianScratch, stLen);
      const hsPow = Math.pow(harmSide, 2.5);
      const psPow = Math.pow(percSide, 2.5);
      const sPerc = psPow / (hsPow + psPow + 1e-15);

      sfxMidMaskAll[base + k] = mPerc * (1 - wVocalMid * 0.9) * (1 - bassBandWeight[k] * 0.75);
      sfxSideMaskAll[base + k] = sPerc * (1 - bassBandWeight[k] * 0.6);
    }

    frameVocalScore[f] = frameVocalNum / frameTotalDen;

    if (onProgress && (f % progressStep === 0 || f === numFrames - 1)) {
      onProgress(0.3 + (f / numFrames) * 0.32, 'separating');
    }
  }

  // Smooth Temporal Vocal Activity Gate (VAD):
  // Completely silences residual instrument leakage during instrumental intros/breaks without cutting vocal tails
  const vadGate = new Float32Array(numFrames);
  const vadThreshold = strength === 'strict' ? 0.045 : strength === 'balanced' ? 0.025 : 0.012;
  for (let f = 0; f < numFrames; f++) {
    // Look across a small 7-frame (~80ms) neighborhood so syllables & breath tails stay smooth
    let localPeak = 0;
    const a = Math.max(0, f - 3);
    const b = Math.min(numFrames - 1, f + 3);
    for (let t = a; t <= b; t++) {
      if (frameVocalScore[t] > localPeak) localPeak = frameVocalScore[t];
    }
    vadGate[f] = smoothstep(vadThreshold * 0.4, vadThreshold * 1.8, localPeak);
  }

  // Smooth attack/release envelope on vadGate (prevents any abrupt gating artifacts)
  for (let f = 1; f < numFrames; f++) {
    const target = vadGate[f];
    const prev = vadGate[f - 1];
    const alpha = target > prev ? 0.45 : 0.16; // fast attack, gentle release
    vadGate[f] = prev + alpha * (target - prev);
  }

  // Allocate padded output accumulators per stem
  const outLeft: Partial<Record<StemId, Float32Array>> = {};
  const outRight: Partial<Record<StemId, Float32Array>> = {};
  for (const id of stemIds) {
    outLeft[id] = new Float32Array(paddedLength);
    outRight[id] = new Float32Array(paddedLength);
  }

  // Scratch Mid & Side masks per stem for current frame
  const stemMidMask: Partial<Record<StemId, Float32Array>> = {};
  const stemSideMask: Partial<Record<StemId, Float32Array>> = {};
  for (const id of stemIds) {
    stemMidMask[id] = new Float32Array(HALF_BINS);
    stemSideMask[id] = new Float32Array(HALF_BINS);
  }

  // Pass 3: Partition-of-Unity Stereo Reconstruction via Complex M/S -> L/R IFFT + Dual-Hann COLA (62% -> 95%)
  for (let f = 0; f < numFrames; f++) {
    const base = f * HALF_BINS;
    const gate = vadGate[f];

    for (let k = 0; k < HALF_BINS; k++) {
      const wVocMid = vocalMidMaskAll[base + k] * gate;
      // Optional light stereo reverb/harmony capture in 'wide-vocal' mode; strictly 0.0 in 'strict' & 'balanced'!
      const wVocSide = sideBleedToVocal > 0 ? wVocMid * sideBleedToVocal : 0;

      // Exact energy-conserving 3-stem decomposition: Vocal + Instrument + SFX = Original
      const remM = Math.max(0, 1 - wVocMid);
      const remS = Math.max(0, 1 - wVocSide);
      const wSfxM = Math.min(remM, sfxMidMaskAll[base + k] * remM);
      const wSfxS = Math.min(remS, sfxSideMaskAll[base + k] * remS);

      stemMidMask.vocals![k] = wVocMid;
      stemSideMask.vocals![k] = wVocSide;

      stemMidMask.sfx![k] = wSfxM;
      stemSideMask.sfx![k] = wSfxS;

      stemMidMask.instrument![k] = Math.max(0, remM - wSfxM);
      stemSideMask.instrument![k] = Math.max(0, remS - wSfxS);
    }

    const offset = f * HOP_SIZE;
    const nyq = FFT_SIZE / 2;

    for (const id of stemIds) {
      const mm = stemMidMask[id]!;
      const sm = stemSideMask[id]!;
      const stemL = outLeft[id]!;
      const stemR = outRight[id]!;

      // Reconstruct L = (M * mm) + (S * sm), R = (M * mm) - (S * sm)
      const dcM = mRe[base] * mm[0];
      const dcS = sRe[base] * sm[0];
      fftReL[0] = dcM + dcS;
      fftImL[0] = 0;
      fftReR[0] = dcM - dcS;
      fftImR[0] = 0;

      const nyqM = mRe[base + nyq] * mm[nyq];
      const nyqS = sRe[base + nyq] * sm[nyq];
      fftReL[nyq] = nyqM + nyqS;
      fftImL[nyq] = 0;
      fftReR[nyq] = nyqM - nyqS;
      fftImR[nyq] = 0;

      for (let k = 1; k < nyq; k++) {
        const mr = mRe[base + k] * mm[k];
        const mi = mIm[base + k] * mm[k];
        const sr = sRe[base + k] * sm[k];
        const si = sIm[base + k] * sm[k];

        const lr = mr + sr;
        const li = mi + si;
        const rr = mr - sr;
        const ri = mi - si;

        fftReL[k] = lr;
        fftImL[k] = li;
        fftReL[FFT_SIZE - k] = lr;
        fftImL[FFT_SIZE - k] = -li;

        fftReR[k] = rr;
        fftImR[k] = ri;
        fftReR[FFT_SIZE - k] = rr;
        fftImR[FFT_SIZE - k] = -ri;
      }

      fft(fftReL, fftImL, true);
      fft(fftReR, fftImR, true);

      const limit = Math.min(FFT_SIZE, paddedLength - offset);
      for (let i = 0; i < limit; i++) {
        const sw = SYNTH_WINDOW[i];
        stemL[offset + i] += fftReL[i] * sw;
        stemR[offset + i] += fftReR[i] * sw;
      }
    }

    if (onProgress && (f % progressStep === 0 || f === numFrames - 1)) {
      onProgress(0.62 + (f / numFrames) * 0.33, 'separating');
    }
  }

  // Pass 4: Strip padding, clamp, compute waveform peaks & RMS (95% -> 100%)
  const result = {} as SeparationOutput;
  for (let sIdx = 0; sIdx < stemIds.length; sIdx++) {
    const id = stemIds[sIdx];
    const finalL = outLeft[id]!.subarray(padSamples, padSamples + numSamples).slice();
    const finalR = outRight[id]!.subarray(padSamples, padSamples + numSamples).slice();

    for (let i = 0; i < numSamples; i++) {
      if (finalL[i] > 1) finalL[i] = 1;
      else if (finalL[i] < -1) finalL[i] = -1;
      if (finalR[i] > 1) finalR[i] = 1;
      else if (finalR[i] < -1) finalR[i] = -1;
    }

    const { peaks, rmsDb } = computeWaveformStats(finalL, finalR, 220);
    result[id] = {
      left: finalL,
      right: finalR,
      peaks,
      rmsDb,
    };

    if (onProgress) {
      onProgress(0.95 + ((sIdx + 1) / stemIds.length) * 0.05, 'reconstructing');
    }
  }

  return result;
}
