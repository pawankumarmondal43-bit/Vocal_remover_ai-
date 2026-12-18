/// <reference lib="webworker" />

import { separateStemsDSP } from './dspCore';
import { encodeStereoWav } from './wavEncoder';
import { ExportBitDepth, SeparationParams, StemId, StemMode } from '../types/audio';

export interface WorkerRequest {
  jobId: string;
  leftBuffer: ArrayBuffer;
  rightBuffer: ArrayBuffer;
  sampleRate: number;
  mode: StemMode;
  bitDepth: ExportBitDepth;
  params: SeparationParams;
}

export interface WorkerProgressMessage {
  type: 'progress';
  jobId: string;
  phase: 'analyzing' | 'separating' | 'reconstructing' | 'encoding';
  fraction: number; // 0..1 within DSP + encoding step
}

export interface WorkerStemPayload {
  id: StemId;
  peaks: number[];
  rmsDb: number;
  leftBuffer: ArrayBuffer;
  rightBuffer: ArrayBuffer;
  wavBuffer: ArrayBuffer;
}

export interface WorkerCompleteMessage {
  type: 'complete';
  jobId: string;
  stems: WorkerStemPayload[];
  elapsedMs: number;
}

export interface WorkerErrorMessage {
  type: 'error';
  jobId: string;
  error: string;
}

export type WorkerResponse =
  | WorkerProgressMessage
  | WorkerCompleteMessage
  | WorkerErrorMessage;

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const { jobId, leftBuffer, rightBuffer, sampleRate, mode, bitDepth, params } =
    event.data;

  try {
    const startTime = performance.now();
    const left = new Float32Array(leftBuffer);
    const right = new Float32Array(rightBuffer);

    let lastPost = 0;
    const stemsMap = separateStemsDSP(
      left,
      right,
      sampleRate,
      mode,
      params,
      (fraction, phase) => {
        const now = performance.now();
        if (now - lastPost > 45 || fraction >= 0.99) {
          lastPost = now;
          const msg: WorkerProgressMessage = {
            type: 'progress',
            jobId,
            phase,
            fraction: fraction * 0.88,
          };
          self.postMessage(msg);
        }
      }
    );

    const stemIds = Object.keys(stemsMap) as StemId[];
    const payloads: WorkerStemPayload[] = [];
    const transferables: Transferable[] = [];

    for (let i = 0; i < stemIds.length; i++) {
      const id = stemIds[i];
      const stem = stemsMap[id];
      const wavBuffer = encodeStereoWav(stem.left, stem.right, sampleRate, bitDepth);

      const leftOut = stem.left.buffer as ArrayBuffer;
      const rightOut = stem.right.buffer as ArrayBuffer;

      payloads.push({
        id,
        peaks: stem.peaks,
        rmsDb: stem.rmsDb,
        leftBuffer: leftOut,
        rightBuffer: rightOut,
        wavBuffer,
      });

      transferables.push(leftOut, rightOut, wavBuffer);

      const encMsg: WorkerProgressMessage = {
        type: 'progress',
        jobId,
        phase: 'encoding',
        fraction: 0.88 + ((i + 1) / stemIds.length) * 0.12,
      };
      self.postMessage(encMsg);
    }

    const elapsedMs = Math.max(1, performance.now() - startTime);
    const completeMsg: WorkerCompleteMessage = {
      type: 'complete',
      jobId,
      stems: payloads,
      elapsedMs,
    };

    self.postMessage(completeMsg, transferables);
  } catch (err) {
    const errMsg: WorkerErrorMessage = {
      type: 'error',
      jobId,
      error: err instanceof Error ? err.message : 'DSP worker failure',
    };
    self.postMessage(errMsg);
  }
};
