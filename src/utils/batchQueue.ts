import { StemId, StemMixerState, TrackJob } from '../types/audio';

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatTimePrecise(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.0';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const tenths = Math.floor((seconds - Math.floor(seconds)) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function volumeToDbLabel(volume: number): string {
  if (volume <= 0.001) return '-∞ dB';
  const db = 20 * Math.log10(volume);
  const sign = db > 0.05 ? '+' : '';
  return `${sign}${db.toFixed(1)} dB`;
}

export function sanitizeFilename(name: string): string {
  const withoutExt = name.replace(/\.[^/.]+$/, '');
  return (
    withoutExt
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64) || 'track'
  );
}

export function createInitialMixer(stemIds: StemId[]): Record<string, StemMixerState> {
  const mixer: Record<string, StemMixerState> = {};
  for (const id of stemIds) {
    mixer[id] = { volume: 1, muted: false, solo: false };
  }
  return mixer;
}

/**
 * Computes effective gain for a stem given all stems' solo/mute/volume states.
 */
export function computeEffectiveStemGain(
  stemId: string,
  mixer: Record<string, StemMixerState>
): number {
  const state = mixer[stemId];
  if (!state) return 1;
  const anySolo = Object.values(mixer).some((s) => s.solo);
  if (anySolo) {
    return state.solo && !state.muted ? state.volume : 0;
  }
  return state.muted ? 0 : state.volume;
}

export type MixPresetId = 'full' | 'vocal-only' | 'instrument-only' | 'sfx-only' | 'no-vocal';

export function applyMixPreset(
  preset: MixPresetId,
  stemIds: StemId[]
): Record<string, StemMixerState> {
  const next: Record<string, StemMixerState> = {};
  for (const id of stemIds) {
    if (preset === 'full') {
      next[id] = { volume: 1, muted: false, solo: false };
    } else if (preset === 'vocal-only') {
      next[id] = { volume: 1, muted: id !== 'vocals', solo: false };
    } else if (preset === 'instrument-only') {
      next[id] = { volume: 1, muted: id !== 'instrument', solo: false };
    } else if (preset === 'sfx-only') {
      next[id] = { volume: 1, muted: id !== 'sfx', solo: false };
    } else if (preset === 'no-vocal') {
      next[id] = { volume: 1, muted: id === 'vocals', solo: false };
    }
  }
  return next;
}

export interface BatchSummary {
  total: number;
  queued: number;
  active: number;
  ready: number;
  error: number;
  overallProgress: number; // 0..100
  isProcessing: boolean;
}

export function computeBatchSummary(jobs: TrackJob[]): BatchSummary {
  const total = jobs.length;
  if (total === 0) {
    return {
      total: 0,
      queued: 0,
      active: 0,
      ready: 0,
      error: 0,
      overallProgress: 0,
      isProcessing: false,
    };
  }

  let queued = 0;
  let active = 0;
  let ready = 0;
  let error = 0;
  let progressSum = 0;

  for (const job of jobs) {
    if (job.stage === 'queued') queued++;
    else if (job.stage === 'ready') ready++;
    else if (job.stage === 'error') error++;
    else active++;

    progressSum += job.stage === 'ready' ? 100 : Math.max(0, Math.min(100, job.progress));
  }

  return {
    total,
    queued,
    active,
    ready,
    error,
    overallProgress: Math.round(progressSum / total),
    isProcessing: active > 0,
  };
}
