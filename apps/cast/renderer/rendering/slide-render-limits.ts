// Match the project's bounded scene buffers and media derivative raster limits.
export const MAX_SLIDE_RASTER_DIMENSION = 8192;
export const MAX_SLIDE_RASTER_PIXELS = 16_777_216;

export function isSlideRasterSize(width: number, height: number): boolean {
  return Number.isSafeInteger(width) && Number.isSafeInteger(height)
    && width > 0 && height > 0
    && width <= MAX_SLIDE_RASTER_DIMENSION && height <= MAX_SLIDE_RASTER_DIMENSION
    && width * height <= MAX_SLIDE_RASTER_PIXELS;
}

export function isEncodedSlideImage(dataUrl: string): boolean {
  return /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]/.test(dataUrl);
}
