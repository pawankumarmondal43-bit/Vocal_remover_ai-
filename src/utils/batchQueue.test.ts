import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatDuration,
  formatFileSize,
  sanitizeFilename,
  createInitialMixer,
  computeEffectiveStemGain,
  applyMixPreset,
  computeBatchSummary,
} from './batchQueue';
import { TrackJob } from '../types/audio';

test('formatDuration and formatFileSize format studio values accurately', () => {
  assert.equal(formatDuration(0), '00:00');
  assert.equal(formatDuration(185.9), '03:05');
  assert.equal(formatFileSize(512 * 1024), '512 KB');
  assert.equal(formatFileSize(3.5 * 1024 * 1024), '3.5 MB');
});

test('sanitizeFilename strips extensions and unsafe characters', () => {
  assert.equal(sanitizeFilename('My Track (Final Mix) #2.mp3'), 'My_Track_Final_Mix_2');
  assert.equal(sanitizeFilename('   .wav'), 'track');
});

test('mixer solo/mute precedence and 3-stem presets behave accurately', () => {
  const stems = ['vocals', 'instrument', 'sfx'] as const;
  const mixer = createInitialMixer([...stems]);
  assert.equal(computeEffectiveStemGain('vocals', mixer), 1);

  mixer.vocals.solo = true;
  assert.equal(computeEffectiveStemGain('vocals', mixer), 1);
  assert.equal(computeEffectiveStemGain('instrument', mixer), 0);
  assert.equal(computeEffectiveStemGain('sfx', mixer), 0);

  const vocalOnly = applyMixPreset('vocal-only', [...stems]);
  assert.equal(computeEffectiveStemGain('vocals', vocalOnly), 1);
  assert.equal(computeEffectiveStemGain('instrument', vocalOnly), 0);
  assert.equal(computeEffectiveStemGain('sfx', vocalOnly), 0);

  const instOnly = applyMixPreset('instrument-only', [...stems]);
  assert.equal(computeEffectiveStemGain('vocals', instOnly), 0);
  assert.equal(computeEffectiveStemGain('instrument', instOnly), 1);
  assert.equal(computeEffectiveStemGain('sfx', instOnly), 0);

  const sfxOnly = applyMixPreset('sfx-only', [...stems]);
  assert.equal(computeEffectiveStemGain('vocals', sfxOnly), 0);
  assert.equal(computeEffectiveStemGain('instrument', sfxOnly), 0);
  assert.equal(computeEffectiveStemGain('sfx', sfxOnly), 1);

  const noVocal = applyMixPreset('no-vocal', [...stems]);
  assert.equal(computeEffectiveStemGain('vocals', noVocal), 0);
  assert.equal(computeEffectiveStemGain('instrument', noVocal), 1);
  assert.equal(computeEffectiveStemGain('sfx', noVocal), 1);
});

test('computeBatchSummary aggregates multi-track progress accurately', () => {
  const baseJob = (overrides: Partial<TrackJob>): TrackJob => ({
    id: '1',
    name: 'a.wav',
    mediaType: 'audio',
    fileSize: 1000,
    duration: 12,
    sampleRate: 44100,
    channels: 2,
    mode: '3-stem',
    bitDepth: 16,
    stage: 'queued',
    stageLabel: 'Queued',
    progress: 0,
    stems: [],
    mixer: {},
    ...overrides,
  });

  const summary = computeBatchSummary([
    baseJob({ id: '1', stage: 'ready', progress: 100 }),
    baseJob({ id: '2', stage: 'separating', progress: 50 }),
    baseJob({ id: '3', stage: 'queued', progress: 0 }),
  ]);

  assert.equal(summary.total, 3);
  assert.equal(summary.ready, 1);
  assert.equal(summary.active, 1);
  assert.equal(summary.queued, 1);
  assert.equal(summary.overallProgress, 50);
  assert.equal(summary.isProcessing, true);
});
