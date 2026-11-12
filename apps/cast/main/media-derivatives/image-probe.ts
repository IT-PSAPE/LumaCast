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

async function readBytes(filePath: string, length: number, position = 0): Promise<Buffer> {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const result = await handle.read(buffer, 0, length, position);
    return buffer.subarray(0, result.bytesRead);
  } finally {
    await handle.close();
  }
}

async function probeJpegSize(filePath: string): Promise<{ width: number; height: number } | null> {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const initial = Buffer.alloc(2);
    const opened = await handle.read(initial, 0, 2, 0);
    if (opened.bytesRead < 2 || initial[0] !== 0xff || initial[1] !== 0xd8) return null;
    let offset = 2;
    while (offset < 64 * 1024) {
      const markerHeader = Buffer.alloc(4);
      const result = await handle.read(markerHeader, 0, 4, offset);
      if (result.bytesRead < 4) return null;
      if (markerHeader[0] !== 0xff) return null;
      const marker = markerHeader[1];
      const segmentLength = markerHeader.readUInt16BE(2);
      if (segmentLength < 2) return null;
      if (
        (marker >= 0xc0 && marker <= 0xc3)
        || (marker >= 0xc5 && marker <= 0xc7)
        || (marker >= 0xc9 && marker <= 0xcb)
        || (marker >= 0xcd && marker <= 0xcf)
      ) {
        const sof = Buffer.alloc(5);
        const sofResult = await handle.read(sof, 0, 5, offset + 5);
        if (sofResult.bytesRead < 5) return null;
        return {
          height: sof.readUInt16BE(0),
          width: sof.readUInt16BE(2),
        };
      }
      offset += 2 + segmentLength;
    }
    return null;
  } finally {
    await handle.close();
  }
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

export async function probeImageMetadata(filePath: string): Promise<MediaMetadataUpdate> {
  try {
    const header = await readBytes(filePath, 64, 0);
    if (header.length >= 24 && header.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
      return {
        width: header.readUInt32BE(16) || null,
        height: header.readUInt32BE(20) || null,
        duration: null,
        codec: null,
      };
    }
    if (header.length >= 10 && (header.subarray(0, 6).toString('ascii') === 'GIF87a' || header.subarray(0, 6).toString('ascii') === 'GIF89a')) {
      return {
        width: header.readUInt16LE(6) || null,
        height: header.readUInt16LE(8) || null,
        duration: null,
        codec: null,
      };
    }
    if (header.length >= 30 && header.subarray(0, 4).toString('ascii') === 'RIFF' && header.subarray(8, 12).toString('ascii') === 'WEBP') {
      const chunk = header.subarray(12, 16).toString('ascii');
      if (chunk === 'VP8X' && header.length >= 30) {
        return {
          width: header.readUIntLE(24, 3) + 1 || null,
          height: header.readUIntLE(27, 3) + 1 || null,
          duration: null,
          codec: null,
        };
      }
      if (chunk === 'VP8 ' && header.length >= 30) {
        return {
          width: (header.readUInt16LE(26) & 0x3fff) || null,
          height: (header.readUInt16LE(28) & 0x3fff) || null,
          duration: null,
          codec: null,
        };
      }
      if (chunk === 'VP8L' && header.length >= 25) {
        const bits = header.readUInt32LE(21);
        return {
          width: ((bits & 0x3fff) + 1) || null,
          height: ((((bits >> 14) & 0x3fff)) + 1) || null,
          duration: null,
          codec: null,
        };
      }
    }
    const jpeg = await probeJpegSize(filePath);
    if (jpeg) {
      return { width: jpeg.width || null, height: jpeg.height || null, duration: null, codec: null };
    }
  } catch {
    // unknown/unsupported images stay null
  }

  return { width: null, height: null, duration: null, codec: null };
}
