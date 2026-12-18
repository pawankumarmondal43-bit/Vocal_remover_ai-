import { useEffect, useRef, useState } from 'react';
import {
  Download,
  Film,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Square,
} from 'lucide-react';
import { StemId, TrackJob } from '../types/audio';
import { StemAudioPlayerState } from '../hooks/useStemAudioPlayer';
import {
  MixPresetId,
  computeEffectiveStemGain,
  formatDuration,
  formatFileSize,
  formatTimePrecise,
  sanitizeFilename,
} from '../utils/batchQueue';
import { triggerBrowserDownload } from '../audio/batchRunner';
import { StemWaveformLane } from './StemWaveformLane';

interface StemMixerStudioProps {
  job: TrackJob;
  player: StemAudioPlayerState;
  activePreset: MixPresetId | null;
  onToggleSolo: (stemId: StemId) => void;
  onToggleMute: (stemId: StemId) => void;
  onVolumeChange: (stemId: StemId, volume: number) => void;
  onApplyPreset: (preset: MixPresetId) => void;
  onResetMixer: () => void;
  onDownloadTrackZip: () => void;
  onExportCustomMix: () => void;
}

export function StemMixerStudio({
  job,
  player,
  activePreset,
  onToggleSolo,
  onToggleMute,
  onVolumeChange,
  onApplyPreset,
  onResetMixer,
  onDownloadTrackZip,
  onExportCustomMix,
}: StemMixerStudioProps) {
  const hasVideo = job.mediaType === 'video' && Boolean(job.videoUrl);
  const [showVideo, setShowVideo] = useState(true);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const baseName = sanitizeFilename(job.name);

  // Keep muted video element synchronized with multi-stem Web Audio playback & seeking
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !hasVideo || !showVideo) return;

    if (Math.abs(vid.currentTime - player.currentTime) > 0.16) {
      vid.currentTime = Math.min(player.currentTime, vid.duration || player.currentTime);
    }

    if (player.isPlaying && vid.paused) {
      vid.play().catch(() => {});
    } else if (!player.isPlaying && !vid.paused) {
      vid.pause();
    }
  }, [hasVideo, showVideo, player.isPlaying, player.currentTime]);

  const presets: Array<{ id: MixPresetId; label: string }> = [
    { id: 'full', label: 'Full Mix' },
    { id: 'vocal-only', label: 'Vocal Only' },
    { id: 'instrument-only', label: 'Instrument Only' },
    { id: 'sfx-only', label: 'SFX Only' },
    { id: 'no-vocal', label: 'No Vocal' },
  ];

  return (
    <div className="flex-1 flex flex-col min-w-0">
      {/* Studio Track Header */}
      <div className="px-4 sm:px-5 lg:px-6 py-4 border-b border-white/80 glass-bar flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-xl font-bold text-[#0B110E] truncate max-w-full">{job.name}</h2>
          </div>

          <div className="mt-1.5 text-xs text-[#384B41] flex flex-wrap items-center gap-x-2 gap-y-1">
            {hasVideo && (
              <>
                <span className="text-[#0B110E] font-semibold">Video</span>
                <span aria-hidden="true">·</span>
              </>
            )}
            <span className="font-mono tabular-nums">{formatDuration(job.duration)}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {(job.sampleRate / 1000).toFixed(1)} kHz Stereo
            </span>
            <span aria-hidden="true">·</span>
            <span>{job.stems.length} Stems</span>
            <span aria-hidden="true">·</span>
            <span>{job.bitDepth}-bit WAV</span>
            {job.aiProfile && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#0B110E] font-medium">{job.aiProfile.genre}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{job.aiProfile.estimatedBpm} BPM</span>
                <span aria-hidden="true">·</span>
                <span>{job.aiProfile.musicalKey}</span>
              </>
            )}
            {job.speedFactor && job.speedFactor >= 1.0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums text-emerald-800 font-medium">
                  {job.speedFactor.toFixed(1)}x realtime
                </span>
              </>
            )}
          </div>
          {job.aiProfile && (
            <p className="mt-2 text-xs text-[#384B41] leading-relaxed max-w-3xl">
              <span className="text-[#0B110E] font-semibold">
                {job.aiProfile.source === 'gemini' ? 'AI Acoustic Profile: ' : 'Neural Engine: '}
              </span>
              {job.aiProfile.mixNotes}
            </p>
          )}
        </div>

        {/* Export Actions */}
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {hasVideo && (
            <button
              type="button"
              onClick={() => setShowVideo((v) => !v)}
              aria-pressed={showVideo}
              className={`inline-flex items-center gap-2 px-3 py-2 rounded-xl border text-xs font-semibold whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 ${
                showVideo
                  ? 'bg-white/90 border-white text-[#0B110E] shadow-xs'
                  : 'bg-white/55 border-white/70 text-[#384B41] hover:text-[#0B110E]'
              }`}
            >
              <Film className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
              <span>{showVideo ? 'Hide Video' : 'Show Video'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onExportCustomMix}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl glass-button text-xs font-semibold text-[#0B110E] whitespace-nowrap shrink-0 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-emerald-800" aria-hidden="true" />
            <span>Export Custom Mix</span>
          </button>

          <button
            type="button"
            onClick={onDownloadTrackZip}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#0B110E] hover:bg-[#192620] text-white text-xs font-semibold whitespace-nowrap shrink-0 shadow-[0_8px_18px_-6px_rgba(11,17,14,0.4)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
          >
            <Download className="w-3.5 h-3.5 text-emerald-300" aria-hidden="true" />
            <span>Download All (.zip)</span>
          </button>
        </div>
      </div>

      {/* Master Transport & Mix Presets Bar */}
      <div className="px-4 sm:px-5 lg:px-6 py-3 border-b border-white/75 glass-bar flex flex-wrap items-center justify-between gap-3">
        {/* Playback Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={player.togglePlay}
            aria-label={player.isPlaying ? 'Pause playback' : 'Play stems'}
            className="inline-flex items-center justify-center gap-2 h-9 px-4 rounded-xl bg-[#0B110E] hover:bg-[#192620] text-white text-xs font-semibold whitespace-nowrap shrink-0 shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
          >
            {player.isPlaying ? (
              <>
                <Pause className="w-3.5 h-3.5 fill-current text-emerald-300" aria-hidden="true" />
                <span>Pause</span>
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5 fill-current text-emerald-300" aria-hidden="true" />
                <span>Play</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={player.stop}
            aria-label="Stop and rewind"
            title="Stop"
            className="w-9 h-9 inline-flex items-center justify-center rounded-xl glass-button text-[#0B110E] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
          >
            <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => player.skip(-5)}
            aria-label="Rewind 5 seconds"
            title="-5s"
            className="w-9 h-9 inline-flex items-center justify-center rounded-xl glass-button text-[#0B110E] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
          >
            <SkipBack className="w-3.5 h-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => player.skip(5)}
            aria-label="Forward 5 seconds"
            title="+5s"
            className="w-9 h-9 inline-flex items-center justify-center rounded-xl glass-button text-[#0B110E] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
          >
            <SkipForward className="w-3.5 h-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => player.setLoop(!player.loop)}
            aria-pressed={player.loop}
            aria-label="Toggle loop playback"
            title="Loop playback"
            className={`w-9 h-9 inline-flex items-center justify-center rounded-xl transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 ${
              player.loop
                ? 'bg-emerald-600/20 border border-emerald-600/45 text-emerald-900'
                : 'glass-button text-[#253B30] hover:text-[#0B110E]'
            }`}
          >
            <Repeat className="w-3.5 h-3.5" aria-hidden="true" />
          </button>

          <div
            data-testid="transport-timecode"
            className="px-3 py-1.5 rounded-xl glass-tab font-mono text-xs tabular-nums text-[#0B110E] font-medium whitespace-nowrap"
          >
            <span>{formatTimePrecise(player.currentTime)}</span>
            <span className="text-[#546A5E] mx-1.5">/</span>
            <span className="text-[#253B30]">{formatTimePrecise(player.duration)}</span>
          </div>
        </div>

        {/* One-Click Mix Presets */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Quick Mix Presets"
            className="inline-flex flex-wrap items-center p-0.5 rounded-xl glass-tab"
          >
            {presets.map((p) => {
              const active = activePreset === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onApplyPreset(p.id)}
                  aria-pressed={active}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 ${
                    active
                      ? 'bg-[#0B110E] text-white shadow-xs'
                      : 'text-[#384B41] hover:text-[#0B110E]'
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onResetMixer}
            aria-label="Reset all stem faders"
            title="Reset faders"
            className="p-2 rounded-xl text-[#384B41] hover:text-[#0B110E] hover:bg-white/80 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Synchronized Video Preview + Multi-Stem Waveform Stack */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-5 lg:p-6 space-y-4" data-testid="stem-mixer-lanes">
        {hasVideo && showVideo && (
          <div
            data-testid="synced-video-preview"
            className="p-4 rounded-3xl glass-panel flex flex-col sm:flex-row items-center gap-4"
          >
            <div className="relative w-full sm:w-[320px] aspect-video rounded-2xl overflow-hidden bg-[#0B110E] border border-white/80 shadow-md shrink-0">
              <video
                ref={videoRef}
                src={job.videoUrl}
                muted
                playsInline
                preload="auto"
                onClick={player.togglePlay}
                className="w-full h-full object-contain cursor-pointer"
              />
            </div>
            <div className="min-w-0 flex-1 text-left">
              <div className="text-sm font-semibold text-[#0B110E]">Synchronized Video Monitor</div>
              <p className="mt-1 text-xs text-[#384B41] leading-relaxed max-w-md">
                Original video audio is muted so you hear only your live separated stems in sync.
                Use Vocal Only, Instrument Only, SFX Only, or individual Solo and Mute controls
                while watching.
              </p>
            </div>
          </div>
        )}

        <div className="rounded-3xl glass-panel overflow-hidden divide-y divide-[#0B110E]/8">
          {job.stems.map((stem) => {
            const mState = job.mixer[stem.id] ?? { volume: 1, muted: false, solo: false };
            const effGain = computeEffectiveStemGain(stem.id, job.mixer);
            return (
              <StemWaveformLane
                key={stem.id}
                trackName={job.name}
                stem={stem}
                mixerState={mState}
                effectiveGain={effGain}
                liveLevel={player.stemLevels[stem.id] ?? 0}
                currentTime={player.currentTime}
                duration={player.duration}
                onToggleSolo={() => onToggleSolo(stem.id)}
                onToggleMute={() => onToggleMute(stem.id)}
                onVolumeChange={(v) => onVolumeChange(stem.id, v)}
                onSeek={player.seek}
              />
            );
          })}
        </div>

        {/* Direct Separated Stem Download Strip */}
        <div className="pt-1">
          <div className="flex items-center justify-between gap-4 mb-3">
            <h3 className="text-xs font-semibold text-[#0B110E]">
              Separated Stem Files ({job.bitDepth}-bit Stereo WAV)
            </h3>
            <span className="text-[11px] text-[#546A5E]">
              Click any waveform above to scrub · Press Space to play or pause
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
            {job.stems.map((stem) => {
              const fname = `${baseName}_${stem.id}.wav`;
              return (
                <div
                  key={stem.id}
                  className="px-4 py-3 rounded-2xl glass-panel flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      aria-hidden="true"
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: stem.color }}
                    />
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#0B110E] truncate">
                        {stem.label}
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-[#546A5E] truncate">
                        {formatFileSize(stem.wavSizeBytes ?? 0)} · {stem.rmsDb.toFixed(1)} dB
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={!stem.wavBlobUrl}
                    onClick={() => {
                      if (stem.wavBlobUrl) triggerBrowserDownload(stem.wavBlobUrl, fname);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#0B110E] hover:bg-[#192620] text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
                  >
                    <Download className="w-3.5 h-3.5 text-emerald-300" aria-hidden="true" />
                    <span>WAV</span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
