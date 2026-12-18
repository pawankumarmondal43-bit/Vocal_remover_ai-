import JSZip from 'jszip';
import {
  DEFAULT_SEPARATION_PARAMS,
  ExportBitDepth,
  ProcessingStage,
  STEM_DEFINITIONS,
  SeparationParams,
  SeparationStrength,
  StemId,
  StemMeta,
  StemMode,
  TrackAiProfile,
  TrackJob,
} from '../types/audio';
import { DEMO_TRACKS, synthesizeDemoTrack } from './demoTracks';
import {
  decodeStereoPcmWav,
  encodeMonoPreviewWavBase64,
  encodeStereoWav,
} from './wavEncoder';
import type { WorkerRequest, WorkerResponse } from './dspWorker';
import { computeEffectiveStemGain, sanitizeFilename } from '../utils/batchQueue';

interface ServerStemSummary {
  id: StemId;
  peaks: number[];
  rmsDb: number;
  wavSizeBytes: number;
  url: string;
}

interface ServerJobSnapshot {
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

export interface NeuralServerProgress {
  stage: ProcessingStage;
  stageLabel: string;
  progress: number;
  duration?: number;
  sampleRate?: number;
  channels?: number;
}

export interface NeuralServerResult {
  stems: StemMeta[];
  duration: number;
  sampleRate: number;
  channels: number;
  elapsedMs: number;
  aiProfile?: TrackAiProfile;
  modelName?: string;
}

function waitForServerJobCompletion(
  serverJobId: string,
  onProgress: (ev: NeuralServerProgress) => void
): Promise<ServerJobSnapshot> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let es: EventSource | null = null;
    let pollTimer: number | null = null;

    const cleanup = () => {
      if (es) {
        es.close();
        es = null;
      }
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const handleSnapshot = (snap: ServerJobSnapshot) => {
      if (settled) return;
      onProgress({
        stage: snap.stage,
        stageLabel: snap.stageLabel,
        progress: snap.progress,
        duration: snap.duration > 0 ? snap.duration : undefined,
        sampleRate: snap.sampleRate > 0 ? snap.sampleRate : undefined,
        channels: snap.channels > 0 ? snap.channels : undefined,
      });

      if (snap.stage === 'ready') {
        settled = true;
        cleanup();
        resolve(snap);
      } else if (snap.stage === 'error') {
        settled = true;
        cleanup();
        reject(new Error(snap.errorMessage || 'Neural separation failed on server.'));
      }
    };

    const startPolling = () => {
      if (pollTimer !== null || settled) return;
      pollTimer = window.setInterval(async () => {
        if (settled) return;
        try {
          const resp = await fetch(`/api/separate/${serverJobId}/status`);
          if (!resp.ok) {
            if (resp.status === 404) {
              settled = true;
              cleanup();
              reject(new Error('Separation job expired on server.'));
            }
            return;
          }
          const snap = (await resp.json()) as ServerJobSnapshot;
          handleSnapshot(snap);
        } catch {
          // transient poll failure; retry on next tick
        }
      }, 900);
    };

    if (typeof EventSource !== 'undefined') {
      es = new EventSource(`/api/separate/${serverJobId}/events`);
      es.onmessage = (evt) => {
        try {
          const snap = JSON.parse(evt.data) as ServerJobSnapshot;
          handleSnapshot(snap);
        } catch {
          // ignore malformed SSE chunk
        }
      };
      es.onerror = () => {
        if (es) {
          es.close();
          es = null;
        }
        startPolling();
      };
    } else {
      startPolling();
    }
  });
}

const CHUNKED_UPLOAD_THRESHOLD = 6 * 1024 * 1024; // Switch to 6 MB chunked upload above 6 MB
const UPLOAD_CHUNK_SIZE = 6 * 1024 * 1024;
const RANGED_DOWNLOAD_THRESHOLD = 12 * 1024 * 1024; // Switch to 8 MB Range slices above 12 MB
const DOWNLOAD_SLICE_SIZE = 8 * 1024 * 1024;

async function uploadMediaChunked(
  blob: Blob,
  fileName: string,
  mode: StemMode,
  bitDepth: ExportBitDepth,
  strength: SeparationStrength,
  aiProfiling: boolean,
  onProgress: (ev: NeuralServerProgress) => void
): Promise<ServerJobSnapshot> {
  const totalBytes = blob.size;
  const initResp = await fetch('/api/separate/chunked/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName,
      totalBytes,
      chunkSize: UPLOAD_CHUNK_SIZE,
    }),
  });

  if (!initResp.ok) {
    const errBody = await initResp.json().catch(() => ({}));
    throw new Error(errBody.error || `Could not initialize upload (HTTP ${initResp.status}).`);
  }

  const { uploadId, chunkSize, totalChunks } = (await initResp.json()) as {
    uploadId: string;
    chunkSize: number;
    totalChunks: number;
  };

  let uploadedBytes = 0;
  const totalMb = (totalBytes / (1024 * 1024)).toFixed(1);

  const uploadSinglePart = async (partIndex: number) => {
    const start = partIndex * chunkSize;
    const end = Math.min(totalBytes, start + chunkSize);
    const slice = blob.slice(start, end);

    let lastErr: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const resp = await fetch(`/api/separate/chunked/${uploadId}/part/${partIndex}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: slice,
        });
        if (!resp.ok) {
          const errBody = await resp.json().catch(() => ({}));
          throw new Error(errBody.error || `Upload chunk ${partIndex + 1} failed (HTTP ${resp.status}).`);
        }
        uploadedBytes += end - start;
        const frac = Math.min(1, uploadedBytes / totalBytes);
        const doneMb = (uploadedBytes / (1024 * 1024)).toFixed(1);
        onProgress({
          stage: 'decoding',
          stageLabel: `Uploading media · ${Math.round(frac * 100)}% (${doneMb} / ${totalMb} MB)`,
          progress: 2 + frac * 8,
        });
        return;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }
    throw lastErr ?? new Error('Upload chunk failed.');
  };

  try {
    // 2 parallel upload lanes for fast broadband throughput while staying strictly under 6 MB/request
    let cursor = 0;
    const runLane = async () => {
      while (cursor < totalChunks) {
        const idx = cursor++;
        await uploadSinglePart(idx);
      }
    };
    await Promise.all([runLane(), totalChunks > 1 ? runLane() : Promise.resolve()]);

    onProgress({
      stage: 'decoding',
      stageLabel: 'Extracting 44.1 kHz stereo audio...',
      progress: 11,
    });

    const completeResp = await fetch(`/api/separate/chunked/${uploadId}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName,
        mode,
        bitDepth,
        strength,
        aiProfiling,
      }),
    });

    if (!completeResp.ok) {
      const errBody = await completeResp.json().catch(() => ({}));
      throw new Error(errBody.error || `Could not start separation (HTTP ${completeResp.status}).`);
    }

    return (await completeResp.json()) as ServerJobSnapshot;
  } catch (err) {
    void fetch(`/api/separate/chunked/${uploadId}`, { method: 'DELETE' }).catch(() => {});
    throw err;
  }
}

async function fetchStemWavBuffer(url: string, expectedBytes: number): Promise<ArrayBuffer> {
  if (!expectedBytes || expectedBytes <= RANGED_DOWNLOAD_THRESHOLD) {
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`Could not download separated stem (HTTP ${resp.status}).`);
    }
    return resp.arrayBuffer();
  }

  // Download large lossless WAV stems in 8 MB HTTP Range slices to avoid proxy response caps
  const combined = new Uint8Array(expectedBytes);
  let offset = 0;
  while (offset < expectedBytes) {
    const end = Math.min(expectedBytes - 1, offset + DOWNLOAD_SLICE_SIZE - 1);
    const resp = await fetch(url, {
      headers: { Range: `bytes=${offset}-${end}` },
    });
    if (resp.status !== 206 && resp.status !== 200) {
      throw new Error(`Could not download stem range (HTTP ${resp.status}).`);
    }
    const buf = new Uint8Array(await resp.arrayBuffer());
    if (resp.status === 200) {
      return buf.buffer;
    }
    combined.set(buf, offset);
    offset += buf.byteLength;
  }
  return combined.buffer;
}

/**
 * Runs real UVR5 MDX-Net (Kim_Vocal_2.onnx) deep neural vocal & instrument separation on the backend,
 * supporting ANY audio or video format (MP3, WAV, FLAC, M4A, MP4, MOV, WebM, MKV, AVI) up to 500 MB via ffmpeg.
 */
export async function runNeuralServerSeparation(
  job: TrackJob,
  mode: StemMode,
  bitDepth: ExportBitDepth,
  strength: SeparationStrength,
  aiProfiling: boolean,
  onProgress: (ev: NeuralServerProgress) => void
): Promise<NeuralServerResult> {
  let uploadBlob: Blob;
  let uploadFilename = job.name;

  if (job.file) {
    uploadBlob = job.file;
  } else if (job.isDemo && job.demoId) {
    const spec = DEMO_TRACKS.find((d) => d.id === job.demoId) ?? DEMO_TRACKS[0];
    const synth = synthesizeDemoTrack(spec, 44100);
    const wav = encodeStereoWav(synth.left, synth.right, synth.sampleRate, 16);
    uploadBlob = new Blob([wav], { type: 'audio/wav' });
    uploadFilename = spec.name;
  } else {
    throw new Error('No audio or video source attached to this track.');
  }

  onProgress({
    stage: 'decoding',
    stageLabel:
      job.mediaType === 'video'
        ? 'Uploading video & extracting audio...'
        : 'Uploading audio to neural engine...',
    progress: 3,
  });

  let initial: ServerJobSnapshot;
  if (uploadBlob.size > CHUNKED_UPLOAD_THRESHOLD) {
    initial = await uploadMediaChunked(
      uploadBlob,
      uploadFilename,
      mode,
      bitDepth,
      strength,
      aiProfiling,
      onProgress
    );
  } else {
    const form = new FormData();
    form.append('file', uploadBlob, uploadFilename);
    form.append('fileName', job.name);
    form.append('mode', mode);
    form.append('bitDepth', String(bitDepth));
    form.append('strength', strength);
    form.append('aiProfiling', String(aiProfiling));

    const startResp = await fetch('/api/separate', {
      method: 'POST',
      body: form,
    });

    if (!startResp.ok) {
      const errBody = await startResp.json().catch(() => ({}));
      throw new Error(errBody.error || `Server separation failed (HTTP ${startResp.status}).`);
    }
    initial = (await startResp.json()) as ServerJobSnapshot;
  }

  const serverJobId = initial.jobId;

  try {
    const finalSnap = await waitForServerJobCompletion(serverJobId, (ev) => {
      onProgress({
        ...ev,
        progress: Math.max(11, Math.min(97, ev.progress)),
      });
    });

    onProgress({
      stage: 'encoding',
      stageLabel: 'Loading lossless stems into studio mixer...',
      progress: 98,
      duration: finalSnap.duration,
      sampleRate: finalSnap.sampleRate,
      channels: finalSnap.channels,
    });

    // Fetch all separated WAV stems into memory for zero-latency playback, waveform scrub, and offline ZIP export
    const stems: StemMeta[] = await Promise.all(
      finalSnap.stems.map(async (s) => {
        const wavBuffer = await fetchStemWavBuffer(s.url, s.wavSizeBytes);
        const decoded = decodeStereoPcmWav(wavBuffer);
        const def = STEM_DEFINITIONS[s.id];
        const blob = new Blob([wavBuffer], { type: 'audio/wav' });
        const wavBlobUrl = URL.createObjectURL(blob);

        return {
          id: s.id,
          label: def.label,
          subtitle: def.subtitle,
          color: def.color,
          peaks: s.peaks,
          rmsDb: s.rmsDb,
          wavBlobUrl,
          wavSizeBytes: wavBuffer.byteLength,
          leftChannel: decoded.left,
          rightChannel: decoded.right,
        };
      })
    );

    return {
      stems,
      duration: finalSnap.duration,
      sampleRate: finalSnap.sampleRate,
      channels: finalSnap.channels,
      elapsedMs: finalSnap.elapsedMs ?? 1000,
      aiProfile: finalSnap.aiProfile,
      modelName: finalSnap.modelName,
    };
  } finally {
    // Release server-side temporary files once stems are fetched into the browser
    void fetch(`/api/separate/${serverJobId}`, { method: 'DELETE' }).catch(() => {});
  }
}

export interface DecodedTrackData {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  duration: number;
  channels: number;
}

/**
 * Fallback extractor for video containers that AudioContext.decodeAudioData cannot demux directly.
 * Uses an offscreen <video> element + captureStream/MediaRecorder to extract an audio Blob, then decodes it.
 */
async function extractAudioFromVideoFallback(
  file: File,
  AudioCtx: typeof AudioContext
): Promise<DecodedTrackData> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.src = url;
  video.muted = false;
  video.volume = 0;
  video.playsInline = true;
  video.crossOrigin = 'anonymous';
  video.preload = 'auto';

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out reading video metadata.')), 10000);
      video.onloadedmetadata = () => {
        clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        clearTimeout(timer);
        reject(new Error('Unsupported video codec or corrupted video file.'));
      };
    });

    const captureFn =
      (video as HTMLVideoElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream })
        .captureStream ||
      (video as HTMLVideoElement & { mozCaptureStream?: () => MediaStream }).mozCaptureStream;

    if (!captureFn) {
      throw new Error('This browser could not extract audio from this video format. Try MP4 or WebM.');
    }

    const stream: MediaStream = captureFn.call(video);
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      throw new Error('This video file does not contain an audio track to separate.');
    }

    const audioStream = new MediaStream(audioTracks);
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : '';

    const recorder = mimeType
      ? new MediaRecorder(audioStream, { mimeType })
      : new MediaRecorder(audioStream);

    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    const recordedBlob = await new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType || 'audio/webm' }));
      recorder.onerror = () => reject(new Error('Failed while extracting audio stream from video.'));

      video.onended = () => {
        if (recorder.state !== 'inactive') recorder.stop();
      };

      recorder.start(250);
      video.playbackRate = 1;
      video.play().catch((err) => {
        if (recorder.state !== 'inactive') recorder.stop();
        reject(new Error(`Unable to read video audio track: ${err?.message || 'playback blocked'}`));
      });
    });

    const extractedBuf = await recordedBlob.arrayBuffer();
    const ctx = new AudioCtx();
    try {
      const audioBuffer = await ctx.decodeAudioData(extractedBuf.slice(0));
      const left = audioBuffer.getChannelData(0).slice();
      const right =
        audioBuffer.numberOfChannels > 1
          ? audioBuffer.getChannelData(1).slice()
          : left.slice();
      return {
        left,
        right,
        sampleRate: audioBuffer.sampleRate,
        duration: audioBuffer.duration,
        channels: audioBuffer.numberOfChannels,
      };
    } finally {
      await ctx.close().catch(() => {});
    }
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

/**
 * Decodes either a user-uploaded audio/video File (MP3/WAV/FLAC/OGG/M4A/MP4/MOV/WebM/MKV)
 * or a built-in studio demo track.
 */
export async function decodeTrackSource(job: TrackJob): Promise<DecodedTrackData> {
  if (job.isDemo && job.demoId) {
    const spec = DEMO_TRACKS.find((d) => d.id === job.demoId) ?? DEMO_TRACKS[0];
    const synth = synthesizeDemoTrack(spec, 44100);
    return {
      left: synth.left,
      right: synth.right,
      sampleRate: synth.sampleRate,
      duration: synth.duration,
      channels: 2,
    };
  }

  if (!job.file) {
    throw new Error('No media file attached to this track.');
  }

  const arrayBuffer = await job.file.arrayBuffer();
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const left = audioBuffer.getChannelData(0).slice();
    const right =
      audioBuffer.numberOfChannels > 1
        ? audioBuffer.getChannelData(1).slice()
        : left.slice();
    return {
      left,
      right,
      sampleRate: audioBuffer.sampleRate,
      duration: audioBuffer.duration,
      channels: audioBuffer.numberOfChannels,
    };
  } catch (decodeErr) {
    if (job.mediaType === 'video') {
      return extractAudioFromVideoFallback(job.file, AudioCtx);
    }
    throw new Error(
      decodeErr instanceof Error
        ? `Could not decode audio: ${decodeErr.message}`
        : 'Unsupported audio file format or corrupted media.'
    );
  } finally {
    await ctx.close().catch(() => {});
  }
}

/**
 * Calls server-side Gemini AI acoustic profiling endpoint.
 */
export async function requestAiAcousticProfile(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  fileName: string,
  durationSec: number,
  mode: StemMode
): Promise<{ profile?: TrackAiProfile; error?: string }> {
  try {
    const audioBase64 = encodeMonoPreviewWavBase64(left, right, sampleRate, 4);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6500);

    const resp = await fetch('/api/analyze-track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audioBase64,
        fileName,
        durationSec,
        mode,
      }),
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      return { error: body.error || `AI service returned HTTP ${resp.status}` };
    }

    const data = (await resp.json()) as TrackAiProfile;
    return { profile: data };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { error: 'AI acoustic service is temporarily busy' };
    }
    return {
      error: err instanceof Error ? err.message : 'AI acoustic profiling timed out',
    };
  }
}

/**
 * Runs STFT + HPSS stem separation inside a dedicated Web Worker thread for non-blocking parallel batch speed.
 */
export function runWorkerSeparation(
  jobId: string,
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  mode: StemMode,
  bitDepth: ExportBitDepth,
  params: SeparationParams,
  onProgress: (fraction: number, phase: 'analyzing' | 'separating' | 'reconstructing' | 'encoding') => void
): Promise<{ stems: StemMeta[]; elapsedMs: number }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./dspWorker.ts', import.meta.url), {
      type: 'module',
    });

    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const msg = e.data;
      if (msg.jobId !== jobId) return;

      if (msg.type === 'progress') {
        onProgress(msg.fraction, msg.phase);
      } else if (msg.type === 'complete') {
        const stems: StemMeta[] = msg.stems.map((s) => {
          const def = STEM_DEFINITIONS[s.id];
          const blob = new Blob([s.wavBuffer], { type: 'audio/wav' });
          const wavBlobUrl = URL.createObjectURL(blob);
          return {
            id: s.id,
            label: def.label,
            subtitle: def.subtitle,
            color: def.color,
            peaks: s.peaks,
            rmsDb: s.rmsDb,
            wavBlobUrl,
            wavSizeBytes: s.wavBuffer.byteLength,
            leftChannel: new Float32Array(s.leftBuffer),
            rightChannel: new Float32Array(s.rightBuffer),
          };
        });

        worker.terminate();
        resolve({ stems, elapsedMs: msg.elapsedMs });
      } else if (msg.type === 'error') {
        worker.terminate();
        reject(new Error(msg.error));
      }
    };

    worker.onerror = (err) => {
      worker.terminate();
      reject(new Error(err.message || 'Worker execution error'));
    };

    // Copy buffers so transfer is clean
    const leftCopy = left.slice();
    const rightCopy = right.slice();

    const req: WorkerRequest = {
      jobId,
      leftBuffer: leftCopy.buffer,
      rightBuffer: rightCopy.buffer,
      sampleRate,
      mode,
      bitDepth,
      params: { ...DEFAULT_SEPARATION_PARAMS, ...params },
    };

    worker.postMessage(req, [leftCopy.buffer, rightCopy.buffer]);
  });
}

/**
 * Triggers browser file download for a single Blob or object URL.
 */
export function triggerBrowserDownload(url: string, filename: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/**
 * Downloads all separated stems for a single track bundled into a clean .zip archive.
 */
export async function downloadTrackStemsZip(job: TrackJob): Promise<void> {
  if (job.stems.length === 0) return;
  const zip = new JSZip();
  const base = sanitizeFilename(job.name);
  const folder = zip.folder(base) ?? zip;

  for (const stem of job.stems) {
    if (stem.leftChannel && stem.rightChannel) {
      const wav = encodeStereoWav(
        stem.leftChannel,
        stem.rightChannel,
        job.sampleRate,
        job.bitDepth
      );
      folder.file(`${base}_${stem.id}.wav`, wav);
    }
  }

  const blob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(blob);
  triggerBrowserDownload(url, `${base}_stems.zip`);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * Downloads all completed tracks in the batch as a single organized .zip package.
 */
export async function downloadAllBatchZip(jobs: TrackJob[]): Promise<void> {
  const completed = jobs.filter((j) => j.stage === 'ready' && j.stems.length > 0);
  if (completed.length === 0) return;

  const zip = new JSZip();
  for (const job of completed) {
    const base = sanitizeFilename(job.name);
    const folder = zip.folder(base) ?? zip;
    for (const stem of job.stems) {
      if (stem.leftChannel && stem.rightChannel) {
        const wav = encodeStereoWav(
          stem.leftChannel,
          stem.rightChannel,
          job.sampleRate,
          job.bitDepth
        );
        folder.file(`${base}_${stem.id}.wav`, wav);
      }
    }
  }

  const blob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(blob);
  triggerBrowserDownload(url, `StemForge_by__Susovan_Batch_${completed.length}_Tracks.zip`);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * Renders the user's current custom mixer blend (solo/mute/fader gains) to a downloadable stereo WAV.
 */
export function exportCustomMixWav(job: TrackJob): void {
  const stemsWithAudio = job.stems.filter((s) => s.leftChannel && s.rightChannel);
  if (stemsWithAudio.length === 0) return;

  const len = stemsWithAudio[0].leftChannel!.length;
  const mixL = new Float32Array(len);
  const mixR = new Float32Array(len);

  for (const stem of stemsWithAudio) {
    const gain = computeEffectiveStemGain(stem.id, job.mixer);
    if (gain <= 0.0001) continue;
    const l = stem.leftChannel!;
    const r = stem.rightChannel!;
    for (let i = 0; i < len; i++) {
      mixL[i] += l[i] * gain;
      mixR[i] += r[i] * gain;
    }
  }

  // Soft-clip safety
  for (let i = 0; i < len; i++) {
    if (mixL[i] > 0.99) mixL[i] = 0.99;
    else if (mixL[i] < -0.99) mixL[i] = -0.99;
    if (mixR[i] > 0.99) mixR[i] = 0.99;
    else if (mixR[i] < -0.99) mixR[i] = -0.99;
  }

  const wav = encodeStereoWav(mixL, mixR, job.sampleRate, job.bitDepth);
  const blob = new Blob([wav], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  const base = sanitizeFilename(job.name);
  triggerBrowserDownload(url, `${base}_custom_mix.wav`);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
