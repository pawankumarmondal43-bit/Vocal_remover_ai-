import { CheckCircle2, Loader2, Play, RotateCcw, AlertCircle } from 'lucide-react';
import { STEM_DEFINITIONS, TrackJob, getStemIdsForMode } from '../types/audio';
import { formatDuration, formatFileSize } from '../utils/batchQueue';

interface ProcessingPipelineViewProps {
  job: TrackJob;
  concurrency: 2 | 4;
  aiProfilingEnabled: boolean;
  onStartTrack: (id: string) => void;
}

const STAGES = [
  { id: 'decoding', index: '01.', label: 'Media Decoding & 44.1 kHz Stereo Extraction', threshold: 14 },
  { id: 'ai-profiling', index: '02.', label: 'AI Acoustic Profiling (Parallel)', threshold: 20 },
  { id: 'separating', index: '03.', label: 'Neural AI Vocal, Instrument & SFX Isolation', threshold: 91 },
  { id: 'encoding', index: '04.', label: 'Lossless Master WAV Stem Rendering', threshold: 100 },
] as const;

export function ProcessingPipelineView({
  job,
  concurrency,
  aiProfilingEnabled,
  onStartTrack,
}: ProcessingPipelineViewProps) {
  const isWorking =
    job.stage === 'decoding' ||
    job.stage === 'ai-profiling' ||
    job.stage === 'separating' ||
    job.stage === 'encoding';

  const targetStems = getStemIdsForMode(job.mode);

  return (
    <div className="flex-1 flex flex-col justify-center p-6 lg:p-10 max-w-3xl mx-auto w-full">
      <div className="rounded-3xl glass-panel p-6 sm:p-8">
        <div className="border-b border-[#0B110E]/10 pb-5 mb-6">
          <h2 className="text-2xl font-semibold text-[#0B110E] truncate">{job.name}</h2>
          <div className="mt-1.5 text-xs text-[#384B41] flex flex-wrap items-center gap-x-2 gap-y-1">
            {job.mediaType === 'video' && (
              <>
                <span className="text-[#0B110E] font-medium">Video Audio Track</span>
                <span aria-hidden="true">·</span>
              </>
            )}
            <span className="font-mono tabular-nums">
              {job.duration > 0 ? formatDuration(job.duration) : formatFileSize(job.fileSize)}
            </span>
            <span aria-hidden="true">·</span>
            <span>3-Stem Isolation (Vocal · Instrument · SFX)</span>
            <span aria-hidden="true">·</span>
            <span>{job.bitDepth}-bit PCM WAV</span>
            <span aria-hidden="true">·</span>
            <span>{concurrency}x Parallel Workers</span>
          </div>
        </div>

        {/* Live Progress Bar */}
        <div className="mb-8">
          <div className="flex items-baseline justify-between mb-2">
            <span className="text-sm font-medium text-[#0B110E]">
              {job.stage === 'queued'
                ? 'Ready in batch queue'
                : job.stage === 'error'
                  ? 'Separation interrupted'
                  : job.stageLabel}
            </span>
            <span className="text-lg font-mono font-semibold tabular-nums text-emerald-800">
              {Math.round(job.progress)}%
            </span>
          </div>
          <div className="h-2.5 w-full bg-[#0B110E]/10 rounded-full overflow-hidden">
            <div
              className={`h-full rounded-full transition-[width] duration-150 ${
                job.stage === 'error' ? 'bg-red-600' : 'bg-[#0B110E]'
              }`}
              style={{ width: `${Math.round(job.progress)}%` }}
            />
          </div>
        </div>

        {/* 4-Stage Pipeline Readout */}
        <div className="divide-y divide-[#0B110E]/8 border-y border-[#0B110E]/10 mb-8">
          {STAGES.map((s) => {
            const skipped = s.id === 'ai-profiling' && !aiProfilingEnabled;
            const active = job.stage === s.id;
            const done =
              !skipped &&
              (job.stage === 'ready' ||
                (isWorking && job.progress >= s.threshold) ||
                (job.stage === 'separating' && (s.id === 'decoding' || s.id === 'ai-profiling')) ||
                (job.stage === 'encoding' && s.id !== 'encoding'));

            return (
              <div key={s.id} className="py-3.5 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="text-xs font-mono tabular-nums text-[#546A5E] w-6 shrink-0">
                    {s.index}
                  </span>
                  <span
                    className={`text-sm truncate ${
                      active
                        ? 'text-[#0B110E] font-semibold'
                        : done
                          ? 'text-[#203229]'
                          : 'text-[#546A5E]'
                    }`}
                  >
                    {s.label}
                  </span>
                </div>

                <div className="flex items-center gap-2 text-xs shrink-0">
                  {skipped ? (
                    <span className="text-[#546A5E]">Skipped</span>
                  ) : active ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-800 font-semibold">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      Running
                    </span>
                  ) : done ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Done
                    </span>
                  ) : (
                    <span className="text-[#546A5E]">Pending</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Target Output Stems Summary */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="text-xs text-[#384B41]">
            <span className="text-[#546A5E] mr-2">Output stems:</span>
            {targetStems.map((id, idx) => (
              <span key={id} className="text-[#0B110E] font-medium">
                {idx > 0 ? ' · ' : ''}
                {STEM_DEFINITIONS[id].label}
              </span>
            ))}
          </div>

          {(job.stage === 'queued' || job.stage === 'error') && (
            <button
              type="button"
              onClick={() => onStartTrack(job.id)}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#0B110E] hover:bg-[#192620] text-white text-sm font-semibold whitespace-nowrap shrink-0 shadow-[0_8px_18px_-6px_rgba(11,17,14,0.4)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
            >
              {job.stage === 'error' ? (
                <>
                  <RotateCcw className="w-4 h-4 text-emerald-300" aria-hidden="true" />
                  <span>Retry Separation</span>
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 fill-current text-emerald-300" aria-hidden="true" />
                  <span>Separate Track Now</span>
                </>
              )}
            </button>
          )}
        </div>

        {job.stage === 'error' && job.errorMessage && (
          <div
            role="alert"
            className="mt-6 p-3.5 rounded-2xl bg-red-50/90 border border-red-200 flex items-start gap-2.5 text-xs text-red-800"
          >
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{job.errorMessage}</span>
          </div>
        )}
      </div>
    </div>
  );
}
