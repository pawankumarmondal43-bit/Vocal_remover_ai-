export type StemMode = '3-stem';

export type StemId = 'vocals' | 'instrument' | 'sfx';

export type ExportBitDepth = 16 | 24;

export type ProcessingStage =
  | 'queued'
  | 'decoding'
  | 'ai-profiling'
  | 'separating'
  | 'encoding'
  | 'ready'
  | 'error';

export type SeparationStrength = 'strict' | 'balanced' | 'wide-vocal';

export interface SeparationParams {
  vocalLowHz: number;
  vocalHighHz: number;
  midSideWeight: number;
  bassCutoffHz: number;
  percussiveSensitivity: number;
  harmonicSmoothness: number;
  strength?: SeparationStrength;
}

export interface TrackAiProfile {
  genre: string;
  estimatedBpm: number;
  musicalKey: string;
  vocalPresence: 'lead_center' | 'wide_harmony' | 'instrumental_only' | 'spoken';
  mixNotes: string;
  recommendedConfig: SeparationParams;
  source: 'gemini' | 'dsp-default';
}

export interface StemMeta {
  id: StemId;
  label: string;
  subtitle: string;
  color: string;
  peaks: number[];
  rmsDb: number;
  wavBlobUrl?: string;
  wavSizeBytes?: number;
  leftChannel?: Float32Array;
  rightChannel?: Float32Array;
}

export interface StemMixerState {
  volume: number; // 0 to 1.5 (1.0 = 0dB)
  muted: boolean;
  solo: boolean;
}

export interface TrackJob {
  id: string;
  name: string;
  mediaType: 'audio' | 'video';
  videoUrl?: string;
  fileSize: number;
  file?: File;
  isDemo?: boolean;
  demoId?: string;
  duration: number;
  sampleRate: number;
  channels: number;
  mode: StemMode;
  bitDepth: ExportBitDepth;
  stage: ProcessingStage;
  stageLabel: string;
  progress: number; // 0 to 100
  speedFactor?: number;
  startedAt?: number;
  completedAt?: number;
  errorMessage?: string;
  aiProfile?: TrackAiProfile;
  stems: StemMeta[];
  mixer: Record<string, StemMixerState>;
}

export interface StudioConfig {
  mode: StemMode;
  strength: SeparationStrength;
  concurrency: 2 | 4;
  bitDepth: ExportBitDepth;
  aiProfiling: boolean;
}

export const DEFAULT_SEPARATION_PARAMS: SeparationParams = {
  vocalLowHz: 175,
  vocalHighHz: 7600,
  midSideWeight: 0.88,
  bassCutoffHz: 185,
  percussiveSensitivity: 0.62,
  harmonicSmoothness: 0.56,
  strength: 'strict',
};

export const STEM_DEFINITIONS: Record<
  StemId,
  { label: string; subtitle: string; color: string }
> = {
  vocals: {
    label: 'Vocal',
    subtitle: 'Isolated voice, lead & dialogue',
    color: '#0F766E',
  },
  instrument: {
    label: 'Instrument',
    subtitle: 'Music, chords, bass & backing score',
    color: '#15803D',
  },
  sfx: {
    label: 'SFX',
    subtitle: 'Sound effects, foley, impacts & ambience',
    color: '#0F1713',
  },
};

export function getStemIdsForMode(_mode?: StemMode): StemId[] {
  return ['vocals', 'instrument', 'sfx'];
}
