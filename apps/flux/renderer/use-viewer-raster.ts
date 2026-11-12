import { useEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import type { Photo } from "@lumacast/photo-model";
import { histogram, clippingPixels, type HistogramData, type PixelReadout } from "./histogram-data";
import type { CropBox } from "./crop";

interface Options {
  photo: Photo;
  composition: boolean;
  compare: boolean;
  crop: CropBox;
  cropRef: MutableRefObject<CropBox>;
  clipping: { shadows: boolean; highlights: boolean };
  img: RefObject<HTMLImageElement | null>;
  /** Latest callbacks, read inside effects that must not re-run when their identity changes. */
  latest: MutableRefObject<{
    onHistogram: (id: string, data: HistogramData | null) => void;
    onSample: (value: PixelReadout) => void;
  }>;
}

/**
 * Decodes the displayed preview to a small raster, publishes its histogram (for
 * the crop when composing) and paints the clipping overlay over the image.
 */
export function useViewerRaster({ photo, composition, compare, crop, cropRef, clipping, img, latest }: Options) {
  const rasterPhoto = useRef("");
  const [raster, setRaster] = useState<ImageData | null>(null);
  const overlay = useRef<HTMLCanvasElement>(null);

  function analyzeImage(element: HTMLImageElement) {
    const canvas = document.createElement("canvas");
    const factor = Math.min(1, 1024 / Math.max(element.naturalWidth, element.naturalHeight));
    canvas.width = Math.max(1, Math.round(element.naturalWidth * factor));
    canvas.height = Math.max(1, Math.round(element.naturalHeight * factor));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    context.drawImage(element, 0, 0, canvas.width, canvas.height);
    rasterPhoto.current = photo.id;
    setRaster(context.getImageData(0, 0, canvas.width, canvas.height));
  }

  useEffect(() => {
    rasterPhoto.current = "";
    setRaster(null);
    latest.current.onHistogram(photo.id, null);
    latest.current.onSample(null);
  }, [photo.id, photo.path, latest]);
  useEffect(() => {
    if (raster && rasterPhoto.current === photo.id)
      latest.current.onHistogram(
        photo.id,
        histogram(
          raster.data,
          raster.width,
          composition && !compare ? cropRef.current : undefined,
        ),
      );
  }, [raster, crop.x, crop.y, crop.width, crop.height, composition, compare, photo.id, cropRef, latest]);
  useEffect(() => {
    const canvas = overlay.current,
      element = img.current;
    if (!canvas || !element || !raster) return;
    canvas.width = raster.width;
    canvas.height = raster.height;
    const ctx = canvas.getContext("2d");
    if (ctx)
      ctx.putImageData(
        new ImageData(
          clippingPixels(raster.data, clipping.shadows, clipping.highlights),
          raster.width,
          raster.height,
        ),
        0,
        0,
      );
    const position = () => {
      canvas.style.left = `${element.offsetLeft}px`;
      canvas.style.top = `${element.offsetTop}px`;
      canvas.style.width = `${element.offsetWidth}px`;
      canvas.style.height = `${element.offsetHeight}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(element);
    if (element.parentElement) observer.observe(element.parentElement);
    return () => observer.disconnect();
  }, [raster, clipping.shadows, clipping.highlights, compare, img]);

  return { raster, overlay, analyzeImage };
}
