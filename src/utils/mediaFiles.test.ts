import test from 'node:test';
import assert from 'node:assert/strict';
import { detectMediaKind, filterSupportedMediaFiles } from './mediaFiles';

test('detectMediaKind recognizes common audio and video MIME types and extensions', () => {
  assert.equal(detectMediaKind({ name: 'song.mp3', type: 'audio/mpeg' }), 'audio');
  assert.equal(detectMediaKind({ name: 'clip.mp4', type: 'video/mp4' }), 'video');
  assert.equal(detectMediaKind({ name: 'movie.mov', type: '' }), 'video');
  assert.equal(detectMediaKind({ name: 'capture.mkv', type: '' }), 'video');
  assert.equal(detectMediaKind({ name: 'track.webm', type: 'audio/webm' }), 'audio');
  assert.equal(detectMediaKind({ name: 'music_video.webm', type: 'video/webm' }), 'video');
  assert.equal(detectMediaKind({ name: 'notes.pdf', type: 'application/pdf' }), null);
});

test('filterSupportedMediaFiles keeps both audio and video files and drops unsupported types', () => {
  const result = filterSupportedMediaFiles([
    { name: 'vocals.wav', type: 'audio/wav' },
    { name: 'concert.mp4', type: 'video/mp4' },
    { name: 'readme.txt', type: 'text/plain' },
    { name: 'session.m4v', type: '' },
  ]);

  assert.equal(result.length, 3);
  assert.deepEqual(
    result.map((r) => [r.file.name, r.kind]),
    [
      ['vocals.wav', 'audio'],
      ['concert.mp4', 'video'],
      ['session.m4v', 'video'],
    ]
  );
});
