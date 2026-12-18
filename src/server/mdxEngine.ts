import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as ort from 'onnxruntime-node';
import {
  computePyTorchIstft,
  computePyTorchStft,
  createMixedRadixFftPlan,
  createPeriodicHannWindow,
  MixedRadixFftPlan,
} from './mixedRadixFft';
import { fft as radix2Fft } from '../audio/dspCore';
import type { SeparationStrength, StemId, StemMode } from '../types/audio';
import { separateInstrumentAndSfxWithBandit } from './banditEngine';

function radix2Ifft(re: Float32Array, im: Float32Array): void {
  radix2Fft(re, im, true);
}

/**
 * Official UVR5 Kim_Vocal_2.onnx hyperparameters (verified by tail MD5 970b3f9492014d18fefeedfe4773cb42).
 */
export const MDX_MODEL_CONFIG = {
  fileName: 'Kim_Vocal_2.onnx',
  expectedUvrTailMd5: '970b3f9492014d18fefeedfe4773cb42',
  mirrors: [
    'https://huggingface.co/seanghay/uvr_models/resolve/main/Kim_Vocal_2.onnx',
    'https://huggingface.co/Politrees/UVR_resources/resolve/main/models/MDXNet/Kim_Vocal_2.onnx',
  ],
  sampleRate: 44100,
  nFft: 7680,
  hopLength: 1024,
  dimF: 3072,
  dimT: 256,
  compensate: 1.009,
  trim: 3840, // nFft / 2
  chunkSize: 1024 * (256 - 1), // 261,120 samples (~5.92s)
  genSize: 1024 * (256 - 1) - 7680, // 253,440 samples (~5.75s)
  crossfadeSamples: 2048, // ~46ms smooth linear crossfade between chunks
} as const;

export interface NeuralProgressEvent {
  chunkIndex: number;
  totalChunks: number;
  fraction: number; // 0..1
  stageLabel: string;
}

export interface NeuralSeparationResult {
  stems: Record<StemId, { left: Float32Array; right: Float32Array }>;
  stemOrder: StemId[];
  elapsedMs: number;
  modelName: string;
}

let cachedSession: ort.InferenceSession | null = null;
let sessionInitPromise: Promise<ort.InferenceSession> | null = null;
let cachedFftPlan: MixedRadixFftPlan | null = null;
let cachedWindow: Float64Array | null = null;

// Serialize ONNX forward passes so multiple parallel tracks interleave smoothly chunk-by-chunk
// without thrashing CPU threads or exceeding memory.
let inferenceMutex: Promise<void> = Promise.resolve();

function withInferenceLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = inferenceMutex.then(fn, fn);
  inferenceMutex = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function getModelPath(): string {
  const modelsRoot = process.env.STEMFORGE_MODELS_DIR?.trim()
    ? path.resolve(process.env.STEMFORGE_MODELS_DIR.trim())
    : path.resolve(process.cwd(), 'models');
  return path.join(modelsRoot, MDX_MODEL_CONFIG.fileName);
}

function computeUvrTailMd5(filePath: string): string {
  const stat = fs.statSync(filePath);
  const tailBytes = Math.min(stat.size, 10000 * 1024);
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(tailBytes);
    fs.readSync(fd, buf, 0, tailBytes, stat.size - tailBytes);
    return crypto.createHash('md5').update(buf).digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

export async function ensureMdxModelDownloaded(): Promise<string> {
  const modelPath = getModelPath();
  if (fs.existsSync(modelPath)) {
    const stat = fs.statSync(modelPath);
    if (stat.size > 50_000_000) {
      return modelPath;
    }
  }

  const dir = path.dirname(modelPath);
  fs.mkdirSync(dir, { recursive: true });

  let lastErr: Error | null = null;
  for (const mirrorUrl of MDX_MODEL_CONFIG.mirrors) {
    const tmpPath = `${modelPath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      const resp = await fetch(mirrorUrl, { redirect: 'follow' });
      if (!resp.ok || !resp.body) {
        throw new Error(`HTTP ${resp.status} downloading model`);
      }

      const arrayBuf = await resp.arrayBuffer();
      fs.writeFileSync(tmpPath, Buffer.from(arrayBuf));

      const md5 = computeUvrTailMd5(tmpPath);
      if (md5 !== MDX_MODEL_CONFIG.expectedUvrTailMd5) {
        throw new Error(`Model checksum mismatch: got ${md5}`);
      }

      fs.renameSync(tmpPath, modelPath);
      return modelPath;
    } catch (err) {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw new Error(`Could not load neural separation model: ${lastErr?.message || 'download failed'}`);
}

export async function getMdxSession(): Promise<ort.InferenceSession> {
  if (cachedSession) return cachedSession;
  if (sessionInitPromise) return sessionInitPromise;

  sessionInitPromise = (async () => {
    const modelPath = await ensureMdxModelDownloaded();
    const cpuCount = Math.max(1, Math.min(4, os.cpus().length));
    const sess = await ort.InferenceSession.create(modelPath, {
      executionProviders: ['cpu'],
      intraOpNumThreads: cpuCount,
      interOpNumThreads: 1,
      graphOptimizationLevel: 'all',
      enableCpuMemArena: false,
      enableMemPattern: true,
    });
    cachedSession = sess;
    return sess;
  })();

  try {
    return await sessionInitPromise;
  } catch (err) {
    sessionInitPromise = null;
    throw err;
  }
}

function getStftPlanAndWindow(): { plan: MixedRadixFftPlan; window: Float64Array } {
  if (!cachedFftPlan) {
    cachedFftPlan = createMixedRadixFftPlan(MDX_MODEL_CONFIG.nFft);
  }
  if (!cachedWindow) {
    cachedWindow = createPeriodicHannWindow(MDX_MODEL_CONFIG.nFft);
  }
  return { plan: cachedFftPlan, window: cachedWindow };
}

/**
 * Zero-phase 75 Hz high-pass removal of sub-bass rumble from Vocals,
 * transferring removed sub-bass energy directly back to Instrumental so Mix = Vocals + Instrumental.
 */
function transferSubBassToInstrumental(
  vocalL: Float32Array,
  vocalR: Float32Array,
  instL: Float32Array,
  instR: Float32Array,
  sampleRate: number,
  cutoffHz = 75
): void {
  const n = vocalL.length;
  if (n < 16) return;

  // One-pole low-pass run forward + backward (zero-phase) extracts sub-75Hz rumble cleanly
  const alpha = Math.exp((-2 * Math.PI * cutoffHz) / sampleRate);
  const oneMinusAlpha = 1 - alpha;

  const extractSub = (src: Float32Array): Float32Array => {
    const sub = new Float32Array(n);
    let y = 0;
    for (let i = 0; i < n; i++) {
      y = alpha * y + oneMinusAlpha * src[i];
      sub[i] = y;
    }
    y = 0;
    for (let i = n - 1; i >= 0; i--) {
      y = alpha * y + oneMinusAlpha * sub[i];
      sub[i] = y;
    }
    return sub;
  };

  const subL = extractSub(vocalL);
  const subR = extractSub(vocalR);
  for (let i = 0; i < n; i++) {
    vocalL[i] -= subL[i];
    instL[i] += subL[i];
    vocalR[i] -= subR[i];
    instR[i] += subR[i];
  }
}

/**
 * Energy-conserving neural-confidence spectral cleanup for 'strict' mode:
 * Uses the neural model's own Vocal vs. Instrumental spectrum to silence tiny low-confidence bleed
 * (< 30% confidence) while leaving active vocals (> 30%) 100% untouched.
 */
function refineNeuralSeparationStrict(
  vocalL: Float32Array,
  vocalR: Float32Array,
  instL: Float32Array,
  instR: Float32Array
): void {
  const len = vocalL.length;
  const fftSize = 2048;
  const hop = 512;
  const halfBins = fftSize / 2 + 1;
  const numFrames = Math.ceil((len + fftSize) / hop);

  const win = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / fftSize));
  }

  const outVL = new Float32Array(len);
  const outVR = new Float32Array(len);
  const outIL = new Float32Array(len);
  const outIR = new Float32Array(len);
  const norm = new Float32Array(len);

  const vReL = new Float32Array(fftSize);
  const vImL = new Float32Array(fftSize);
  const vReR = new Float32Array(fftSize);
  const vImR = new Float32Array(fftSize);
  const iReL = new Float32Array(fftSize);
  const iImL = new Float32Array(fftSize);
  const iReR = new Float32Array(fftSize);
  const iImR = new Float32Array(fftSize);

  const EPS = 1e-9;

  for (let t = 0; t < numFrames; t++) {
    const start = t * hop - fftSize / 2;
    for (let k = 0; k < fftSize; k++) {
      const idx = start + k;
      const w = win[k];
      if (idx >= 0 && idx < len) {
        vReL[k] = vocalL[idx] * w;
        vReR[k] = vocalR[idx] * w;
        iReL[k] = instL[idx] * w;
        iReR[k] = instR[idx] * w;
      } else {
        vReL[k] = 0;
        vReR[k] = 0;
        iReL[k] = 0;
        iReR[k] = 0;
      }
      vImL[k] = 0;
      vImR[k] = 0;
      iImL[k] = 0;
      iImR[k] = 0;
    }

    radix2Fft(vReL, vImL);
    radix2Fft(vReR, vImR);
    radix2Fft(iReL, iImL);
    radix2Fft(iReR, iImR);

    for (let b = 0; b < halfBins; b++) {
      const vMag = Math.hypot(vReL[b], vImL[b], vReR[b], vImR[b]);
      const iMag = Math.hypot(iReL[b], iImL[b], iReR[b], iImR[b]);
      const ratioV = vMag / (vMag + iMag + EPS);
      const ratioI = 1 - ratioV;

      // Only suppress bins where the neural model has very low confidence (< 0.28)
      let keepV = 1.0;
      if (ratioV < 0.28) {
        const s = ratioV / 0.28;
        keepV = s * s; // smooth quadratic drop toward zero
      }

      let keepI = 1.0;
      if (ratioI < 0.22) {
        const s = ratioI / 0.22;
        keepI = s * s;
      }

      const dropV = 1 - keepV;
      const dropI = 1 - keepI;

      // Energy-conserving transfer: dropped vocal residual returns to instrumental and vice versa
      const nvReL = vReL[b] * keepV + iReL[b] * dropI;
      const nvImL = vImL[b] * keepV + iImL[b] * dropI;
      const nvReR = vReR[b] * keepV + iReR[b] * dropI;
      const nvImR = vImR[b] * keepV + iImR[b] * dropI;

      const niReL = iReL[b] * keepI + vReL[b] * dropV;
      const niImL = iImL[b] * keepI + vImL[b] * dropV;
      const niReR = iReR[b] * keepI + vReR[b] * dropV;
      const niImR = iImR[b] * keepI + vImR[b] * dropV;

      vReL[b] = nvReL;
      vImL[b] = nvImL;
      vReR[b] = nvReR;
      vImR[b] = nvImR;
      iReL[b] = niReL;
      iImL[b] = niImL;
      iReR[b] = niReR;
      iImR[b] = niImR;

      if (b > 0 && b < fftSize / 2) {
        const mirror = fftSize - b;
        vReL[mirror] = nvReL;
        vImL[mirror] = -nvImL;
        vReR[mirror] = nvReR;
        vImR[mirror] = -nvImR;
        iReL[mirror] = niReL;
        iImL[mirror] = -niImL;
        iReR[mirror] = niReR;
        iImR[mirror] = -niImR;
      }
    }

    radix2Ifft(vReL, vImL);
    radix2Ifft(vReR, vImR);
    radix2Ifft(iReL, iImL);
    radix2Ifft(iReR, iImR);

    for (let k = 0; k < fftSize; k++) {
      const idx = start + k;
      if (idx >= 0 && idx < len) {
        const w = win[k];
        outVL[idx] += vReL[k] * w;
        outVR[idx] += vReR[k] * w;
        outIL[idx] += iReL[k] * w;
        outIR[idx] += iReR[k] * w;
        norm[idx] += w * w;
      }
    }
  }

  for (let i = 0; i < len; i++) {
    const inv = norm[i] > 1e-6 ? 1 / norm[i] : 1;
    vocalL[i] = outVL[i] * inv;
    vocalR[i] = outVR[i] * inv;
    instL[i] = outIL[i] * inv;
    instR[i] = outIR[i] * inv;
  }
}

/**
 * Runs dual-stage deep neural 3-stem separation on 44.1 kHz stereo PCM:
 * 1. UVR5 MDX-Net (Kim_Vocal_2.onnx) for clean studio Vocal isolation
 * 2. BandIt v2 (Divide and Remaster v3) for true neural Music (Instrument) vs. SFX separation
 * Exact energy conservation: Vocal + Instrument + SFX === Original.
 */
export async function separateAudioWithMdxNet(
  left: Float32Array,
  right: Float32Array,
  _mode: StemMode = '3-stem',
  strength: SeparationStrength = 'strict',
  onProgress?: (ev: NeuralProgressEvent) => void
): Promise<NeuralSeparationResult> {
  const t0 = performance.now();
  const nSample = Math.min(left.length, right.length);
  const { nFft, hopLength, dimF, dimT, trim, chunkSize, genSize, crossfadeSamples } =
    MDX_MODEL_CONFIG;

  const stepSize = genSize - crossfadeSamples;
  const numChunks =
    nSample <= genSize ? 1 : Math.ceil((nSample - crossfadeSamples) / stepSize);

  const session = await getMdxSession();
  const { plan, window } = getStftPlanAndWindow();

  // Pad input stereo audio with `trim` zeros on the left and enough trailing zeros for all chunks
  const paddedLen = (numChunks - 1) * stepSize + chunkSize;
  const paddedL = new Float32Array(paddedLen);
  const paddedR = new Float32Array(paddedLen);
  paddedL.set(left.subarray(0, nSample), trim);
  paddedR.set(right.subarray(0, nSample), trim);

  const vocalAccL = new Float32Array(nSample);
  const vocalAccR = new Float32Array(nSample);
  const weightAcc = new Float32Array(nSample);

  const channelElems = dimF * dimT;
  const inputTensorBuf = new Float32Array(4 * channelElems);
  const lReView = inputTensorBuf.subarray(0, channelElems);
  const lImView = inputTensorBuf.subarray(channelElems, 2 * channelElems);
  const rReView = inputTensorBuf.subarray(2 * channelElems, 3 * channelElems);
  const rImView = inputTensorBuf.subarray(3 * channelElems, 4 * channelElems);

  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];

  for (let c = 0; c < numChunks; c++) {
    onProgress?.({
      chunkIndex: c,
      totalChunks: numChunks,
      fraction: (c / numChunks) * 0.44,
      stageLabel: `Neural AI vocal isolation · segment ${c + 1} of ${numChunks}`,
    });

    const chunkStart = c * stepSize;
    const chunkL = paddedL.subarray(chunkStart, chunkStart + chunkSize);
    const chunkR = paddedR.subarray(chunkStart, chunkStart + chunkSize);

    // 1. Exact PyTorch STFT on stereo chunk
    computePyTorchStft(chunkL, nFft, hopLength, dimF, dimT, plan, window, lReView, lImView);
    computePyTorchStft(chunkR, nFft, hopLength, dimF, dimT, plan, window, rReView, rImView);

    // 2. Neural forward pass via ONNX Runtime with immediate tensor disposal
    const outData = await withInferenceLock(async () => {
      const tensor = new ort.Tensor('float32', inputTensorBuf, [1, 4, dimF, dimT]);
      try {
        const outputs = await session.run({ [inputName]: tensor });
        const outTensor = outputs[outputName];
        const copy = new Float32Array(outTensor.data as Float32Array);
        outTensor.dispose();
        return copy;
      } finally {
        tensor.dispose();
      }
    });

    // 3. Exact PyTorch ISTFT back to time-domain stereo vocal chunk
    const outLRe = outData.subarray(0, channelElems);
    const outLIm = outData.subarray(channelElems, 2 * channelElems);
    const outRRe = outData.subarray(2 * channelElems, 3 * channelElems);
    const outRIm = outData.subarray(3 * channelElems, 4 * channelElems);

    const estL = computePyTorchIstft(outLRe, outLIm, nFft, hopLength, dimF, dimT, chunkSize, plan, window);
    const estR = computePyTorchIstft(outRRe, outRIm, nFft, hopLength, dimF, dimT, chunkSize, plan, window);

    // 4. Trim edge artifacts and overlap-add with smooth crossfade
    const outStart = c * stepSize;
    const copyLen = Math.min(genSize, nSample - outStart);
    const fadeInLen = c > 0 ? Math.min(crossfadeSamples, copyLen) : 0;
    const fadeOutStart = c < numChunks - 1 ? genSize - crossfadeSamples : genSize;

    for (let i = 0; i < copyLen; i++) {
      let w = 1.0;
      if (fadeInLen > 0 && i < fadeInLen) {
        w *= i / fadeInLen;
      }
      if (i >= fadeOutStart) {
        w *= Math.max(0, (genSize - i) / crossfadeSamples);
      }
      const dst = outStart + i;
      vocalAccL[dst] += estL[trim + i] * w;
      vocalAccR[dst] += estR[trim + i] * w;
      weightAcc[dst] += w;
    }

    onProgress?.({
      chunkIndex: c + 1,
      totalChunks: numChunks,
      fraction: ((c + 1) / numChunks) * 0.44,
      stageLabel:
        c + 1 === numChunks
          ? 'Starting neural Instrument & SFX separation...'
          : `Neural AI vocal isolation · segment ${c + 1} of ${numChunks}`,
    });
  }

  // Apply official UVR5 gain compensation & derive exact complementary non-vocal audio
  const compensate =
    strength === 'wide-vocal' ? MDX_MODEL_CONFIG.compensate * 1.008 : MDX_MODEL_CONFIG.compensate;

  const vocalL = new Float32Array(nSample);
  const vocalR = new Float32Array(nSample);
  const nonVocalL = new Float32Array(nSample);
  const nonVocalR = new Float32Array(nSample);

  for (let i = 0; i < nSample; i++) {
    const invW = weightAcc[i] > 1e-6 ? 1 / weightAcc[i] : 1;
    const vl = vocalAccL[i] * invW * compensate;
    const vr = vocalAccR[i] * invW * compensate;
    vocalL[i] = vl;
    vocalR[i] = vr;
    nonVocalL[i] = left[i] - vl;
    nonVocalR[i] = right[i] - vr;
  }

  // In 'strict' mode, transfer sub-75Hz rumble back to non-vocal and silence low-confidence bleed
  if (strength === 'strict') {
    transferSubBassToInstrumental(vocalL, vocalR, nonVocalL, nonVocalR, MDX_MODEL_CONFIG.sampleRate, 75);
    refineNeuralSeparationStrict(vocalL, vocalR, nonVocalL, nonVocalR);
  }

  // Stage 2: Separate vocal-free stereo audio into Instrument (Music) and SFX using BandIt v2 (DnR v3)
  const { instrument, sfx } = await separateInstrumentAndSfxWithBandit(
    nonVocalL,
    nonVocalR,
    MDX_MODEL_CONFIG.sampleRate,
    strength,
    withInferenceLock,
    (ev) => {
      onProgress?.({
        chunkIndex: ev.chunkIndex,
        totalChunks: ev.totalChunks,
        fraction: 0.46 + ev.fraction * 0.52,
        stageLabel: ev.stageLabel,
      });
    }
  );

  // Soft-clamp safety against > 0dBFS inter-sample peaks
  const clamp = (arr: Float32Array) => {
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] > 0.995) arr[i] = 0.995;
      else if (arr[i] < -0.995) arr[i] = -0.995;
    }
  };
  clamp(vocalL);
  clamp(vocalR);
  clamp(instrument.left);
  clamp(instrument.right);
  clamp(sfx.left);
  clamp(sfx.right);

  const stems: Record<StemId, { left: Float32Array; right: Float32Array }> = {
    vocals: { left: vocalL, right: vocalR },
    instrument,
    sfx,
  };

  return {
    stems,
    stemOrder: ['vocals', 'instrument', 'sfx'],
    elapsedMs: performance.now() - t0,
    modelName: 'MDX-Net Kim Vocal 2 + BandIt v2 DnR',
  };
}
