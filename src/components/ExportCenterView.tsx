import { Download, FolderArchive, Disc3 } from 'lucide-react';
import { TrackJob } from '../types/audio';
import { formatDuration, formatFileSize, sanitizeFilename } from '../utils/batchQueue';
import { triggerBrowserDownload } from '../audio/batchRunner';

interface ExportCenterViewProps {
  jobs: TrackJob[];
  onDownloadTrackZip: (job: TrackJob) => void;
  onDownloadAllZip: () => void;
  onSelectTrackInMixer: (id: string) => void;
  onLoadDemoBatch: () => void;
}

export function ExportCenterView({
  jobs,
  onDownloadTrackZip,
  onDownloadAllZip,
  onSelectTrackInMixer,
  onLoadDemoBatch,
}: ExportCenterViewProps) {
  const readyJobs = jobs.filter((j) => j.stage === 'ready' && j.stems.length > 0);
  const totalStems = readyJobs.reduce((acc, j) => acc + j.stems.length, 0);
  const totalBytes = readyJobs.reduce(
    (acc, j) => acc + j.stems.reduce((sAcc, s) => sAcc + (s.wavSizeBytes ?? 0), 0),
    0
  );

  if (readyJobs.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center max-w-lg mx-auto">
        <div className="rounded-3xl glass-panel p-8 w-full flex flex-col items-center">
          <div className="w-12 h-12 rounded-2xl glass-inset flex items-center justify-center text-emerald-800 mb-4">
            <FolderArchive className="w-5 h-5" aria-hidden="true" />
          </div>
          <h2 className="text-lg font-semibold text-[#0B110E]">No separated stems ready yet</h2>
          <p className="mt-1.5 text-sm text-[#384B41]">
            Process one or more tracks in the Batch Queue to download individual WAV stems or
            bundled ZIP archives here.
          </p>
          {jobs.length === 0 && (
            <button
              type="button"
              onClick={onLoadDemoBatch}
              className="mt-5 inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0B110E] hover:bg-[#192620] text-white text-sm font-semibold whitespace-nowrap transition-colors"
            >
              <Disc3 className="w-4 h-4 text-emerald-300" aria-hidden="true" />
              <span>Load 3 Demo Tracks</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto p-6 lg:p-8 max-w-6xl mx-auto w-full">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-[#0B110E]/10">
        <div>
          <h1 className="text-2xl font-bold text-[#0B110E]">Export Center</h1>
          <p className="mt-1 text-xs text-[#384B41]">
            <span className="font-mono tabular-nums text-[#0B110E] font-medium">
              {readyJobs.length}
            </span>{' '}
            completed track{readyJobs.length !== 1 ? 's' : ''} ·{' '}
            <span className="font-mono tabular-nums text-[#0B110E] font-medium">{totalStems}</span>{' '}
            isolated WAV stems ·{' '}
            <span className="font-mono tabular-nums text-[#0B110E] font-medium">
              {formatFileSize(totalBytes)}
            </span>{' '}
            total
          </p>
        </div>

        <button
          type="button"
          onClick={onDownloadAllZip}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#0B110E] hover:bg-[#192620] text-white text-sm font-semibold whitespace-nowrap shrink-0 shadow-[0_8px_18px_-6px_rgba(11,17,14,0.4)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700"
        >
          <FolderArchive className="w-4 h-4 text-emerald-300" aria-hidden="true" />
          <span>Download Entire Batch (.zip)</span>
        </button>
      </div>

      {/* High-Density Track & Stem Export Tables */}
      <div className="mt-6 space-y-6">
        {readyJobs.map((job) => {
          const baseName = sanitizeFilename(job.name);
          return (
            <section key={job.id} className="rounded-3xl glass-panel overflow-hidden">
              <div className="px-5 py-3.5 bg-white/22 border-b border-[#0B110E]/8 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={() => onSelectTrackInMixer(job.id)}
                    className="text-sm font-semibold text-[#0B110E] hover:text-emerald-800 transition-colors truncate text-left"
                  >
                    {job.name}
                  </button>
                  <div className="text-[11px] text-[#253B30] mt-0.5">
                    <span className="font-mono tabular-nums">{formatDuration(job.duration)}</span> ·{' '}
                    <span className="font-mono tabular-nums">
                      {(job.sampleRate / 1000).toFixed(1)} kHz
                    </span>{' '}
                    · {job.bitDepth}-bit PCM WAV
                    {job.aiProfile
                      ? ` · ${job.aiProfile.estimatedBpm} BPM · ${job.aiProfile.musicalKey}`
                      : ''}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onDownloadTrackZip(job)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl glass-button text-xs font-semibold text-[#0B110E] whitespace-nowrap shrink-0 transition-all"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-800" aria-hidden="true" />
                  <span>Download Track .zip</span>
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#0B110E]/8 text-[11px] font-medium text-[#546A5E]">
                      <th className="py-2.5 px-5">Stem</th>
                      <th className="py-2.5 px-4">Filename</th>
                      <th className="py-2.5 px-4 text-right">RMS Level</th>
                      <th className="py-2.5 px-4 text-right">Size</th>
                      <th className="py-2.5 px-5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#0B110E]/6 text-xs">
                    {job.stems.map((stem) => {
                      const fname = `${baseName}_${stem.id}.wav`;
                      return (
                        <tr key={stem.id} className="hover:bg-white/45 transition-colors">
                          <td className="py-2.5 px-5 font-semibold text-[#0B110E]">
                            <span className="inline-flex items-center gap-2">
                              <span
                                aria-hidden="true"
                                className="w-2.5 h-2.5 rounded-full shrink-0"
                                style={{ backgroundColor: stem.color }}
                              />
                              {stem.label}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 font-mono text-[#384B41] truncate max-w-[260px]">
                            {fname}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-[#384B41]">
                            {stem.rmsDb.toFixed(1)} dB
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-[#384B41]">
                            {formatFileSize(stem.wavSizeBytes ?? 0)}
                          </td>
                          <td className="py-2.5 px-5 text-right">
                            <button
                              type="button"
                              disabled={!stem.wavBlobUrl}
                              onClick={() => {
                                if (stem.wavBlobUrl) triggerBrowserDownload(stem.wavBlobUrl, fname);
                              }}
                              className="inline-flex items-center gap-1.5 text-emerald-800 hover:text-[#0B110E] font-semibold whitespace-nowrap disabled:opacity-40"
                            >
                              <Download className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>WAV</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
