export type MediaKind = 'audio' | 'video';

export const AUDIO_EXTENSIONS = [
  '.mp3',
  '.wav',
  '.flac',
  '.ogg',
  '.m4a',
  '.aac',
  '.opus',
  '.wma',
] as const;

export const VIDEO_EXTENSIONS = [
  '.mp4',
  '.mov',
  '.webm',
  '.mkv',
  '.avi',
  '.m4v',
  '.ogv',
] as const;

export const SUPPORTED_MEDIA_ACCEPT = [
  'audio/*',
  'video/*',
  ...AUDIO_EXTENSIONS,
  ...VIDEO_EXTENSIONS,
].join(',');

const AUDIO_EXT_RE = /\.(mp3|wav|flac|ogg|m4a|aac|opus|wma)$/i;
const VIDEO_EXT_RE = /\.(mp4|mov|webm|mkv|avi|m4v|ogv)$/i;

/**
 * Classifies a File-like object as 'video', 'audio', or null if unsupported.
 */
export function detectMediaKind(file: { name: string; type?: string }): MediaKind | null {
  const mime = (file.type || '').toLowerCase();
  const name = file.name || '';

  // Prioritize explicit video MIME or video extensions (note: .webm can be audio/webm or video/webm)
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';

  if (VIDEO_EXT_RE.test(name)) return 'video';
  if (AUDIO_EXT_RE.test(name)) return 'audio';

  return null;
}

export function filterSupportedMediaFiles<T extends { name: string; type?: string }>(
  files: T[]
): Array<{ file: T; kind: MediaKind }> {
  const out: Array<{ file: T; kind: MediaKind }> = [];
  for (const file of files) {
    const kind = detectMediaKind(file);
    if (kind) {
      out.push({ file, kind });
    }
  }
  return out;
}
