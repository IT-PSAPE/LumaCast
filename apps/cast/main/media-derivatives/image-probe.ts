import fs from 'node:fs';
import {
  MAX_FALLBACK_IMAGE_HEIGHT,
  MAX_FALLBACK_IMAGE_PIXELS,
  MAX_FALLBACK_IMAGE_WIDTH,
  MAX_TRUSTED_EMBEDDED_IMAGE_BYTES,
  THUMB_MAX_HEIGHT,
  THUMB_MAX_WIDTH,
} from './constants';
import type { EncodedImageDimensions, MediaMetadataUpdate } from './types';

export function fitWithinBounds(width: number, height: number, maxWidth = THUMB_MAX_WIDTH, maxHeight = THUMB_MAX_HEIGHT): { width: number; height: number } {
  const safeWidth = Math.max(width, 1);
  const safeHeight = Math.max(height, 1);
  const scale = Math.min(1, maxWidth / safeWidth, maxHeight / safeHeight);
  return {
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale)),
  };
}

function probeJpegSizeFromBuffer(bytes: Uint8Array): EncodedImageDimensions | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= bytes.length && offset < 64 * 1024) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1];
    const segmentLength = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (segmentLength < 2) return null;
    if (
      (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (offset + 10 > bytes.length) return null;
      return {
        height: (bytes[offset + 5] << 8) | bytes[offset + 6],
        width: (bytes[offset + 7] << 8) | bytes[offset + 8],
      };
    }
    offset += 2 + segmentLength;
  }
  return null;
}

function probeEncodedImageDimensions(bytes: Uint8Array): EncodedImageDimensions | null {
  const buffer = Buffer.from(bytes);
  if (
    bytes.length >= 24
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
    && bytes[4] === 0x0d
    && bytes[5] === 0x0a
    && bytes[6] === 0x1a
    && bytes[7] === 0x0a
  ) {
    return {
      width: buffer.readUInt32BE(16),
      height: buffer.readUInt32BE(20),
    };
  }
  if (
    bytes.length >= 10
    && (
      String.fromCharCode(...bytes.subarray(0, 6)) === 'GIF87a'
      || String.fromCharCode(...bytes.subarray(0, 6)) === 'GIF89a'
    )
  ) {
    return {
      width: bytes[6] | (bytes[7] << 8),
      height: bytes[8] | (bytes[9] << 8),
    };
  }
  if (
    bytes.length >= 30
    && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF'
    && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP'
  ) {
    const chunk = String.fromCharCode(...bytes.subarray(12, 16));
    if (chunk === 'VP8X') {
      return {
        width: (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)) + 1,
        height: (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) + 1,
      };
    }
    if (chunk === 'VP8 ') {
      return {
        width: ((bytes[26] | (bytes[27] << 8)) & 0x3fff),
        height: ((bytes[28] | (bytes[29] << 8)) & 0x3fff),
      };
    }
    if (chunk === 'VP8L' && bytes.length >= 25) {
      const bits = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1,
      };
    }
  }
  return probeJpegSizeFromBuffer(bytes);
}

export function validateEncodedImageForNativeDecode(
  bytes: Uint8Array,
  encodedByteLimit = MAX_TRUSTED_EMBEDDED_IMAGE_BYTES,
): EncodedImageDimensions {
  if (bytes.byteLength > encodedByteLimit) {
    throw new Error(`Embedded image exceeds ${encodedByteLimit} bytes`);
  }
  const dimensions = probeEncodedImageDimensions(bytes);
  if (!dimensions) {
    throw new Error('Embedded image must be a supported PNG, JPEG, GIF, or WebP image');
  }
  const { width, height } = dimensions;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error('Embedded image has invalid encoded dimensions');
  }
  if (width > MAX_FALLBACK_IMAGE_WIDTH || height > MAX_FALLBACK_IMAGE_HEIGHT) {
    throw new Error(`Embedded image exceeds ${MAX_FALLBACK_IMAGE_WIDTH}x${MAX_FALLBACK_IMAGE_HEIGHT}`);
  }
  if (width * height > MAX_FALLBACK_IMAGE_PIXELS) {
    throw new Error(`Embedded image exceeds ${MAX_FALLBACK_IMAGE_PIXELS} pixels`);
  }
  return dimensions;
}

// The JPEG marker scan stops at 64 KiB and a start-of-frame needs 10 bytes past its marker.
const PROBE_WINDOW_BYTES = 64 * 1024 + 16;

async function readHeader(filePath: string): Promise<Buffer> {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(PROBE_WINDOW_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, PROBE_WINDOW_BYTES, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export async function probeImageMetadata(filePath: string): Promise<MediaMetadataUpdate> {
  try {
    const dimensions = probeEncodedImageDimensions(await readHeader(filePath));
    if (dimensions) return { width: dimensions.width || null, height: dimensions.height || null, duration: null, codec: null };
  } catch {
    // unknown/unsupported images stay null
  }

  return { width: null, height: null, duration: null, codec: null };
}
