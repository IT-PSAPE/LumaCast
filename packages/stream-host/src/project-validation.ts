import path from 'node:path';
import { isAudioTrack, type AudioTrack, type CaptureCursorMode, type VideoRateControlMode, CAMERA_FRAME_RATE_OPTIONS, CAMERA_RESOLUTION_OPTIONS, MAX_STREAM_SCENE_COLLECTIONS } from '@lumacast/stream-model';
import type { MigrationSet } from './schema-migration';

/** Shared primitives and limits for decoding persisted Stream documents. */
export const MAX_PROJECT_BYTES = 32 * 1024 * 1024;
// Older builds could write larger projects. Open a bounded set of those files
// for editing, while keeping the normal save limit unchanged.
export const MAX_RECOVERY_PROJECT_BYTES = 128 * 1024 * 1024;
export const MAX_COLLECTION_INDEX_BYTES = 1024 * 1024;
export const MAX_PROFILE_INDEX_BYTES = 4 * 1024 * 1024;
export const MAX_COLLECTIONS = MAX_STREAM_SCENE_COLLECTIONS;
export const COLLECTION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const SOURCE_KINDS = new Set(['display', 'window', 'camera', 'microphone', 'desktop-audio', 'application-audio', 'image', 'slideshow', 'presentation', 'media', 'browser', 'online-video', 'text', 'color', 'group', 'scene', 'ndi', 'host-feed']);
export const PLAYBACK_RESTART_SOURCE_KINDS = new Set(['media', 'browser', 'online-video', 'slideshow', 'presentation']);
export const MEDIA_KINDS = new Set(['image', 'video', 'audio']);
export const MEDIA_EXTENSIONS: Record<string, string[]> = {
  image: ['png', 'jpg', 'jpeg', 'bmp', 'gif', 'webp'],
  video: ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi'],
  audio: ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus'],
};

/** Pure vN -> vN+1 steps. Add a step here (and bump currentVersion) when a persisted shape changes. */
export const PROJECT_MIGRATIONS: MigrationSet = { label: 'scene collection', currentVersion: 1, steps: {} };
export const COLLECTION_INDEX_MIGRATIONS: MigrationSet = { label: 'scene-collection index', currentVersion: 1, steps: {} };
export const PROFILE_INDEX_MIGRATIONS: MigrationSet = { label: 'profile index', currentVersion: 1, steps: {} };
export const PROFILE_DOCUMENT_MIGRATIONS: MigrationSet = { label: 'profile file', currentVersion: 1, steps: {} };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isAbsoluteApplicationPath(value: string): boolean {
  return path.win32.isAbsolute(value) || path.posix.isAbsolute(value);
}

export function finiteNumber(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum;
}

export function isAudioTrackList(value: unknown): value is AudioTrack[] {
  return Array.isArray(value) && value.length <= 6 && value.every(isAudioTrack) && new Set(value).size === value.length;
}

export const VIDEO_RATE_CONTROLS = new Set<VideoRateControlMode>(['cbr', 'pc_vbr', 'u_vbr', 'quality']);
export const CAPTURE_CURSOR_MODES = new Set<CaptureCursorMode>(['never', 'motion', 'always']);
export const CAMERA_RESOLUTIONS = new Set<string>(CAMERA_RESOLUTION_OPTIONS.map((option) => option.value));
export const CAMERA_FRAME_RATES = new Set<number>(CAMERA_FRAME_RATE_OPTIONS);

