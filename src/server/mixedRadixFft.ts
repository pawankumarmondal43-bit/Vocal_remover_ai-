/**
 * High-precision Mixed-Radix FFT/IFFT and exact PyTorch-compatible STFT/ISTFT
 * supporting non-power-of-two MDX-Net window sizes such as N = 7680 (15 * 512)
 * and N = 6144 (3 * 2048).
 */

export interface MixedRadixFftPlan {
  readonly n: number;
  readonly p: number; // odd factor (e.g., 15 for 7680, 3 for 6144, 1 for power of 2)
  readonly m: number; // power-of-two factor (e.g., 512 for 7680, 2048 for 6144)
  readonly bitRev: Uint32Array;
  readonly rad2Cos: Float64Array;
  readonly rad2Sin: Float64Array;
  readonly twiddleCos: Float64Array; // p * n
  readonly twiddleSin: Float64Array; // p * n
  readonly pCos: Float64Array; // p * p
  readonly pSin: Float64Array; // p * p
  // Reusable scratch buffers (safe within single synchronous transform call)
  readonly subRe: Float64Array; // p * m
  readonly subIm: Float64Array; // p * m
  readonly tmpRe: Float64Array; // p
  readonly tmpIm: Float64Array; // p
}

export function createMixedRadixFftPlan(n: number): MixedRadixFftPlan {
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Invalid FFT size: ${n}`);
  }

  let m = 1;
  while (n % (m * 2) === 0) {
    m *= 2;
  }
  const p = n / m;
  if (p > 64) {
    throw new Error(`Unsupported odd radix factor ${p} for FFT size ${n}`);
  }

  // Bit-reversal table for radix-2 length m
  const bitRev = new Uint32Array(m);
  const bits = Math.round(Math.log2(m));
  for (let i = 0; i < m; i++) {
    let x = i;
    let rev = 0;
    for (let b = 0; b < bits; b++) {
      rev = (rev << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = rev;
  }

  // Twiddles for radix-2 FFT of length m
  const rad2Cos = new Float64Array(m / 2);
  const rad2Sin = new Float64Array(m / 2);
  for (let k = 0; k < m / 2; k++) {
    const angle = (-2 * Math.PI * k) / m;
    rad2Cos[k] = Math.cos(angle);
    rad2Sin[k] = Math.sin(angle);
  }

  // Twiddles W_N^(r * k) for r in [0..p-1], k in [0..m-1]
  // Note: full index is q*m + k => W_N^(r*(q*m+k)) = W_p^(r*q) * W_N^(r*k)
  const twiddleCos = new Float64Array(p * m);
  const twiddleSin = new Float64Array(p * m);
  for (let r = 0; r < p; r++) {
    const rowOff = r * m;
    for (let k = 0; k < m; k++) {
      const angle = (-2 * Math.PI * r * k) / n;
      twiddleCos[rowOff + k] = Math.cos(angle);
      twiddleSin[rowOff + k] = Math.sin(angle);
    }
  }

  // Small p-point DFT matrix W_p^(q * r) for q, r in [0..p-1]
  const pCos = new Float64Array(p * p);
  const pSin = new Float64Array(p * p);
  for (let q = 0; q < p; q++) {
    const rowOff = q * p;
    for (let r = 0; r < p; r++) {
      const angle = (-2 * Math.PI * q * r) / p;
      pCos[rowOff + r] = Math.cos(angle);
      pSin[rowOff + r] = Math.sin(angle);
    }
  }

  return {
    n,
    p,
    m,
    bitRev,
    rad2Cos,
    rad2Sin,
    twiddleCos,
    twiddleSin,
    pCos,
    pSin,
    subRe: new Float64Array(p * m),
    subIm: new Float64Array(p * m),
    tmpRe: new Float64Array(p),
    tmpIm: new Float64Array(p),
  };
}

function radix2FftInPlace(
  re: Float64Array,
  im: Float64Array,
  offset: number,
  m: number,
  bitRev: Uint32Array,
  rad2Cos: Float64Array,
  rad2Sin: Float64Array
): void {
  // Bit-reversal permutation
  for (let i = 0; i < m; i++) {
    const j = bitRev[i];
    if (j > i) {
      const iIdx = offset + i;
      const jIdx = offset + j;
      const tr = re[iIdx];
      re[iIdx] = re[jIdx];
      re[jIdx] = tr;
      const ti = im[iIdx];
      im[iIdx] = im[jIdx];
      im[jIdx] = ti;
    }
  }

  // Iterative Cooley-Tukey butterflies
  for (let size = 2; size <= m; size <<= 1) {
    const half = size >> 1;
    const step = m / size;
    for (let i = 0; i < m; i += size) {
      const base = offset + i;
      for (let j = 0; j < half; j++) {
        const twIdx = j * step;
        const wr = rad2Cos[twIdx];
        const wi = rad2Sin[twIdx];

        const uIdx = base + j;
        const vIdx = uIdx + half;
        const vr = re[vIdx];
        const vi = im[vIdx];
        const tr = vr * wr - vi * wi;
        const ti = vr * wi + vi * wr;

        re[vIdx] = re[uIdx] - tr;
        im[vIdx] = im[uIdx] - ti;
        re[uIdx] += tr;
        im[uIdx] += ti;
      }
    }
  }
}

/**
 * Forward complex FFT (in-place on re/im of length plan.n).
 * Unnormalized (matches PyTorch torch.fft.fft / torch.stft(normalized=False)).
 */
export function forwardFft(plan: MixedRadixFftPlan, re: Float64Array, im: Float64Array): void {
  const { n, p, m, bitRev, rad2Cos, rad2Sin, twiddleCos, twiddleSin, pCos, pSin, subRe, subIm, tmpRe, tmpIm } =
    plan;

  if (p === 1) {
    radix2FftInPlace(re, im, 0, m, bitRev, rad2Cos, rad2Sin);
    return;
  }

  // 1. Decompose x[p * j + r] into p sub-arrays of length m and run radix-2 FFT on each
  for (let r = 0; r < p; r++) {
    const rowOff = r * m;
    for (let j = 0; j < m; j++) {
      const src = j * p + r;
      subRe[rowOff + j] = re[src];
      subIm[rowOff + j] = im[src];
    }
    radix2FftInPlace(subRe, subIm, rowOff, m, bitRev, rad2Cos, rad2Sin);
  }

  // 2. Multiply by W_N^(r * k) and combine via p-point DFT for each k in [0..m-1]
  for (let k = 0; k < m; k++) {
    tmpRe[0] = subRe[k];
    tmpIm[0] = subIm[k];
    for (let r = 1; r < p; r++) {
      const idx = r * m + k;
      const sr = subRe[idx];
      const si = subIm[idx];
      const wr = twiddleCos[idx];
      const wi = twiddleSin[idx];
      tmpRe[r] = sr * wr - si * wi;
      tmpIm[r] = sr * wi + si * wr;
    }

    for (let q = 0; q < p; q++) {
      const pRow = q * p;
      let accR = tmpRe[0];
      let accI = tmpIm[0];
      for (let r = 1; r < p; r++) {
        const cr = pCos[pRow + r];
        const ci = pSin[pRow + r];
        const tr = tmpRe[r];
        const ti = tmpIm[r];
        accR += tr * cr - ti * ci;
        accI += tr * ci + ti * cr;
      }
      const outIdx = q * m + k;
      if (outIdx < n) {
        re[outIdx] = accR;
        im[outIdx] = accI;
      }
    }
  }
}

/**
 * Inverse complex FFT (in-place on re/im of length plan.n).
 * Includes 1 / N scaling (matches PyTorch torch.fft.ifft / torch.istft(normalized=False)).
 */
export function inverseFft(plan: MixedRadixFftPlan, re: Float64Array, im: Float64Array): void {
  const n = plan.n;
  for (let i = 0; i < n; i++) {
    im[i] = -im[i];
  }
  forwardFft(plan, re, im);
  const invN = 1 / n;
  for (let i = 0; i < n; i++) {
    re[i] *= invN;
    im[i] = -im[i] * invN;
  }
}

/**
 * Creates a periodic Hann window matching PyTorch `torch.hann_window(nFft, periodic=True)`.
 */
export function createPeriodicHannWindow(nFft: number): Float64Array {
  const win = new Float64Array(nFft);
  const factor = (2 * Math.PI) / nFft;
  for (let i = 0; i < nFft; i++) {
    win[i] = 0.5 * (1 - Math.cos(factor * i));
  }
  return win;
}

/**
 * Exact PyTorch-compatible STFT (center=True, pad_mode='reflect', normalized=False)
 * writing bins [0 .. dimF - 1] into flat [dimF * dimT] Float32Arrays (row-major [f, t]).
 */
export function computePyTorchStft(
  signal: Float32Array,
  nFft: number,
  hopLength: number,
  dimF: number,
  dimT: number,
  plan: MixedRadixFftPlan,
  window: Float64Array,
  outRe: Float32Array,
  outIm: Float32Array
): void {
  const half = nFft >> 1;
  const sigLen = signal.length;
  const paddedLen = sigLen + 2 * half;
  const padded = new Float64Array(paddedLen);

  // Reflect padding matching torch.nn.functional.pad(x, (half, half), mode='reflect')
  for (let i = 0; i < half; i++) {
    const srcIdx = Math.min(sigLen - 1, half - i);
    padded[i] = signal[srcIdx];
  }
  for (let i = 0; i < sigLen; i++) {
    padded[half + i] = signal[i];
  }
  for (let i = 0; i < half; i++) {
    const srcIdx = Math.max(0, sigLen - 2 - i);
    padded[half + sigLen + i] = signal[srcIdx];
  }

  const frameRe = new Float64Array(nFft);
  const frameIm = new Float64Array(nFft);

  for (let t = 0; t < dimT; t++) {
    const start = t * hopLength;
    for (let i = 0; i < nFft; i++) {
      frameRe[i] = padded[start + i] * window[i];
      frameIm[i] = 0;
    }
    forwardFft(plan, frameRe, frameIm);

    for (let f = 0; f < dimF; f++) {
      const idx = f * dimT + t;
      outRe[idx] = frameRe[f];
      outIm[idx] = frameIm[f];
    }
  }
}

/**
 * Exact PyTorch-compatible ISTFT (center=True, normalized=False) reconstructing
 * a time-domain signal of length `targetLength` from [dimF * dimT] complex bins.
 * Bins >= dimF up to nFft/2 are zeroed, matching UVR5 MDX-Net ConvTDFNet.istft.
 */
export function computePyTorchIstft(
  specRe: Float32Array,
  specIm: Float32Array,
  nFft: number,
  hopLength: number,
  dimF: number,
  dimT: number,
  targetLength: number,
  plan: MixedRadixFftPlan,
  window: Float64Array
): Float32Array {
  const half = nFft >> 1;
  const paddedLen = (dimT - 1) * hopLength + nFft;
  const acc = new Float64Array(paddedLen);
  const winSq = new Float64Array(paddedLen);

  const frameRe = new Float64Array(nFft);
  const frameIm = new Float64Array(nFft);
  const maxBin = Math.min(dimF, half + 1);

  for (let t = 0; t < dimT; t++) {
    frameRe.fill(0);
    frameIm.fill(0);

    // DC bin (k = 0)
    frameRe[0] = specRe[t];
    frameIm[0] = 0;

    // Positive bins [1 .. maxBin - 1] and Hermitian conjugate mirror [nFft - k]
    const upper = Math.min(maxBin, half);
    for (let f = 1; f < upper; f++) {
      const idx = f * dimT + t;
      const re = specRe[idx];
      const im = specIm[idx];
      frameRe[f] = re;
      frameIm[f] = im;
      frameRe[nFft - f] = re;
      frameIm[nFft - f] = -im;
    }

    // Nyquist bin if included
    if (dimF > half) {
      frameRe[half] = specRe[half * dimT + t];
      frameIm[half] = 0;
    }

    inverseFft(plan, frameRe, frameIm);

    const start = t * hopLength;
    for (let i = 0; i < nFft; i++) {
      const w = window[i];
      acc[start + i] += frameRe[i] * w;
      winSq[start + i] += w * w;
    }
  }

  const out = new Float32Array(targetLength);
  for (let i = 0; i < targetLength; i++) {
    const pIdx = half + i;
    const denom = winSq[pIdx];
    out[i] = denom > 1e-8 ? acc[pIdx] / denom : 0;
  }
  return out;
}
