import type { MediaAssetType } from '@lumacast/composition';

/** Containers that may hold either audio or video tracks. */
const AV_CONTAINERS = ['mp4', 'mov', 'm4v', 'm4a', 'm4b', 'webm', 'ogg', 'ogv'];
const AV_MIME_TYPES = new Set([
  'audio/mp4', 'video/mp4', 'audio/webm', 'video/webm', 'video/quicktime',
  'audio/ogg', 'video/ogg', 'application/ogg', 'audio/x-m4a', 'video/x-m4v',
]);

export const MEDIA_FILE_EXTENSIONS: Record<MediaAssetType, string[]> = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'heic', 'heif'],
  video: [...AV_CONTAINERS],
  audio: ['mp3', 'wav', 'aac', 'flac', 'aiff', 'aif', 'opus', ...AV_CONTAINERS],
};

export function mediaFileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

export function isAvContainer(name: string): boolean {
  return AV_CONTAINERS.includes(mediaFileExtension(name));
}

export function isAvContainerMime(type: string): boolean {
  return AV_MIME_TYPES.has(type.toLowerCase());
}

/** Native input filters are hints. Main verifies the file's actual tracks. */
export function mediaFileAccept(kind: MediaAssetType): string {
  return [`${kind}/*`, ...MEDIA_FILE_EXTENSIONS[kind].map((extension) => `.${extension}`)].join(',');
}
