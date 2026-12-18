import React, { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { StemMeta, StemMixerState } from '../types/audio';
import {
  formatTimePrecise,
  sanitizeFilename,
  volumeToDbLabel,
} from '../utils/batchQueue';
import { triggerBrowserDownload } from '../audio/batchRunner';

interface StemWaveformLaneProps {
  trackName: string;
  stem: StemMeta;
  mixerState: StemMixerState;
  effectiveGain: number;
  liveLevel: number;
  currentTime: number;
  duration: number;
  tall?: boolean;
  onToggleSolo: () => void;
  onToggleMute: () => void;
  onVolumeChange: (vol: number) => void;
  onSeek: (timeSec: number) => void;
}

export function StemWaveformLane({
  trackName,
  stem,
  mixerState,
  effectiveGain,
  liveLevel,
  currentTime,
  duration,
  tall = false,
  onToggleSolo,
  onToggleMute,
  onVolumeChange,
  onSeek,
}: StemWaveformLaneProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [hoverTime, setHoverTime] = useState<number | null>(null);

  const isAudible = effectiveGain > 0.001;
  const waveHeight = tall ? 112 : 76;

  // Render high-DPI mirrored stem waveform & playhead for light-green frosted glass
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const width = Math.max(120, container.clientWidth);
    const height = waveHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    // Subtle center horizon line
    const midY = height / 2;
    ctx.fillStyle = 'rgba(11, 17, 14, 0.1)';
    ctx.fillRect(0, midY - 0.5, width, 1);

    const peaks = stem.peaks;
    const progressRatio = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;
    const playheadX = progressRatio * width;

    const barCount = Math.min(peaks.length, Math.max(60, Math.floor(width / 3.5)));
    const barGap = 1.25;
    const barWidth = Math.max(1.25, width / barCount - barGap);
    const visualGain = isAudible ? Math.min(1.25, 0.4 + effectiveGain * 0.6) : 0.35;

    for (let i = 0; i < barCount; i++) {
      const peakIdx = Math.min(peaks.length - 1, Math.floor((i / barCount) * peaks.length));
      const rawPeak = Math.max(0, peaks[peakIdx] ?? 0);
      const amp = Math.max(0.04, Math.pow(rawPeak, 0.72) * visualGain);
      const barH = Math.max(3, Math.min(height * 0.88, amp * (height * 0.86)));
      const x = i * (barWidth + barGap);
      const y = midY - barH / 2;

      const played = x <= playheadX;
      if (!isAudible) {
        ctx.fillStyle = played ? 'rgba(11, 17, 14, 0.24)' : 'rgba(11, 17, 14, 0.12)';
      } else {
        ctx.fillStyle = stem.color;
        ctx.globalAlpha = played ? 0.94 : 0.42;
      }

      ctx.fillRect(x, y, barWidth, barH);
    }
    ctx.globalAlpha = 1;

    // Hover scrub indicator
    if (hoverX !== null) {
      ctx.fillStyle = 'rgba(11, 17, 14, 0.35)';
      ctx.fillRect(hoverX, 0, 1, height);
    }

    // Crisp studio black playhead needle
    ctx.fillStyle = '#0B110E';
    ctx.fillRect(Math.max(0, Math.min(width - 1.5, playheadX)), 0, 1.75, height);

    ctx.restore();
  }, [stem.peaks, stem.color, currentTime, duration, isAudible, effectiveGain, hoverX, waveHeight]);

  const handleWaveformClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!containerRef.current || duration <= 0) return;
    const rect = containerRef.current.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(frac * duration);
  };

  const handleWaveformMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!containerRef.current || duration <= 0) return;
    const rect = containerRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    setHoverX(x);
    setHoverTime((x / rect.width) * duration);
  };

  const handleDownloadWav = () => {
    if (!stem.wavBlobUrl) return;
    const base = sanitizeFilename(trackName);
    triggerBrowserDownload(stem.wavBlobUrl, `${base}_${stem.id}.wav`);
  };

  const meterPercent = isAudible ? Math.min(100, Math.round(liveLevel * 100)) : 0;

  return (
    <div
      data-testid={`stem-lane-${stem.id}`}
      className="flex flex-col md:flex-row items-stretch hover:bg-white/40 transition-colors"
    >
      {/* Left Studio Channel Strip */}
      <div className="w-full md:w-[288px] shrink-0 p-4 md:border-r border-[#0B110E]/8 flex flex-col justify-between gap-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <span
              aria-hidden="true"
              className="w-2.5 h-2.5 rounded-full shrink-0"
              style={{ backgroundColor: isAudible ? stem.color : 'rgba(11, 17, 14, 0.22)' }}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm font-semibold text-[#0B110E] truncate">{stem.label}</span>
                <span className="text-[11px] font-mono tabular-nums text-[#384B41] shrink-0">
                  {stem.rmsDb.toFixed(1)} dB
                </span>
              </div>
              <div className="text-[11px] text-[#546A5E] truncate">{stem.subtitle}</div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleDownloadWav}
            disabled={!stem.wavBlobUrl}
            aria-label={`Download ${stem.label} WAV`}
            title={`Download ${stem.label} WAV`}
            className="p-1.5 rounded-lg text-[#384B41] hover:text-[#0B110E] hover:bg-white/80 disabled:opacity-40 transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Solo / Mute + Volume Fader */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleSolo}
            aria-pressed={mixerState.solo}
            aria-label={`Solo ${stem.label}`}
            className={`w-7 h-7 rounded-lg text-xs font-mono font-semibold shrink-0 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 ${
              mixerState.solo
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'glass-button text-[#1E3328] hover:text-[#0B110E]'
            }`}
          >
            S
          </button>

          <button
            type="button"
            onClick={onToggleMute}
            aria-pressed={mixerState.muted}
            aria-label={`Mute ${stem.label}`}
            className={`w-7 h-7 rounded-lg text-xs font-mono font-semibold shrink-0 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 ${
              mixerState.muted
                ? 'bg-[#0B110E] text-white shadow-xs'
                : 'glass-button text-[#1E3328] hover:text-[#0B110E]'
            }`}
          >
            M
          </button>

          <input
            type="range"
            min={0}
            max={1.5}
            step={0.02}
            value={mixerState.volume}
            aria-label={`${stem.label} volume`}
            onChange={(e) => onVolumeChange(Number(e.target.value))}
            className="studio-fader flex-1 min-w-0"
          />

          <span className="w-14 text-right text-[11px] font-mono tabular-nums text-[#384B41] shrink-0">
            {volumeToDbLabel(effectiveGain)}
          </span>
        </div>

        {/* Thin Real-Time Peak Meter */}
        <div className="h-1 w-full bg-[#0B110E]/10 rounded-full overflow-hidden">
          <div
            className="h-full transition-[width] duration-75 rounded-full"
            style={{
              width: `${meterPercent}%`,
              backgroundColor: stem.color,
            }}
          />
        </div>
      </div>

      {/* Right Interactive Waveform Surface */}
      <div
        ref={containerRef}
        onClick={handleWaveformClick}
        onMouseMove={handleWaveformMove}
        onMouseLeave={() => {
          setHoverX(null);
          setHoverTime(null);
        }}
        role="slider"
        tabIndex={0}
        aria-label={`Seek ${stem.label} waveform`}
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(currentTime)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') onSeek(Math.min(duration, currentTime + 2));
          if (e.key === 'ArrowLeft') onSeek(Math.max(0, currentTime - 2));
        }}
        className="relative flex-1 min-h-[84px] flex items-center px-3 py-2 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-700"
      >
        <canvas
          ref={canvasRef}
          className={`w-full block ${tall ? 'h-[112px]' : 'h-[76px]'}`}
          data-testid={`waveform-canvas-${stem.id}`}
        />

        {hoverTime !== null && hoverX !== null && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-1.5 px-2 py-0.5 rounded-lg bg-[#0B110E] text-[10px] font-mono tabular-nums text-white shadow-sm"
            style={{
              left: `clamp(8px, ${hoverX + 12}px, calc(100% - 62px))`,
            }}
          >
            {formatTimePrecise(hoverTime)}
          </div>
        )}
      </div>
    </div>
  );
}
