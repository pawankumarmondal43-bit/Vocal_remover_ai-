import React, { useState } from 'react';
import {
  Download,
  Play,
  RotateCcw,
  Trash2,
  Upload,
  Disc3,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Film,
} from 'lucide-react';
import { StudioConfig, TrackJob } from '../types/audio';
import { BatchSummary, formatDuration, formatFileSize } from '../utils/batchQueue';
import { filterSupportedMediaFiles } from '../utils/mediaFiles';
import { PWAInstallButton } from './PWAInstallButton';

interface BatchSidebarProps {
  jobs: TrackJob[];
  selectedJobId: string | null;
  config: StudioConfig;
  summary: BatchSummary;
  onConfigChange: (patch: Partial<StudioConfig>) => void;
  onSelectJob: (id: string) => void;
  onRemoveJob: (id: string) => void;
  onFilesDropped: (files: File[]) => void;
  onBrowseFiles: () => void;
  onLoadDemoBatch: () => void;
  onStartBatch: () => void;
  onProcessSingle: (id: string) => void;
  onDownloadTrackZip: (job: TrackJob) => void;
  onDownloadAllZip: () => void;
  onClearCompleted: () => void;
}

export function BatchSidebar({
  jobs,
  selectedJobId,
  config,
  summary,
  onConfigChange,
  onSelectJob,
  onRemoveJob,
  onFilesDropped,
  onBrowseFiles,
  onLoadDemoBatch,
  onStartBatch,
  onProcessSingle,
  onDownloadTrackZip,
  onDownloadAllZip,
  onClearCompleted,
}: BatchSidebarProps) {
  const [isDragging, setIsDragging] = useState(false);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const valid = filterSupportedMediaFiles(Array.from(e.dataTransfer.files)).map(
      (item) => item.file
    );
    if (valid.length > 0) {
      onFilesDropped(valid);
    }
  };

  const pendingCount = summary.queued + summary.error;

  return (
    <aside className="w-full lg:w-[376px] xl:w-[400px] shrink-0 border-b lg:border-b-0 lg:border-r glass-sidebar flex flex-col">
      {/* Compact Always-Ready Drag & Drop Zone */}
      <div className="p-4 border-b border-[#0B110E]/8">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            setIsDragging(false);
          }}
          onDrop={handleDrop}
          className={`rounded-2xl glass-inset p-3.5 transition-all ${
            isDragging ? 'ring-2 ring-emerald-600 bg-emerald-100/75' : 'hover:bg-white/75'
          }`}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold text-[#0B110E]">Drop audio or video</div>
              <div className="text-xs text-[#546A5E] truncate">
                MP3, WAV, MP4, MOV, WebM · Batch
              </div>
            </div>
            <button
              type="button"
              onClick={onBrowseFiles}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#0B110E] hover:bg-[#192620] text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
            >
              <Upload className="w-3.5 h-3.5 text-emerald-300" aria-hidden="true" />
              <span>Browse</span>
            </button>
          </div>
          {jobs.length === 0 && (
            <button
              type="button"
              onClick={onLoadDemoBatch}
              className="mt-2.5 w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-xl text-xs font-semibold text-emerald-800 hover:bg-emerald-500/10 transition-colors"
            >
              <Disc3 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Load 3 Demo Tracks</span>
            </button>
          )}
        </div>
      </div>

      {/* Studio Configuration Strip */}
      <div className="p-4 border-b border-[#0B110E]/8 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-[#384B41]">Output Stems</span>
          <span className="text-xs font-semibold text-[#0B110E]">Vocal · Instrument · SFX</span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-[#384B41]">Isolation</span>
          <div
            role="radiogroup"
            aria-label="Vocal isolation strength"
            className="inline-flex p-0.5 rounded-xl glass-tab"
          >
            {(
              [
                { id: 'strict', label: 'Strict Clean' },
                { id: 'balanced', label: 'Balanced' },
                { id: 'wide-vocal', label: 'Wide Vocal' },
              ] as const
            ).map((opt) => {
              const active = config.strength === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => onConfigChange({ strength: opt.id })}
                  className={`px-2 py-1 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'bg-[#0B110E] text-white shadow-xs'
                      : 'text-[#384B41] hover:text-[#0B110E]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-[#384B41]">Parallel Speed</span>
          <div
            role="radiogroup"
            aria-label="Parallel processing threads"
            className="inline-flex p-0.5 rounded-xl glass-tab"
          >
            {([2, 4] as const).map((threads) => {
              const active = config.concurrency === threads;
              return (
                <button
                  key={threads}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => onConfigChange({ concurrency: threads })}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'bg-[#0B110E] text-white shadow-xs'
                      : 'text-[#384B41] hover:text-[#0B110E]'
                  }`}
                >
                  {threads === 2 ? '2x Parallel' : '4x Turbo'}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-[#384B41]">Export Bit Depth</span>
          <div
            role="radiogroup"
            aria-label="WAV Bit Depth"
            className="inline-flex p-0.5 rounded-xl glass-tab"
          >
            {([16, 24] as const).map((bits) => {
              const active = config.bitDepth === bits;
              return (
                <button
                  key={bits}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => onConfigChange({ bitDepth: bits })}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'bg-[#0B110E] text-white shadow-xs'
                      : 'text-[#384B41] hover:text-[#0B110E]'
                  }`}
                >
                  {bits}-bit WAV
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 pt-1">
          <label
            htmlFor="ai-profiling-toggle"
            className="text-xs font-medium text-[#384B41] cursor-pointer"
          >
            AI Acoustic Profiling
          </label>
          <button
            id="ai-profiling-toggle"
            type="button"
            role="switch"
            aria-checked={config.aiProfiling}
            onClick={() => onConfigChange({ aiProfiling: !config.aiProfiling })}
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 ${
              config.aiProfiling ? 'bg-emerald-600' : 'bg-[#0B110E]/20'
            }`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform ${
                config.aiProfiling ? 'translate-x-4.5' : 'translate-x-1'
              }`}
            />
          </button>
        </div>
      </div>

      {/* Batch Queue Header & Master Progress */}
      <div className="px-4 py-3 border-b border-[#0B110E]/8 bg-white/18">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-semibold text-[#0B110E]">
            Batch Queue{' '}
            <span className="font-mono tabular-nums text-[#546A5E] font-normal">
              ({summary.ready}/{summary.total} ready)
            </span>
          </div>

          <div className="flex items-center gap-2">
            {summary.ready > 0 && (
              <button
                type="button"
                onClick={onClearCompleted}
                className="text-xs text-[#384B41] hover:text-[#0B110E] transition-colors whitespace-nowrap"
              >
                Clear done
              </button>
            )}
          </div>
        </div>

        {/* Live Aggregate Batch Progress Bar */}
        {summary.total > 0 && (summary.isProcessing || summary.ready > 0) && (
          <div className="mt-2.5">
            <div className="flex items-center justify-between text-[11px] text-[#384B41] mb-1">
              <span>
                {summary.isProcessing
                  ? `Separating ${summary.active} track${summary.active > 1 ? 's' : ''} in parallel`
                  : summary.ready === summary.total
                    ? 'All batch tracks ready'
                    : `${summary.ready} of ${summary.total} completed`}
              </span>
              <span className="font-mono tabular-nums font-semibold text-[#0B110E]">
                {summary.overallProgress}%
              </span>
            </div>
            <div className="h-1.5 w-full bg-[#0B110E]/10 rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full transition-[width] duration-150 ${
                  summary.ready === summary.total && summary.total > 0
                    ? 'bg-emerald-600'
                    : 'bg-[#0B110E]'
                }`}
                style={{ width: `${summary.overallProgress}%` }}
              />
            </div>
          </div>
        )}

        {/* Primary Batch Action Button */}
        {summary.total > 0 && (
          <div className="mt-3 flex items-center gap-2">
            {pendingCount > 0 ? (
              <button
                type="button"
                onClick={onStartBatch}
                disabled={summary.isProcessing}
                className="flex-1 inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl bg-[#0B110E] hover:bg-[#192620] disabled:opacity-60 text-white text-xs font-semibold whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
              >
                {summary.isProcessing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-300" aria-hidden="true" />
                    <span>Processing Batch...</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5 fill-current text-emerald-300" aria-hidden="true" />
                    <span>Separate Batch ({pendingCount})</span>
                  </>
                )}
              </button>
            ) : (
              summary.ready > 0 && (
                <button
                  type="button"
                  onClick={onDownloadAllZip}
                  className="flex-1 inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl glass-button text-[#0B110E] text-xs font-semibold whitespace-nowrap transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                  <span>Download All ({summary.ready}) .zip</span>
                </button>
              )
            )}
          </div>
        )}
      </div>

      {/* Scrollable Queue Rows */}
      <div
        className="flex-1 overflow-y-auto divide-y divide-[#0B110E]/6"
        data-testid="batch-queue-list"
      >
        {jobs.length === 0 ? (
          <div className="p-6 text-center text-xs text-[#546A5E]">
            No tracks queued yet. Drop audio files above or load the studio demo tracks.
          </div>
        ) : (
          jobs.map((job) => {
            const selected = job.id === selectedJobId;
            const isWorking =
              job.stage === 'decoding' ||
              job.stage === 'ai-profiling' ||
              job.stage === 'separating' ||
              job.stage === 'encoding';

            return (
              <div
                key={job.id}
                data-testid={`queue-item-${job.id}`}
                data-stage={job.stage}
                className={`px-4 py-3 transition-colors ${
                  selected ? 'bg-white/45 backdrop-blur-xs' : 'hover:bg-white/25'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectJob(job.id)}
                    className="flex-1 min-w-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 rounded"
                  >
                    <div className="flex items-center gap-1.5">
                      {job.stage === 'ready' && (
                        <CheckCircle2
                          className="w-3.5 h-3.5 text-emerald-700 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      {job.stage === 'error' && (
                        <AlertCircle
                          className="w-3.5 h-3.5 text-red-600 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      {isWorking && (
                        <Loader2
                          className="w-3.5 h-3.5 text-emerald-700 animate-spin shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      {job.mediaType === 'video' && (
                        <Film className="w-3.5 h-3.5 text-[#384B41] shrink-0" aria-hidden="true" />
                      )}
                      <span className="text-sm font-semibold text-[#0B110E] truncate">
                        {job.name}
                      </span>
                    </div>

                    <div className="mt-1 text-[11px] text-[#546A5E] flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      {job.mediaType === 'video' && (
                        <>
                          <span className="text-[#0B110E] font-medium">Video</span>
                          <span aria-hidden="true">·</span>
                        </>
                      )}
                      <span className="font-mono tabular-nums">
                        {job.duration > 0
                          ? formatDuration(job.duration)
                          : formatFileSize(job.fileSize)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>3 Stems</span>
                      {job.aiProfile ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {job.aiProfile.estimatedBpm} BPM
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{job.aiProfile.musicalKey}</span>
                        </>
                      ) : !isWorking ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span
                            className={
                              job.stage === 'ready'
                                ? 'text-emerald-700 font-medium'
                                : job.stage === 'error'
                                  ? 'text-red-600 font-medium'
                                  : 'text-[#384B41]'
                            }
                          >
                            {job.stageLabel}
                          </span>
                        </>
                      ) : null}
                    </div>
                  </button>

                  {/* Row Actions */}
                  <div className="flex items-center gap-1 shrink-0">
                    {job.stage === 'ready' && (
                      <button
                        type="button"
                        onClick={() => onDownloadTrackZip(job)}
                        aria-label={`Download all stems ZIP for ${job.name}`}
                        title="Download stems ZIP"
                        className="p-1.5 rounded-lg text-[#384B41] hover:text-[#0B110E] hover:bg-white/80 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}

                    {(job.stage === 'queued' || job.stage === 'error') && (
                      <button
                        type="button"
                        onClick={() => onProcessSingle(job.id)}
                        aria-label={`Separate ${job.name}`}
                        title={job.stage === 'error' ? 'Retry separation' : 'Separate track'}
                        className="p-1.5 rounded-lg text-emerald-800 hover:text-[#0B110E] hover:bg-emerald-500/15 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
                      >
                        {job.stage === 'error' ? (
                          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onRemoveJob(job.id)}
                      disabled={isWorking}
                      aria-label={`Remove ${job.name}`}
                      title="Remove track"
                      className="p-1.5 rounded-lg text-[#546A5E] hover:text-red-600 hover:bg-white/80 disabled:opacity-30 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {/* Live Per-Track Real-Time Progress Bar */}
                {isWorking && (
                  <div className="mt-2.5">
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <span className="text-emerald-800 font-medium">{job.stageLabel}</span>
                      <span className="font-mono tabular-nums font-semibold text-[#0B110E]">
                        {Math.round(job.progress)}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full bg-[#0B110E]/10 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#0B110E] rounded-full transition-[width] duration-100"
                        style={{ width: `${Math.max(3, Math.round(job.progress))}%` }}
                      />
                    </div>
                  </div>
                )}

                {job.stage === 'error' && job.errorMessage && (
                  <p className="mt-1.5 text-[11px] text-red-700 leading-snug">{job.errorMessage}</p>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Bottom Install App Action */}
      <div className="p-3.5 border-t border-[#0B110E]/8 bg-white/15">
        <PWAInstallButton compact />
      </div>
    </aside>
  );
}
