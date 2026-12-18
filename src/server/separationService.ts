import crypto from 'crypto';
import EventEmitter from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { computeWaveformStats } from '../audio/dspCore';
import { encodeMonoPreviewWavBase64, encodeStereoWav } from '../audio/wavEncoder';
import type {
  ExportBitDepth,
  ProcessingStage,
  SeparationStrength,
  StemId,
  StemMode,
  TrackAiProfile,
} from '../types/audio';
import { extractStereoPcm44100 } from './audioIo';
import { separateAudioWithMdxNet } from './mdxEngine';

const VALID_STRENGTHS = new Set<SeparationStrength>(['strict', 'balanced', 'wide-vocal']);
const VALID_STEM_IDS = new Set<StemId>(['vocals', 'instrument', 'sfx']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const BASE_TEMP_ROOT = path.resolve(os.tmpdir(), 'stemforge-runtime');
export const UPLOAD_TEMP_DIR = path.join(BASE_TEMP_ROOT, 'uploads');
export const JOBS_TEMP_DIR = path.join(BASE_TEMP_ROOT, 'jobs');

fs.mkdirSync(UPLOAD_TEMP_DIR, { recursive: true });
fs.mkdirSync(JOBS_TEMP_DIR, { recursive: true });

export interface ServerStemSummary {
  id: StemId;
  peaks: number[];
  rmsDb: number;
  wavSizeBytes: number;
  url: string;
}

export interface ServerJobSnapshot {
  jobId: string;
  stage: ProcessingStage;
  stageLabel: string;
  progress: number;
  duration: number;
  sampleRate: number;
  channels: number;
  mode: StemMode;
  bitDepth: ExportBitDepth;
  strength: SeparationStrength;
  modelName?: string;
  elapsedMs?: number;
  errorMessage?: string;
  aiProfile?: TrackAiProfile;
  stems: ServerStemSummary[];
}

interface InternalJobRecord {
  snapshot: ServerJobSnapshot;
  dirPath: string;
  createdAt: number;
  emitter: EventEmitter;
}

const JOB_TTL_MS = 30 * 60 * 1000; // 30 minutes
const jobs = new Map<string, InternalJobRecord>();

export type AiProfileCallback = (
  audioBase64: string,
  fileName: string,
  durationSec: number,
  mode: StemMode
) => Promise<TrackAiProfile | undefined>;

export function isValidJobId(id: string): boolean {
  return UUID_RE.test(id);
}

export function isValidStemId(id: string): id is StemId {
  return VALID_STEM_IDS.has(id as StemId);
}

export function parseStemMode(_raw: unknown): StemMode {
  return '3-stem';
}

export function parseStrength(raw: unknown): SeparationStrength {
  return typeof raw === 'string' && VALID_STRENGTHS.has(raw as SeparationStrength)
    ? (raw as SeparationStrength)
    : 'strict';
}

export function parseBitDepth(raw: unknown): ExportBitDepth {
  return Number(raw) === 24 ? 24 : 16;
}

function assertConfinedPath(targetPath: string, baseDir: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Invalid file path outside runtime workspace.');
  }
  return resolvedTarget;
}

function cleanupJobRecord(jobId: string): void {
  const rec = jobs.get(jobId);
  if (!rec) return;
  jobs.delete(jobId);
  rec.emitter.removeAllListeners();
  try {
    const safeDir = assertConfinedPath(rec.dirPath, JOBS_TEMP_DIR);
    fs.rmSync(safeDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
}

// Periodic TTL cleanup so temp audio files never accumulate on disk
setInterval(() => {
  const now = Date.now();
  for (const [id, rec] of jobs.entries()) {
    if (now - rec.createdAt > JOB_TTL_MS) {
      cleanupJobRecord(id);
    }
  }
}, 5 * 60 * 1000).unref();

export function getJobSnapshot(jobId: string): ServerJobSnapshot | null {
  if (!isValidJobId(jobId)) return null;
  return jobs.get(jobId)?.snapshot ?? null;
}

export function subscribeToJob(
  jobId: string,
  listener: (snap: ServerJobSnapshot) => void
): (() => void) | null {
  if (!isValidJobId(jobId)) return null;
  const rec = jobs.get(jobId);
  if (!rec) return null;
  rec.emitter.on('update', listener);
  return () => {
    rec.emitter.off('update', listener);
  };
}

export function resolveStemWavPath(jobId: string, stemId: string): string | null {
  if (!isValidJobId(jobId) || !isValidStemId(stemId)) return null;
  const rec = jobs.get(jobId);
  if (!rec || rec.snapshot.stage !== 'ready') return null;
  const candidate = path.join(rec.dirPath, `${stemId}.wav`);
  try {
    const safe = assertConfinedPath(candidate, JOBS_TEMP_DIR);
    return fs.existsSync(safe) ? safe : null;
  } catch {
    return null;
  }
}

export function deleteSeparationJob(jobId: string): boolean {
  if (!isValidJobId(jobId) || !jobs.has(jobId)) return false;
  cleanupJobRecord(jobId);
  return true;
}

export function createAndRunSeparationJob(params: {
  uploadedFilePath: string;
  originalName: string;
  mode: StemMode;
  bitDepth: ExportBitDepth;
  strength: SeparationStrength;
  aiProfiling: boolean;
  runAiProfile?: AiProfileCallback;
}): ServerJobSnapshot {
  const jobId = crypto.randomUUID();
  const dirPath = assertConfinedPath(path.join(JOBS_TEMP_DIR, jobId), JOBS_TEMP_DIR);
  fs.mkdirSync(dirPath, { recursive: true });

  const initial: ServerJobSnapshot = {
    jobId,
    stage: 'decoding',
    stageLabel: 'Extracting 44.1 kHz stereo audio...',
    progress: 5,
    duration: 0,
    sampleRate: 44100,
    channels: 2,
    mode: params.mode,
    bitDepth: params.bitDepth,
    strength: params.strength,
    stems: [],
  };

  const record: InternalJobRecord = {
    snapshot: initial,
    dirPath,
    createdAt: Date.now(),
    emitter: new EventEmitter(),
  };
  jobs.set(jobId, record);

  const emitUpdate = (patch: Partial<ServerJobSnapshot>) => {
    record.snapshot = { ...record.snapshot, ...patch };
    record.emitter.emit('update', record.snapshot);
  };

  void (async () => {
    const tStart = performance.now();
    try {
      // 1. Decode any audio/video container to 44.1 kHz stereo PCM via ffmpeg
      const safeUploadPath = assertConfinedPath(params.uploadedFilePath, UPLOAD_TEMP_DIR);
      const decoded = await extractStereoPcm44100(safeUploadPath);

      emitUpdate({
        duration: decoded.duration,
        sampleRate: decoded.sampleRate,
        channels: decoded.channels,
        stage: 'separating',
        stageLabel: 'Loading neural Vocal & Instrument/SFX models...',
        progress: 14,
      });

      // 2. Run optional Gemini acoustic profiling in parallel (non-blocking!)
      let aiPromise: Promise<TrackAiProfile | undefined> = Promise.resolve(undefined);
      if (params.aiProfiling && params.runAiProfile) {
        try {
          const previewB64 = encodeMonoPreviewWavBase64(
            decoded.left,
            decoded.right,
            decoded.sampleRate,
            4
          );
          aiPromise = params
            .runAiProfile(previewB64, params.originalName, decoded.duration, params.mode)
            .catch(() => undefined);
        } catch {
          aiPromise = Promise.resolve(undefined);
        }
      }

      // 3. Run REAL UVR5 MDX-Net deep neural vocal separation
      const neural = await separateAudioWithMdxNet(
        decoded.left,
        decoded.right,
        params.mode,
        params.strength,
        (ev) => {
          const pct = Math.min(90, 16 + ev.fraction * 74);
          emitUpdate({
            stage: 'separating',
            stageLabel: ev.stageLabel,
            progress: pct,
          });
        }
      );

      // 4. Encode lossless stereo WAV stems + waveform peaks
      emitUpdate({
        stage: 'encoding',
        stageLabel: 'Encoding lossless master WAV stems...',
        progress: 92,
      });

      const stemSummaries: ServerStemSummary[] = [];
      for (let i = 0; i < neural.stemOrder.length; i++) {
        const stemId = neural.stemOrder[i];
        const ch = neural.stems[stemId];
        const wavBuf = encodeStereoWav(ch.left, ch.right, decoded.sampleRate, params.bitDepth);
        const wavPath = assertConfinedPath(path.join(dirPath, `${stemId}.wav`), JOBS_TEMP_DIR);
        fs.writeFileSync(wavPath, Buffer.from(wavBuf));

        const { peaks, rmsDb } = computeWaveformStats(ch.left, ch.right, 220);

        stemSummaries.push({
          id: stemId,
          peaks,
          rmsDb,
          wavSizeBytes: wavBuf.byteLength,
          url: `/api/separate/${jobId}/stem/${stemId}`,
        });

        emitUpdate({
          stage: 'encoding',
          stageLabel: `Encoded ${i + 1} of ${neural.stemOrder.length} WAV stems...`,
          progress: 92 + ((i + 1) / neural.stemOrder.length) * 7,
        });
      }

      // Collect non-blocking Gemini profile if ready (wait at most 1.5s extra)
      const aiProfile = await Promise.race([
        aiPromise,
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1500)),
      ]);

      emitUpdate({
        stage: 'ready',
        stageLabel: 'Ready',
        progress: 100,
        modelName: neural.modelName,
        elapsedMs: performance.now() - tStart,
        aiProfile,
        stems: stemSummaries,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Neural separation failed.';
      emitUpdate({
        stage: 'error',
        stageLabel: 'Failed',
        errorMessage: msg,
      });
    } finally {
      // Immediately delete raw uploaded source file once decoded
      try {
        const safeUpload = assertConfinedPath(params.uploadedFilePath, UPLOAD_TEMP_DIR);
        if (fs.existsSync(safeUpload)) {
          fs.unlinkSync(safeUpload);
        }
      } catch {
        // ignore
      }
    }
  })();

  return initial;
}
