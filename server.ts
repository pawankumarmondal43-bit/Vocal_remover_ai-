import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import multer from 'multer';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import type { StemMode, TrackAiProfile } from './src/types/audio';
import { getMdxSession } from './src/server/mdxEngine';
import { getBanditSessions } from './src/server/banditEngine';
import {
  UPLOAD_TEMP_DIR,
  createAndRunSeparationJob,
  deleteSeparationJob,
  getJobSnapshot,
  isValidJobId,
  isValidStemId,
  parseBitDepth,
  parseStemMode,
  parseStrength,
  resolveStemWavPath,
  subscribeToJob,
} from './src/server/separationService';
import {
  cleanupChunkedSession,
  finalizeChunkedUpload,
  initChunkedUpload,
  writeUploadChunk,
} from './src/server/chunkedUpload';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const TRACK_PROFILE_SCHEMA = {
  type: 'object',
  properties: {
    genre: {
      type: 'string',
      description: 'Concise music genre label (e.g., Synth Pop, Acoustic Folk, Hip Hop, Rock).',
    },
    estimatedBpm: {
      type: 'number',
      description: 'Estimated tempo in beats per minute (between 55 and 200).',
    },
    musicalKey: {
      type: 'string',
      description: 'Estimated musical key (e.g., A Minor, C Major, F# Minor).',
    },
    vocalPresence: {
      type: 'string',
      description: 'One of: lead_center, wide_harmony, instrumental_only, spoken.',
    },
    mixNotes: {
      type: 'string',
      description: 'One concise sentence describing vocal placement, stereo width, and instrument density.',
    },
    recommendedConfig: {
      type: 'object',
      properties: {
        vocalLowHz: {
          type: 'number',
          description: 'Lower vocal frequency bound in Hz (120 to 320).',
        },
        vocalHighHz: {
          type: 'number',
          description: 'Upper vocal frequency bound in Hz (4500 to 9500).',
        },
        midSideWeight: {
          type: 'number',
          description: 'Center-channel vocal isolation weight (0.45 to 0.95).',
        },
        bassCutoffHz: {
          type: 'number',
          description: 'Bass stem upper cutoff frequency in Hz (130 to 260).',
        },
        percussiveSensitivity: {
          type: 'number',
          description: 'Transient sensitivity for drum separation (0.35 to 0.85).',
        },
        harmonicSmoothness: {
          type: 'number',
          description: 'Temporal smoothness for harmonic extraction (0.3 to 0.8).',
        },
      },
      required: [
        'vocalLowHz',
        'vocalHighHz',
        'midSideWeight',
        'bassCutoffHz',
        'percussiveSensitivity',
        'harmonicSmoothness',
      ],
    },
  },
  required: [
    'genre',
    'estimatedBpm',
    'musicalKey',
    'vocalPresence',
    'mixNotes',
    'recommendedConfig',
  ],
};

function clamp(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

async function runGeminiAcousticProfile(
  audioBase64: string,
  fileName: string,
  durationSec: number,
  mode: StemMode
): Promise<TrackAiProfile | undefined> {
  if (!process.env.GEMINI_API_KEY) return undefined;

  const safeName = typeof fileName === 'string' ? fileName.slice(0, 120) : 'Audio Track';
  const durText = Number.isFinite(durationSec) ? `${Math.round(durationSec)}s` : 'unknown';

  const buildPayload = (model: 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite') => ({
    model,
    system_instruction:
      'You are an audio mastering and stem separation engineer. Listen closely to the audio clip and return accurate acoustic metadata strictly matching the JSON schema.',
    input: [
      {
        type: 'audio' as const,
        mime_type: 'audio/wav',
        data: audioBase64,
      },
      {
        type: 'text' as const,
        text: `Analyze this audio preview from "${safeName}" (duration: ${durText}, target separation mode: ${mode}). Identify genre, BPM, musical key, vocal stereo placement, one concise mix engineering note, and optimal filter metadata.`,
      },
    ],
    generation_config: {
      thinking_level: model === 'gemini-3.5-flash-lite' ? ('minimal' as const) : ('low' as const),
    },
    response_format: {
      type: 'text' as const,
      mime_type: 'application/json',
      schema: TRACK_PROFILE_SCHEMA,
    },
    store: false,
  });

  let interaction;
  try {
    interaction = await ai.interactions.create(buildPayload('gemini-4-hydrogen'));
  } catch (primaryErr: unknown) {
    const msg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    if (msg.includes('503') || msg.includes('UNAVAILABLE') || msg.includes('high demand')) {
      interaction = await ai.interactions.create(buildPayload('gemini-3.5-flash-lite'));
    } else {
      throw primaryErr;
    }
  }

  const rawText = interaction.output_text?.trim();
  if (!rawText) return undefined;

  const parsed = JSON.parse(rawText);
  const rc = parsed.recommendedConfig ?? {};
  const validVocalPresence = [
    'lead_center',
    'wide_harmony',
    'instrumental_only',
    'spoken',
  ].includes(parsed.vocalPresence)
    ? parsed.vocalPresence
    : 'lead_center';

  return {
    genre: String(parsed.genre || 'Studio Mix').slice(0, 40),
    estimatedBpm: Math.round(clamp(Number(parsed.estimatedBpm), 55, 200, 120)),
    musicalKey: String(parsed.musicalKey || 'A Minor').slice(0, 24),
    vocalPresence: validVocalPresence,
    mixNotes: String(
      parsed.mixNotes || 'Neural MDX-Net isolated vocal stem with phase-coherent instrumental.'
    ).slice(0, 220),
    recommendedConfig: {
      vocalLowHz: Math.round(clamp(Number(rc.vocalLowHz), 120, 320, 185)),
      vocalHighHz: Math.round(clamp(Number(rc.vocalHighHz), 4500, 9500, 7200)),
      midSideWeight: Number(clamp(Number(rc.midSideWeight), 0.45, 0.95, 0.82).toFixed(2)),
      bassCutoffHz: Math.round(clamp(Number(rc.bassCutoffHz), 130, 260, 195)),
      percussiveSensitivity: Number(
        clamp(Number(rc.percussiveSensitivity), 0.35, 0.85, 0.56).toFixed(2)
      ),
      harmonicSmoothness: Number(
        clamp(Number(rc.harmonicSmoothness), 0.3, 0.8, 0.52).toFixed(2)
      ),
    },
    source: 'gemini',
  };
}

const uploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(UPLOAD_TEMP_DIR, { recursive: true });
    cb(null, UPLOAD_TEMP_DIR);
  },
  filename: (_req, _file, cb) => {
    // Always generate a server-controlled random UUID filename to prevent path traversal or shell issues
    cb(null, `${crypto.randomUUID()}.media`);
  },
});

const upload = multer({
  storage: uploadStorage,
  limits: {
    fileSize: 150 * 1024 * 1024, // 150 MB max audio/video upload
    files: 1,
  },
});

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, engine: 'mdx-net-kim-vocal-2+bandit-v2-dnr' });
  });

  /**
   * POST /api/separate
   * Accepts any audio or video file via multipart/form-data and starts a real UVR5 MDX-Net
   * neural vocal & instrument separation job.
   */
  app.post('/api/separate', (req, res) => {
    upload.single('file')(req, res, (uploadErr) => {
      if (uploadErr) {
        const msg =
          uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE'
            ? 'File exceeds maximum upload size (150 MB).'
            : uploadErr instanceof Error
              ? uploadErr.message
              : 'File upload failed.';
        res.status(400).json({ error: msg });
        return;
      }

      if (!req.file) {
        res.status(400).json({ error: 'Missing audio or video file.' });
        return;
      }

      const mode = parseStemMode(req.body?.mode);
      const bitDepth = parseBitDepth(req.body?.bitDepth);
      const strength = parseStrength(req.body?.strength);
      const aiProfiling = req.body?.aiProfiling !== 'false';
      const originalName =
        typeof req.body?.fileName === 'string' && req.body.fileName.trim()
          ? req.body.fileName.trim().slice(0, 160)
          : req.file.originalname.slice(0, 160);

      const snapshot = createAndRunSeparationJob({
        uploadedFilePath: req.file.path,
        originalName,
        mode,
        bitDepth,
        strength,
        aiProfiling,
        runAiProfile: runGeminiAcousticProfile,
      });

      res.status(202).json(snapshot);
    });
  });

  /**
   * Chunked binary upload routes so large videos & lossless WAVs (up to 500 MB)
   * upload in small 6–8 MB parts without ever hitting reverse-proxy 32 MB limits (HTTP 413).
   */
  app.post('/api/separate/chunked/init', (req, res) => {
    try {
      const { fileName, totalBytes, chunkSize } = req.body ?? {};
      const session = initChunkedUpload({
        fileName: typeof fileName === 'string' ? fileName : 'media',
        totalBytes: Number(totalBytes),
        chunkSize: chunkSize !== undefined ? Number(chunkSize) : undefined,
      });
      res.status(201).json(session);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid upload init.' });
    }
  });

  app.put(
    '/api/separate/chunked/:uploadId/part/:index',
    express.raw({ type: 'application/octet-stream', limit: '16mb' }),
    (req, res) => {
      try {
        const { uploadId, index } = req.params;
        const partIndex = Number(index);
        const body = req.body;
        if (!Buffer.isBuffer(body)) {
          res.status(400).json({ error: 'Expected binary application/octet-stream chunk.' });
          return;
        }
        const status = writeUploadChunk(uploadId, partIndex, body);
        res.json({ ok: true, ...status });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to store upload chunk.';
        res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
      }
    }
  );

  app.post('/api/separate/chunked/:uploadId/complete', (req, res) => {
    const { uploadId } = req.params;
    try {
      const finalized = finalizeChunkedUpload(uploadId);
      const mode = parseStemMode(req.body?.mode);
      const bitDepth = parseBitDepth(req.body?.bitDepth);
      const strength = parseStrength(req.body?.strength);
      const aiProfiling = req.body?.aiProfiling !== false && req.body?.aiProfiling !== 'false';
      const originalName =
        typeof req.body?.fileName === 'string' && req.body.fileName.trim()
          ? req.body.fileName.trim().slice(0, 160)
          : finalized.fileName;

      const snapshot = createAndRunSeparationJob({
        uploadedFilePath: finalized.filePath,
        originalName,
        mode,
        bitDepth,
        strength,
        aiProfiling,
        runAiProfile: runGeminiAcousticProfile,
      });

      res.status(202).json(snapshot);
    } catch (err) {
      cleanupChunkedSession(uploadId, true);
      const msg = err instanceof Error ? err.message : 'Could not finalize upload.';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  app.delete('/api/separate/chunked/:uploadId', (req, res) => {
    const { uploadId } = req.params;
    if (isValidJobId(uploadId)) {
      cleanupChunkedSession(uploadId, true);
    }
    res.json({ ok: true });
  });

  /**
   * GET /api/separate/:jobId/events
   * Streams real-time neural chunk separation progress via Server-Sent Events (SSE).
   */
  app.get('/api/separate/:jobId/events', (req, res) => {
    const { jobId } = req.params;
    if (!isValidJobId(jobId)) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }

    const current = getJobSnapshot(jobId);
    if (!current) {
      res.status(404).json({ error: 'Separation job not found or expired.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (snap: typeof current) => {
      res.write(`data: ${JSON.stringify(snap)}\n\n`);
    };

    sendEvent(current);
    if (current.stage === 'ready' || current.stage === 'error') {
      res.end();
      return;
    }

    const keepalive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 12000);

    const unsubscribe = subscribeToJob(jobId, (snap) => {
      sendEvent(snap);
      if (snap.stage === 'ready' || snap.stage === 'error') {
        clearInterval(keepalive);
        unsubscribe?.();
        res.end();
      }
    });

    req.on('close', () => {
      clearInterval(keepalive);
      unsubscribe?.();
    });
  });

  /**
   * GET /api/separate/:jobId/status
   * JSON polling fallback for separation job state.
   */
  app.get('/api/separate/:jobId/status', (req, res) => {
    const { jobId } = req.params;
    if (!isValidJobId(jobId)) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const snap = getJobSnapshot(jobId);
    if (!snap) {
      res.status(404).json({ error: 'Separation job not found or expired.' });
      return;
    }
    res.json(snap);
  });

  /**
   * GET /api/separate/:jobId/stem/:stemId
   * Serves a separated stereo lossless WAV stem.
   */
  app.get('/api/separate/:jobId/stem/:stemId', (req, res) => {
    const { jobId, stemId } = req.params;
    if (!isValidJobId(jobId) || !isValidStemId(stemId)) {
      res.status(400).json({ error: 'Invalid job or stem identifier.' });
      return;
    }

    const filePath = resolveStemWavPath(jobId, stemId);
    if (!filePath) {
      res.status(404).json({ error: 'Stem file not found or expired.' });
      return;
    }

    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=1800');
    res.sendFile(filePath);
  });

  /**
   * DELETE /api/separate/:jobId
   * Releases temporary server stem files when a track is removed by the user.
   */
  app.delete('/api/separate/:jobId', (req, res) => {
    const { jobId } = req.params;
    if (!isValidJobId(jobId)) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    deleteSeparationJob(jobId);
    res.json({ ok: true });
  });

  app.post('/api/analyze-track', async (req, res) => {
    const { audioBase64, fileName, durationSec, mode } = req.body ?? {};

    if (!audioBase64 || typeof audioBase64 !== 'string') {
      res.status(400).json({ error: 'Missing audioBase64 preview clip for acoustic analysis.' });
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured on the server.',
      });
      return;
    }

    try {
      const profile = await runGeminiAcousticProfile(
        audioBase64,
        typeof fileName === 'string' ? fileName : 'Audio Track',
        Number(durationSec),
        parseStemMode(mode)
      );
      if (!profile) {
        res.status(502).json({ error: 'Gemini returned an empty acoustic analysis response.' });
        return;
      }
      res.json(profile);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Failed to analyze audio track with Gemini API.';
      console.error('[api/analyze-track]', message);
      res.status(502).json({ error: message });
    }
  });

  const httpServer = http.createServer(app);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = process.env.STEMFORGE_DIST_DIR?.trim()
      ? path.resolve(process.env.STEMFORGE_DIST_DIR.trim())
      : path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const host = process.env.HOST?.trim() || '0.0.0.0';
  httpServer.listen(PORT, host, () => {
    console.log(`StemForge_by__Susovan server listening on http://${host}:${PORT}`);
    // Pre-warm both MDX-Net Vocal and BandIt v2 Music/SFX neural models in background
    void getMdxSession()
      .then(() => {
        console.log('MDX-Net neural vocal model (Kim_Vocal_2.onnx) ready.');
        return getBanditSessions();
      })
      .then(() => console.log('BandIt v2 neural Music/SFX model (DnR v3) ready.'))
      .catch((err) => console.error('Neural model pre-warm warning:', err));
  });
}

startServer();
