import { nativeImage } from 'electron';
import {
  MAX_EMBEDDED_IMAGE_OUTPUT_BYTES,
  MAX_TRUSTED_EMBEDDED_IMAGE_BYTES,
  THUMB_MAX_HEIGHT,
  THUMB_MAX_WIDTH,
} from './constants';
import { fitWithinBounds, probeImageMetadata, validateEncodedImageForNativeDecode } from './image-probe';
import type { MediaMetadataUpdate, SourceDescriptor, ThumbnailBuild } from './types';

export async function probeMetadata(descriptor: SourceDescriptor): Promise<MediaMetadataUpdate> {
  if (descriptor.asset.type === 'image') {
    return probeImageMetadata(descriptor.filePath);
  }

  try {
    const { parseFile } = await import('music-metadata');
    const metadata = await parseFile(descriptor.filePath);
    const duration = typeof metadata.format.duration === 'number' && Number.isFinite(metadata.format.duration)
      ? metadata.format.duration
      : null;
    const codecFromTrack = metadata.format.trackInfo.find((track) => typeof track.codecName === 'string')?.codecName ?? null;
    if (descriptor.asset.type === 'audio') {
      return {
        width: null,
        height: null,
        duration,
        codec: codecFromTrack ?? metadata.format.codec ?? null,
      };
    }
    const videoTrack = metadata.format.trackInfo.find((track) =>
      typeof track.video?.pixelWidth === 'number' || typeof track.video?.pixelHeight === 'number'
    );
    return {
      width: videoTrack?.video?.pixelWidth ?? null,
      height: videoTrack?.video?.pixelHeight ?? null,
      duration,
      codec: videoTrack?.codecName ?? metadata.format.codec ?? null,
    };
  } catch {
    return { width: null, height: null, duration: null, codec: null };
  }
}

export async function buildThumbnail(descriptor: SourceDescriptor): Promise<ThumbnailBuild | 'needs-upload' | null> {
  if (descriptor.asset.type === 'audio') {
    try {
      const { parseFile } = await import('music-metadata');
      const metadata = await parseFile(descriptor.filePath);
      const picture = metadata.common.picture?.[0];
      if (!picture) return null;
      validateEncodedImageForNativeDecode(picture.data, MAX_TRUSTED_EMBEDDED_IMAGE_BYTES);
      const image = nativeImage.createFromBuffer(Buffer.from(picture.data));
      if (image.isEmpty()) return null;
      const { width, height } = image.getSize();
      const targetSize = fitWithinBounds(width || THUMB_MAX_WIDTH, height || THUMB_MAX_HEIGHT);
      const resized = image.resize({ ...targetSize, quality: 'good' });
      const output = resized.toPNG();
      if (output.byteLength > MAX_EMBEDDED_IMAGE_OUTPUT_BYTES) return null;
      return { bytes: output, extension: 'png' };
    } catch {
      return null;
    }
  }

  if (process.platform !== 'darwin' && process.platform !== 'win32') {
    return 'needs-upload';
  }

  try {
    const image = await nativeImage.createThumbnailFromPath(descriptor.filePath, {
      width: THUMB_MAX_WIDTH,
      height: THUMB_MAX_HEIGHT,
    });
    if (image.isEmpty()) return 'needs-upload';
    return { bytes: image.toPNG(), extension: 'png' };
  } catch {
    return 'needs-upload';
  }
}
