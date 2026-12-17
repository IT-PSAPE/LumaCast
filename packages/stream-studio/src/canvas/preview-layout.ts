export interface PreviewSize {
  width: number;
  height: number;
}

const MIN_PREVIEW_RENDER_SCALE = 0.1;

export function fitPreviewSize(
  availableWidth: number,
  availableHeight: number,
  outputWidth: number,
  outputHeight: number,
): PreviewSize {
  if (![availableWidth, availableHeight, outputWidth, outputHeight].every((value) => Number.isFinite(value) && value > 0)) {
    return { width: 0, height: 0 };
  }

  const outputAspectRatio = outputWidth / outputHeight;
  const width = Math.min(availableWidth, availableHeight * outputAspectRatio);
  return { width, height: width / outputAspectRatio };
}

/** Keeps the Preview backing bitmap close to its visible physical-pixel size. */
export function previewRenderScale(preview: PreviewSize, output: PreviewSize, devicePixelRatio: number): number {
  if (![preview.width, preview.height, output.width, output.height].every((value) => Number.isFinite(value) && value > 0)) return 1;
  const pixelRatio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const displayScale = Math.min(preview.width * pixelRatio / output.width, preview.height * pixelRatio / output.height);
  return Math.max(MIN_PREVIEW_RENDER_SCALE, Math.min(1, displayScale));
}

/** Watches both window-size and display-resolution changes; the query is re-armed for the latest DPR. */
export function observeDevicePixelRatio(onChange: (ratio: number) => void): () => void {
  let lastRatio = Number.NaN;
  let query: MediaQueryList | null = null;
  const readRatio = () => {
    const ratio = window.devicePixelRatio;
    return Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
  };
  const handleChange = () => {
    const ratio = readRatio();
    if (ratio !== lastRatio) {
      lastRatio = ratio;
      onChange(ratio);
    }
    query?.removeEventListener('change', handleChange);
    query = null;
    if (typeof window.matchMedia !== 'function') return;
    try {
      query = window.matchMedia(`(resolution: ${ratio}dppx)`);
      query.addEventListener('change', handleChange, { once: true });
    } catch {
      query = null;
    }
  };

  window.addEventListener('resize', handleChange);
  handleChange();
  return () => {
    window.removeEventListener('resize', handleChange);
    query?.removeEventListener('change', handleChange);
    query = null;
  };
}
