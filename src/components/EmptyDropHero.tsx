import React, { useState } from 'react';
import { Upload, Disc3 } from 'lucide-react';
import { filterSupportedMediaFiles } from '../utils/mediaFiles';
import { PWAInstallButton } from './PWAInstallButton';

interface EmptyDropHeroProps {
  onFilesDropped: (files: File[]) => void;
  onBrowseFiles: () => void;
  onLoadDemoBatch: () => void;
}

const OUTPUT_STEMS = [
  { label: 'Vocal', detail: 'Lead voice & dialogue', color: '#0F766E' },
  { label: 'Instrument', detail: 'Music, chords, drums & bass', color: '#15803D' },
  { label: 'SFX', detail: 'Sound effects, foley & ambience', color: '#0F1713' },
] as const;

export function EmptyDropHero({
  onFilesDropped,
  onBrowseFiles,
  onLoadDemoBatch,
}: EmptyDropHeroProps) {
  const [isDragging, setIsDragging] = useState(false);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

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

  return (
    <div className="flex-1 flex flex-col justify-between p-6 lg:p-10 max-w-4xl mx-auto w-full">
      <div className="my-auto py-4">
        <div className="mb-7 max-w-2xl">
          <h1 className="text-3xl lg:text-4xl font-bold tracking-tight text-[#0B110E] leading-tight [text-wrap:balance]">
            Isolate vocals, instruments, and SFX from any audio or video file.
          </h1>
          <p className="mt-3 text-[15px] text-[#2F4238] leading-relaxed max-w-xl">
            Drop songs or videos for dual-neural 3-stem separation. Audition Vocal, Instrument, and
            SFX in sync—including live video preview—and export lossless WAV stems or batch ZIP
            archives.
          </p>
        </div>

        {/* 3-Stem Crystal Water-Glass Tabs */}
        <div className="mb-5 grid grid-cols-1 sm:grid-cols-3 gap-3">
          {OUTPUT_STEMS.map((stem) => (
            <div
              key={stem.label}
              className="flex items-center gap-3 px-4 py-3 rounded-2xl glass-panel transition-transform hover:-translate-y-0.5"
            >
              <span
                aria-hidden="true"
                className="w-2.5 h-2.5 rounded-full shrink-0 shadow-xs"
                style={{ backgroundColor: stem.color }}
              />
              <div className="min-w-0">
                <div className="text-sm font-semibold text-[#0B110E]">{stem.label}</div>
                <div className="text-xs text-[#1E3328] truncate">{stem.detail}</div>
              </div>
            </div>
          ))}
        </div>

        {/* Dominant Focal Water-Glass Drag-and-Drop Zone */}
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          data-testid="hero-dropzone"
          className={`relative rounded-3xl glass-panel transition-all p-8 lg:p-12 text-center ${
            isDragging
              ? 'ring-2 ring-emerald-600 bg-emerald-200/35 scale-[1.005]'
              : 'hover:shadow-[0_24px_48px_-16px_rgba(10,40,24,0.24)]'
          }`}
        >
          <div className="mx-auto w-14 h-14 rounded-2xl glass-inset flex items-center justify-center text-[#0B110E] mb-5">
            <Upload className="w-5 h-5 text-emerald-800" aria-hidden="true" />
          </div>

          <h2 className="text-lg font-semibold text-[#0B110E]">
            {isDragging
              ? 'Release to queue audio & video files'
              : 'Drag and drop audio or video files here'}
          </h2>
          <p className="mt-1.5 text-sm text-[#1E3328]">
            MP3 · WAV · FLAC · M4A · MP4 · MOV · WebM · MKV — Up to 500 MB per file · Batch ready
          </p>

          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={onBrowseFiles}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#0B110E] hover:bg-[#192620] text-white text-sm font-semibold whitespace-nowrap shrink-0 shadow-[0_8px_20px_-6px_rgba(11,17,14,0.45)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-2 focus-visible:ring-offset-white"
            >
              <Upload className="w-4 h-4 text-emerald-300" aria-hidden="true" />
              <span>Select Audio or Video</span>
            </button>

            <button
              type="button"
              onClick={onLoadDemoBatch}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl glass-button text-[#0B110E] text-sm font-semibold whitespace-nowrap shrink-0 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
            >
              <Disc3 className="w-4 h-4 text-emerald-800" aria-hidden="true" />
              <span>Load 3 Demo Tracks</span>
            </button>

            <PWAInstallButton />
          </div>
        </div>
      </div>

      {/* Clean Capability Row */}
      <div className="pt-7 mt-8 border-t border-[#0B110E]/10 grid grid-cols-1 sm:grid-cols-3 gap-6">
        <div>
          <h3 className="text-sm font-semibold text-[#0B110E]">Dual-Neural 3-Stem Engine</h3>
          <p className="mt-1 text-xs text-[#384B41] leading-relaxed">
            MDX-Net vocal isolation paired with BandIt v2 neural music and SFX separation for clean
            dialogue, score, and sound effects.
          </p>
        </div>
        <div>
          <h3 className="text-sm font-semibold text-[#0B110E]">Chunked Batch Uploads</h3>
          <p className="mt-1 text-xs text-[#384B41] leading-relaxed">
            Stream multiple large videos and lossless audio tracks concurrently with real-time
            upload and segment progress.
          </p>
        </div>
        <div>
          <h3 className="text-sm font-semibold text-[#0B110E]">Lossless Stem & Mix Export</h3>
          <p className="mt-1 text-xs text-[#384B41] leading-relaxed">
            Download individual 16-bit or 24-bit WAV stems, custom solo/mute mixdowns, or full batch
            ZIP archives.
          </p>
        </div>
      </div>
    </div>
  );
}
