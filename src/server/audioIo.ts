import { spawn } from 'child_process';
import fs from 'fs';

export interface ExtractedStereoAudio {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  duration: number;
  channels: number;
}

const TARGET_SAMPLE_RATE = 44100;
const MAX_DURATION_SEC = 15 * 60; // 15 minutes safety cap
const MAX_PCM_BYTES = TARGET_SAMPLE_RATE * 2 * 4 * MAX_DURATION_SEC; // ~317 MB stereo float32

function resolveFfmpegPath(): string {
  const fromEnv = process.env.FFMPEG_PATH?.trim();
  if (fromEnv && fs.existsSync(fromEnv)) {
    return fromEnv;
  }
  if (process.platform !== 'win32' && fs.existsSync('/usr/bin/ffmpeg')) {
    return '/usr/bin/ffmpeg';
  }
  return 'ffmpeg';
}

/**
 * Decodes ANY audio or video container (MP3, WAV, FLAC, M4A, AAC, OGG, MP4, MOV, WebM, MKV, AVI)
 * into clean 44.1 kHz stereo Float32Array channels using ffmpeg (never uses shell: true).
 */
export function extractStereoPcm44100(inputFilePath: string): Promise<ExtractedStereoAudio> {
  return new Promise((resolve, reject) => {
    const args = [
      '-v',
      'error',
      '-nostdin',
      '-i',
      inputFilePath,
      '-vn',
      '-sn',
      '-dn',
      '-map',
      '0:a:0',
      '-t',
      String(MAX_DURATION_SEC),
      '-ac',
      '2',
      '-ar',
      String(TARGET_SAMPLE_RATE),
      '-f',
      'f32le',
      '-acodec',
      'pcm_f32le',
      'pipe:1',
    ];

    const proc = spawn(resolveFfmpegPath(), args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let stderrText = '';
    let aborted = false;

    proc.stdout.on('data', (chunk: Buffer) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_PCM_BYTES) {
        aborted = true;
        proc.kill('SIGKILL');
        reject(new Error('Track exceeds maximum supported duration (15 minutes).'));
        return;
      }
      chunks.push(chunk);
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      if (stderrText.length < 4000) {
        stderrText += chunk.toString('utf8');
      }
    });

    proc.on('error', (err) => {
      if (aborted) return;
      aborted = true;
      reject(new Error(`Audio decoder error: ${err.message}`));
    });

    proc.on('close', (code) => {
      if (aborted) return;
      if (code !== 0) {
        const lower = stderrText.toLowerCase();
        if (lower.includes('matches no streams') || lower.includes('does not contain any stream')) {
          reject(new Error('This video or media file does not contain an audio track to separate.'));
          return;
        }
        reject(
          new Error(
            stderrText.trim()
              ? `Could not decode media file: ${stderrText.trim().slice(0, 180)}`
              : 'Unsupported or corrupted audio/video file format.'
          )
        );
        return;
      }

      if (totalBytes < 8) {
        reject(new Error('Decoded audio track is empty.'));
        return;
      }

      const full = Buffer.concat(chunks, totalBytes);
      // Each stereo sample frame = 2 float32 values = 8 bytes
      const numSamples = Math.floor(full.byteLength / 8);
      const left = new Float32Array(numSamples);
      const right = new Float32Array(numSamples);

      const view = new DataView(full.buffer, full.byteOffset, numSamples * 8);
      for (let i = 0; i < numSamples; i++) {
        const off = i * 8;
        left[i] = view.getFloat32(off, true);
        right[i] = view.getFloat32(off + 4, true);
      }

      resolve({
        left,
        right,
        sampleRate: TARGET_SAMPLE_RATE,
        duration: numSamples / TARGET_SAMPLE_RATE,
        channels: 2,
      });
    });
  });
}
