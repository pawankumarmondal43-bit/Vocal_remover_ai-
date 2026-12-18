import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_SEPARATION_PARAMS,
  StemId,
  StudioConfig,
  TrackAiProfile,
  TrackJob,
  getStemIdsForMode,
} from './types/audio';
import { DEMO_TRACKS } from './audio/demoTracks';
import {
  downloadAllBatchZip,
  downloadTrackStemsZip,
  exportCustomMixWav,
  runNeuralServerSeparation,
} from './audio/batchRunner';
import {
  MixPresetId,
  applyMixPreset,
  computeBatchSummary,
  createInitialMixer,
} from './utils/batchQueue';
import { SUPPORTED_MEDIA_ACCEPT, detectMediaKind } from './utils/mediaFiles';
import { useStemAudioPlayer } from './hooks/useStemAudioPlayer';
import { StudioView, TopBar } from './components/TopBar';
import { EmptyDropHero } from './components/EmptyDropHero';
import { BatchSidebar } from './components/BatchSidebar';
import { StemMixerStudio } from './components/StemMixerStudio';
import { ProcessingPipelineView } from './components/ProcessingPipelineView';
import { ExportCenterView } from './components/ExportCenterView';
import { OfflineIndicator } from './components/PWAInstallButton';

const CONFIG_STORAGE_KEY = 'stemforge_studio_config_v1';

function loadSavedConfig(): StudioConfig {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        mode: '3-stem',
        strength: ['strict', 'balanced', 'wide-vocal'].includes(parsed.strength)
          ? parsed.strength
          : 'strict',
        concurrency: parsed.concurrency === 2 ? 2 : 4,
        bitDepth: parsed.bitDepth === 24 ? 24 : 16,
        aiProfiling: typeof parsed.aiProfiling === 'boolean' ? parsed.aiProfiling : true,
      };
    }
  } catch {
    // ignore storage failures
  }
  return {
    mode: '3-stem',
    strength: 'strict',
    concurrency: 4,
    bitDepth: 16,
    aiProfiling: true,
  };
}

let jobSeq = 1;

export default function App() {
  const [activeView, setActiveView] = useState<StudioView>('workspace');
  const [config, setConfig] = useState<StudioConfig>(loadSavedConfig);
  const [jobs, setJobs] = useState<TrackJob[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [activePresets, setActivePresets] = useState<Record<string, MixPresetId | null>>({});
  const [notice, setNotice] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeWorkersRef = useRef<Set<string>>(new Set());
  const jobsRef = useRef<TrackJob[]>(jobs);
  const configRef = useRef<StudioConfig>(config);

  jobsRef.current = jobs;
  configRef.current = config;

  useEffect(() => {
    try {
      localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config));
    } catch {
      // ignore
    }
  }, [config]);

  // Revoke object URLs on unmount
  useEffect(() => {
    return () => {
      jobsRef.current.forEach((j) => {
        if (j.videoUrl) URL.revokeObjectURL(j.videoUrl);
        j.stems.forEach((s) => {
          if (s.wavBlobUrl) URL.revokeObjectURL(s.wavBlobUrl);
        });
      });
    };
  }, []);

  const selectedJob = useMemo(
    () => jobs.find((j) => j.id === selectedJobId) ?? jobs[0] ?? null,
    [jobs, selectedJobId]
  );

  const summary = useMemo(() => computeBatchSummary(jobs), [jobs]);

  const player = useStemAudioPlayer(
    selectedJob?.stage === 'ready' ? selectedJob : null,
    selectedJob?.mixer ?? {}
  );

  // Spacebar toggles play/pause when a ready track is focused
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'BUTTON' || tag === 'SELECT') return;
      if (selectedJob?.stage === 'ready') {
        e.preventDefault();
        player.togglePlay();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedJob?.stage, player.togglePlay]);

  const updateJob = useCallback((id: string, updater: (prev: TrackJob) => TrackJob) => {
    setJobs((prev) => prev.map((j) => (j.id === id ? updater(j) : j)));
  }, []);

  const processSingleJobRef = useRef<
    ((jobId: string, overrideMode?: StudioConfig['mode']) => Promise<void>) | null
  >(null);

  const handleConfigChange = useCallback(
    (patch: Partial<StudioConfig>) => {
      setConfig((prev) => {
        const next = { ...prev, ...patch };
        configRef.current = next;
        // Also update queued (not-yet-started) jobs so mode/bitDepth changes apply immediately
        if (patch.mode || patch.bitDepth) {
          setJobs((prevJobs) =>
            prevJobs.map((j) =>
              j.stage === 'queued'
                ? {
                    ...j,
                    mode: next.mode,
                    bitDepth: next.bitDepth,
                  }
                : j
            )
          );
        }
        return next;
      });

      if (patch.strength && activeWorkersRef.current.size === 0) {
        const curr =
          jobsRef.current.find((j) => j.id === selectedJobId) ?? jobsRef.current[0] ?? null;
        if (curr && curr.stage === 'ready') {
          player.stop();
          processSingleJobRef.current?.(curr.id, curr.mode);
        }
      }
    },
    [selectedJobId, player]
  );

  const enqueueFiles = useCallback((files: File[]) => {
    if (files.length === 0) return;
    const supported = files
      .map((file) => ({ file, kind: detectMediaKind(file) }))
      .filter((x): x is { file: File; kind: 'audio' | 'video' } => x.kind !== null);

    if (supported.length === 0) {
      setNotice('Please select supported audio or video files (MP3, WAV, FLAC, M4A, MP4, MOV, WebM, MKV).');
      return;
    }

    const newJobs: TrackJob[] = supported.map(({ file, kind }) => {
      const id = `track-${Date.now()}-${jobSeq++}`;
      return {
        id,
        name: file.name,
        mediaType: kind,
        videoUrl: kind === 'video' ? URL.createObjectURL(file) : undefined,
        fileSize: file.size,
        file,
        duration: 0,
        sampleRate: 44100,
        channels: 2,
        mode: configRef.current.mode,
        bitDepth: configRef.current.bitDepth,
        stage: 'queued',
        stageLabel: 'Queued',
        progress: 0,
        stems: [],
        mixer: createInitialMixer(getStemIdsForMode(configRef.current.mode)),
      };
    });

    setJobs((prev) => [...prev, ...newJobs]);
    setSelectedJobId((curr) => curr ?? newJobs[0].id);
    setActiveView('workspace');
    setNotice(null);
  }, []);

  const handleLoadDemoBatch = useCallback(() => {
    const newJobs: TrackJob[] = DEMO_TRACKS.map((spec) => {
      const id = `demo-${Date.now()}-${jobSeq++}`;
      return {
        id,
        name: spec.name,
        mediaType: 'audio',
        fileSize: spec.durationSec * 44100 * 4,
        isDemo: true,
        demoId: spec.id,
        duration: spec.durationSec,
        sampleRate: 44100,
        channels: 2,
        mode: configRef.current.mode,
        bitDepth: configRef.current.bitDepth,
        stage: 'queued',
        stageLabel: 'Queued',
        progress: 0,
        stems: [],
        mixer: createInitialMixer(getStemIdsForMode(configRef.current.mode)),
      };
    });

    setJobs((prev) => [...prev, ...newJobs]);
    setSelectedJobId(newJobs[0].id);
    setActiveView('workspace');
    setNotice(null);
  }, []);

  const processSingleJob = useCallback(
    async (jobId: string, overrideMode?: StudioConfig['mode']) => {
      const target = jobsRef.current.find((j) => j.id === jobId);
      if (!target || activeWorkersRef.current.has(jobId)) return;

      activeWorkersRef.current.add(jobId);
      const startedAt = performance.now();
      const jobMode = overrideMode ?? target.mode;
      const jobBitDepth = target.bitDepth;
      const useAi = configRef.current.aiProfiling;

      // Revoke old blobs if retrying or re-separating
      target.stems.forEach((s) => {
        if (s.wavBlobUrl) URL.revokeObjectURL(s.wavBlobUrl);
      });

      updateJob(jobId, (j) => ({
        ...j,
        mode: jobMode,
        stage: 'decoding',
        stageLabel:
          j.mediaType === 'video' ? 'Extracting audio from video...' : 'Decoding audio...',
        progress: 6,
        errorMessage: undefined,
        startedAt,
      }));

      try {
        const activeStrength = configRef.current.strength;
        const result = await runNeuralServerSeparation(
          target,
          jobMode,
          jobBitDepth,
          activeStrength,
          useAi && !target.aiProfile,
          (ev) => {
            updateJob(jobId, (j) => ({
              ...j,
              duration: ev.duration ?? j.duration,
              sampleRate: ev.sampleRate ?? j.sampleRate,
              channels: ev.channels ?? j.channels,
              stage: ev.stage,
              stageLabel: ev.stageLabel,
              progress: Math.min(99, ev.progress),
            }));
          }
        );

        let aiProfile: TrackAiProfile | undefined = result.aiProfile ?? target.aiProfile;
        if (!aiProfile) {
          const demoSpec = target.demoId
            ? DEMO_TRACKS.find((d) => d.id === target.demoId)
            : undefined;
          aiProfile = {
            genre: demoSpec?.genre ?? 'Studio Mix',
            estimatedBpm: demoSpec?.bpm ?? 120,
            musicalKey: demoSpec?.key ?? 'A Minor',
            vocalPresence: 'lead_center',
            mixNotes:
              'Separated into Vocal, Instrument, and SFX using MDX-Net neural vocal isolation and BandIt v2 neural Music/SFX separation.',
            recommendedConfig: { ...DEFAULT_SEPARATION_PARAMS, strength: activeStrength },
            source: 'dsp-default',
          };
        }

        const elapsedSec = Math.max(0.05, result.elapsedMs / 1000);
        const speedFactor = result.duration / elapsedSec;
        const stemIds = result.stems.map((s) => s.id);

        updateJob(jobId, (j) => ({
          ...j,
          duration: result.duration,
          sampleRate: result.sampleRate,
          channels: result.channels,
          aiProfile,
          stage: 'ready',
          stageLabel: 'Ready',
          progress: 100,
          speedFactor,
          completedAt: performance.now(),
          stems: result.stems,
          mixer: createInitialMixer(stemIds),
        }));

        setActivePresets((prev) => ({ ...prev, [jobId]: 'full' }));
      } catch (err) {
        updateJob(jobId, (j) => ({
          ...j,
          stage: 'error',
          stageLabel: 'Failed',
          errorMessage:
            err instanceof Error
              ? err.message
              : 'Could not decode or separate this audio/video file.',
        }));
      } finally {
        activeWorkersRef.current.delete(jobId);
      }
    },
    [updateJob]
  );

  processSingleJobRef.current = processSingleJob;

  // Parallel Batch Scheduler: dispatches up to `config.concurrency` tracks simultaneously!
  const handleStartBatch = useCallback(async () => {
    const queueIds = jobsRef.current
      .filter((j) => j.stage === 'queued' || j.stage === 'error')
      .map((j) => j.id);

    if (queueIds.length === 0) return;

    let cursor = 0;
    const limit = Math.min(configRef.current.concurrency, queueIds.length);

    const runLane = async () => {
      while (cursor < queueIds.length) {
        const nextId = queueIds[cursor++];
        await processSingleJob(nextId);
      }
    };

    const lanes: Promise<void>[] = [];
    for (let i = 0; i < limit; i++) {
      lanes.push(runLane());
    }
    await Promise.all(lanes);
  }, [processSingleJob]);

  const handleRemoveJob = useCallback((id: string) => {
    setJobs((prev) => {
      const target = prev.find((j) => j.id === id);
      if (target?.videoUrl) URL.revokeObjectURL(target.videoUrl);
      target?.stems.forEach((s) => {
        if (s.wavBlobUrl) URL.revokeObjectURL(s.wavBlobUrl);
      });
      const remaining = prev.filter((j) => j.id !== id);
      setSelectedJobId((curr) => (curr === id ? remaining[0]?.id ?? null : curr));
      return remaining;
    });
  }, []);

  const handleClearCompleted = useCallback(() => {
    setJobs((prev) => {
      prev
        .filter((j) => j.stage === 'ready')
        .forEach((j) => {
          if (j.videoUrl) URL.revokeObjectURL(j.videoUrl);
          j.stems.forEach((s) => {
            if (s.wavBlobUrl) URL.revokeObjectURL(s.wavBlobUrl);
          });
        });
      const remaining = prev.filter((j) => j.stage !== 'ready');
      setSelectedJobId((curr) =>
        remaining.some((r) => r.id === curr) ? curr : remaining[0]?.id ?? null
      );
      return remaining;
    });
  }, []);

  const handleToggleSolo = useCallback(
    (stemId: StemId) => {
      if (!selectedJob) return;
      updateJob(selectedJob.id, (j) => {
        const curr = j.mixer[stemId] ?? { volume: 1, muted: false, solo: false };
        return {
          ...j,
          mixer: {
            ...j.mixer,
            [stemId]: { ...curr, solo: !curr.solo },
          },
        };
      });
      setActivePresets((prev) => ({ ...prev, [selectedJob.id]: null }));
    },
    [selectedJob, updateJob]
  );

  const handleToggleMute = useCallback(
    (stemId: StemId) => {
      if (!selectedJob) return;
      updateJob(selectedJob.id, (j) => {
        const curr = j.mixer[stemId] ?? { volume: 1, muted: false, solo: false };
        return {
          ...j,
          mixer: {
            ...j.mixer,
            [stemId]: { ...curr, muted: !curr.muted },
          },
        };
      });
      setActivePresets((prev) => ({ ...prev, [selectedJob.id]: null }));
    },
    [selectedJob, updateJob]
  );

  const handleVolumeChange = useCallback(
    (stemId: StemId, volume: number) => {
      if (!selectedJob) return;
      updateJob(selectedJob.id, (j) => {
        const curr = j.mixer[stemId] ?? { volume: 1, muted: false, solo: false };
        return {
          ...j,
          mixer: {
            ...j.mixer,
            [stemId]: { ...curr, volume },
          },
        };
      });
      setActivePresets((prev) => ({ ...prev, [selectedJob.id]: null }));
    },
    [selectedJob, updateJob]
  );

  const handleApplyPreset = useCallback(
    (preset: MixPresetId) => {
      if (!selectedJob) return;
      const stemIds = selectedJob.stems.map((s) => s.id);
      updateJob(selectedJob.id, (j) => ({
        ...j,
        mixer: applyMixPreset(preset, stemIds),
      }));
      setActivePresets((prev) => ({ ...prev, [selectedJob.id]: preset }));
    },
    [selectedJob, updateJob]
  );

  const handleResetMixer = useCallback(() => {
    if (!selectedJob) return;
    const stemIds = selectedJob.stems.map((s) => s.id);
    updateJob(selectedJob.id, (j) => ({
      ...j,
      mixer: createInitialMixer(stemIds),
    }));
    setActivePresets((prev) => ({ ...prev, [selectedJob.id]: 'full' }));
  }, [selectedJob, updateJob]);

  const handleBrowseFiles = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (files.length > 0) {
      enqueueFiles(files);
    }
    e.target.value = '';
  };

  return (
    <div className="min-h-screen flex flex-col liquid-canvas text-[#0B110E]">
      {/* Bespoke Liquid-Mint Crystal Backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      >
        <img
          src="/src/assets/images/liquid_mint_backdrop_1797427314857.jpg"
          alt=""
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover opacity-90 saturate-125"
        />
        <div className="absolute inset-0 bg-gradient-to-br from-[#F2FCF6]/22 via-transparent to-[#D7F4E4]/28" />
      </div>

      {/* Hidden Multi-File Audio & Video Picker */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={SUPPORTED_MEDIA_ACCEPT}
        onChange={handleFileInputChange}
        className="sr-only"
        aria-label="Upload audio or video files"
      />

      {/* Top Navigation Bar */}
      <TopBar
        activeView={activeView}
        onSelectView={setActiveView}
        onTriggerUpload={handleBrowseFiles}
      />

      {/* Mobile Compact View Tabs (non-sticky so mobile sticky height stays strictly 56px < 15%) */}
      <div className="relative z-10 md:hidden px-3 pt-2.5 pb-1">
        <div className="flex items-center gap-1 p-1 rounded-2xl glass-tab">
          {(
            [
              { id: 'workspace', label: 'Studio Mixer' },
              { id: 'queue', label: `Queue (${jobs.length})` },
              { id: 'exports', label: `Exports (${summary.ready})` },
            ] as const
          ).map((tab) => {
            const active = activeView === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveView(tab.id)}
                className={`flex-1 py-1.5 text-xs font-semibold text-center rounded-xl transition-all whitespace-nowrap ${
                  active
                    ? 'bg-[#0B110E] text-white shadow-xs'
                    : 'text-[#182B21] hover:text-[#0B110E]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Transparent Non-Blocking Status Banner */}
      {notice && (
        <div
          role="status"
          className="relative z-10 px-4 lg:px-6 py-2 bg-white/80 backdrop-blur-md border-b border-white flex items-center justify-between gap-4 text-xs text-[#0B110E]"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-[#384B41] hover:text-[#0B110E] font-medium whitespace-nowrap shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Studio Canvas */}
      <main className="relative z-10 flex-1 flex flex-col lg:flex-row min-h-0">
        {activeView === 'exports' ? (
          <ExportCenterView
            jobs={jobs}
            onDownloadTrackZip={downloadTrackStemsZip}
            onDownloadAllZip={() => downloadAllBatchZip(jobs)}
            onSelectTrackInMixer={(id) => {
              setSelectedJobId(id);
              setActiveView('workspace');
            }}
            onLoadDemoBatch={handleLoadDemoBatch}
          />
        ) : jobs.length === 0 ? (
          <EmptyDropHero
            onFilesDropped={enqueueFiles}
            onBrowseFiles={handleBrowseFiles}
            onLoadDemoBatch={handleLoadDemoBatch}
          />
        ) : (
          <>
            {/* Left Batch Queue & Settings Rail */}
            <div
              className={`${
                activeView === 'queue' ? 'flex w-full lg:w-auto' : 'hidden lg:flex'
              } flex-col lg:max-h-[calc(100vh-3.5rem)]`}
            >
              <BatchSidebar
                jobs={jobs}
                selectedJobId={selectedJob?.id ?? null}
                config={config}
                summary={summary}
                onConfigChange={handleConfigChange}
                onSelectJob={(id) => {
                  setSelectedJobId(id);
                  setActiveView('workspace');
                }}
                onRemoveJob={handleRemoveJob}
                onFilesDropped={enqueueFiles}
                onBrowseFiles={handleBrowseFiles}
                onLoadDemoBatch={handleLoadDemoBatch}
                onStartBatch={handleStartBatch}
                onProcessSingle={processSingleJob}
                onDownloadTrackZip={downloadTrackStemsZip}
                onDownloadAllZip={() => downloadAllBatchZip(jobs)}
                onClearCompleted={handleClearCompleted}
              />
            </div>

            {/* Right Main Viewport: Stem Mixer Studio or Live Separation Pipeline */}
            <div
              className={`${
                activeView === 'queue' ? 'hidden lg:flex' : 'flex'
              } flex-1 flex-col min-w-0 lg:max-h-[calc(100vh-3.5rem)] overflow-hidden`}
            >
              {selectedJob?.stage === 'ready' ? (
                <StemMixerStudio
                  job={selectedJob}
                  player={player}
                  activePreset={activePresets[selectedJob.id] ?? null}
                  onToggleSolo={handleToggleSolo}
                  onToggleMute={handleToggleMute}
                  onVolumeChange={handleVolumeChange}
                  onApplyPreset={handleApplyPreset}
                  onResetMixer={handleResetMixer}
                  onDownloadTrackZip={() => downloadTrackStemsZip(selectedJob)}
                  onExportCustomMix={() => exportCustomMixWav(selectedJob)}
                />
              ) : selectedJob ? (
                <ProcessingPipelineView
                  job={selectedJob}
                  concurrency={config.concurrency}
                  aiProfilingEnabled={config.aiProfiling}
                  onStartTrack={processSingleJob}
                />
              ) : null}
            </div>
          </>
        )}
      </main>
      <OfflineIndicator />
    </div>
  );
}
