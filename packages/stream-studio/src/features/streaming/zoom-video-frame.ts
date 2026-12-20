export interface ZoomVideoFramePlaneLayout {
  offset: number;
  stride: number;
}

const MAX_VIDEO_PIXELS = 3840 * 2160;

/** Reads a canvas frame in its native packed format and reuses storage when possible. */
export async function copyZoomVideoFrame(
  frame: VideoFrame,
  width: number,
  height: number,
  packedBuffer: ArrayBuffer | null,
  outputBuffer: ArrayBuffer | null,
): Promise<{ packed: ArrayBuffer; output: ArrayBuffer }> {
  const format = frame.format;
  if (format !== 'RGBA' && format !== 'BGRA' && format !== 'RGBX' && format !== 'BGRX') {
    throw new Error('Zoom video frames must use RGBA, BGRA, RGBX, or BGRX pixels.');
  }
  const size = frame.allocationSize({ format });
  const packed = packedBuffer?.byteLength === size ? packedBuffer : new ArrayBuffer(size);
  const layout = await frame.copyTo(new Uint8Array(packed), { format });
  const output = convertZoomRgbToI420(new Uint8Array(packed), width, height, format, layout, outputBuffer);
  return { packed, output: output.buffer };
}

/** Converts packed RGB canvas pixels into the full-range BT.601 I420 expected by Zoom. */
export function convertZoomRgbToI420(
  source: Uint8Array,
  width: number,
  height: number,
  format: string,
  layout: readonly ZoomVideoFramePlaneLayout[],
  destination?: ArrayBuffer | null,
): Uint8Array<ArrayBuffer> {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2
    || width % 2 !== 0 || height % 2 !== 0 || width * height > MAX_VIDEO_PIXELS) {
    throw new Error('Zoom video frames must have even dimensions between 2×2 and 3840×2160.');
  }
  if (format !== 'RGBA' && format !== 'BGRA' && format !== 'RGBX' && format !== 'BGRX') {
    throw new Error('Zoom video frames must use RGBA, BGRA, RGBX, or BGRX pixels.');
  }

  const plane = layout[0];
  const rowBytes = width * 4;
  if (!plane || !Number.isSafeInteger(plane.offset) || plane.offset < 0
    || !Number.isSafeInteger(plane.stride) || plane.stride < rowBytes
    || plane.offset + (height - 1) * plane.stride + rowBytes > source.byteLength) {
    throw new Error('Zoom video frame layout does not match its pixel data.');
  }

  const pixelCount = width * height;
  const chromaWidth = width / 2;
  const chromaHeight = height / 2;
  const chromaPlaneSize = chromaWidth * chromaHeight;
  const outputSize = pixelCount + chromaPlaneSize * 2;
  const output = destination?.byteLength === outputSize ? new Uint8Array(destination) : new Uint8Array(outputSize);
  const yPlane = output;
  const uPlaneOffset = pixelCount;
  const vPlaneOffset = pixelCount + chromaPlaneSize;
  const redShift = format === 'RGBA' || format === 'RGBX' ? 0 : 16;
  const blueShift = 16 - redShift;
  const { offset, stride } = plane;
  // Packed reads reduce per-pixel indexing. DataView also handles unaligned
  // offsets and row strides, and the explicit byte order works on any host.
  const pixels = new DataView(source.buffer, source.byteOffset + offset, (height - 1) * stride + rowBytes);

  for (let y = 0; y < height; y += 2) {
    const row0 = y * stride;
    const row1 = row0 + stride;
    const yRow0 = y * width;
    const yRow1 = yRow0 + width;
    const chromaRow = (y / 2) * chromaWidth;

    for (let x = 0; x < width; x += 2) {
      const source0 = row0 + x * 4;
      const source1 = source0 + 4;
      const source2 = row1 + x * 4;
      const source3 = source2 + 4;

      const pixel0 = pixels.getUint32(source0, true);
      const pixel1 = pixels.getUint32(source1, true);
      const pixel2 = pixels.getUint32(source2, true);
      const pixel3 = pixels.getUint32(source3, true);
      const red0 = (pixel0 >>> redShift) & 255;
      const green0 = (pixel0 >>> 8) & 255;
      const blue0 = (pixel0 >>> blueShift) & 255;
      const red1 = (pixel1 >>> redShift) & 255;
      const green1 = (pixel1 >>> 8) & 255;
      const blue1 = (pixel1 >>> blueShift) & 255;
      const red2 = (pixel2 >>> redShift) & 255;
      const green2 = (pixel2 >>> 8) & 255;
      const blue2 = (pixel2 >>> blueShift) & 255;
      const red3 = (pixel3 >>> redShift) & 255;
      const green3 = (pixel3 >>> 8) & 255;
      const blue3 = (pixel3 >>> blueShift) & 255;

      yPlane[yRow0 + x] = (red0 * 19595 + green0 * 38470 + blue0 * 7471 + 32768) >> 16;
      yPlane[yRow0 + x + 1] = (red1 * 19595 + green1 * 38470 + blue1 * 7471 + 32768) >> 16;
      yPlane[yRow1 + x] = (red2 * 19595 + green2 * 38470 + blue2 * 7471 + 32768) >> 16;
      yPlane[yRow1 + x + 1] = (red3 * 19595 + green3 * 38470 + blue3 * 7471 + 32768) >> 16;

      const redSum = red0 + red1 + red2 + red3;
      const greenSum = green0 + green1 + green2 + green3;
      const blueSum = blue0 + blue1 + blue2 + blue3;
      const chromaIndex = chromaRow + x / 2;
      const u = 128 + ((-11059 * redSum - 21709 * greenSum + 32768 * blueSum + 131072) >> 18);
      const v = 128 + ((32768 * redSum - 27439 * greenSum - 5329 * blueSum + 131072) >> 18);
      // Full-range RGB inputs keep these values in [1, 256].
      output[uPlaneOffset + chromaIndex] = Math.min(255, u);
      output[vPlaneOffset + chromaIndex] = Math.min(255, v);
    }
  }

  return output;
}
