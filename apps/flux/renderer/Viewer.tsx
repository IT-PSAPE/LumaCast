import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { Photo, Recipe } from "@lumacast/photo-model";
import { usePreviewPipeline } from "./hooks/use-preview-pipeline";
import { Button } from "@lumacast/ui";
import { samplePixel, type HistogramData, type PixelReadout } from "./histogram-data";
import { fullCrop, resizeCrop, sameCrop, type CropBox } from "./crop";
import { CropOverlay } from "./crop-overlay";
import { useViewerRaster } from "./use-viewer-raster";
import { ViewerToolbar } from "./viewer-toolbar";
export function Viewer({
  onHistogram,
  onSample,
  clipping,
  photo,
  recipe,
  preview,
  onCrop,
  onError,
  composition,
  aspect,
  locked,
  previous,
  next,
  canPrevious,
  canNext,
  busy,
  onAction,
}: {
  onHistogram: (id: string, data: HistogramData | null) => void;
  onSample: (value: PixelReadout) => void;
  clipping: { shadows: boolean; highlights: boolean };
  busy: boolean;
  onAction: (name: string) => void;
  photo: Photo;
  recipe: Recipe;
  preview: (id: string, recipe: Recipe, max?: number, purpose?: "compare-original") => Promise<string>;
  onCrop: (
    crop: Recipe["crop"],
    photoId?: string,
    revision?: number,
  ) => void;
  onError: (message: string) => void;
  composition: boolean;
  aspect: string;
  locked: boolean;
  previous: () => void;
  next: () => void;
  canPrevious: boolean;
  canNext: boolean;
}) {
  const [compare, setCompare] = useState(false);
  const [zoom, setZoom] = useState(1),
    [pan, setPan] = useState({ x: 0, y: 0 }),
    [full, setFull] = useState(false);
  const [crop, setCrop] = useState<CropBox>(recipe.crop ?? fullCrop);
  const img = useRef<HTMLImageElement>(null),
    pixelFit = useRef(false);
  const drag = useRef<{
    photoId: string;
    revision: number;
    x: number;
    y: number;
    rect: DOMRect;
    box: CropBox;
    handle: string;
    ratio: number;
    pan: typeof pan;
  } | null>(null);
  const cropRef = useRef(crop);
  cropRef.current = crop;
  // Latest props read inside effects that must not re-run when these change identity.
  const latest = useRef({ onCrop, onHistogram, onSample, recipeCrop: recipe.crop });
  latest.current = { onCrop, onHistogram, onSample, recipeCrop: recipe.crop };
  const lastAspect = useRef(aspect);
  useEffect(() => {
    setCrop(latest.current.recipeCrop ?? fullCrop);
  }, [photo.id, recipe.crop?.x, recipe.crop?.y, recipe.crop?.width, recipe.crop?.height]);
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setCompare(false);
    setFull(false);
  }, [photo.id, composition]);
  useEffect(() => {
    if (lastAspect.current === aspect) return;
    lastAspect.current = aspect;
    if (!composition || aspect === "free" || !img.current) return;
    const ratio =
      aspect === "original"
        ? 1
        : (Number(aspect) * img.current.naturalHeight) /
          img.current.naturalWidth;
    const width = Math.min(1, ratio),
      height = Math.min(1, 1 / ratio);
    const box = { x: (1 - width) / 2, y: (1 - height) / 2, width, height };
    setCrop(box);
    latest.current.onCrop(box);
  }, [aspect, composition]);
  const {
    src: currentSrc,
    originalSrc: currentOriginal,
    failure: currentFailure,
    loading,
    refreshOriginal,
    retryPreview,
  } = usePreviewPipeline({ photo, recipe, composition, compare, full, preview, onError });
  const { raster, overlay, analyzeImage } = useViewerRaster({
    photo,
    composition,
    compare,
    crop,
    cropRef,
    clipping,
    img,
    latest,
  });
  function down(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !img.current) return;
    const handle = (e.target as HTMLElement).closest<HTMLElement>(
      "[data-handle]",
    )?.dataset.handle;
    if (composition && !compare && !handle) return;
    const box = cropRef.current;
    drag.current = {
      photoId: photo.id,
      revision: photo.revision,
      x: e.clientX,
      y: e.clientY,
      rect: img.current.getBoundingClientRect(),
      box,
      handle: handle ?? "pan",
      ratio: locked ? box.width / box.height : 0,
      pan,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    if (img.current && raster) {
      const bounds = img.current.getBoundingClientRect();
      onSample(
        samplePixel(
          raster.data,
          raster.width,
          raster.height,
          (e.clientX - bounds.left) / bounds.width,
          (e.clientY - bounds.top) / bounds.height,
        ),
      );
    }
    const d = drag.current;
    if (!d) return;
    if (d.photoId !== photo.id) return;
    if (d.handle === "pan")
      setPan({ x: d.pan.x + e.clientX - d.x, y: d.pan.y + e.clientY - d.y });
    else {
      const box = resizeCrop(
        d.box,
        d.handle,
        (e.clientX - d.x) / d.rect.width,
        (e.clientY - d.y) / d.rect.height,
        d.ratio,
      );
      cropRef.current = box;
      setCrop(box);
    }
  }
  function fit() {
    pixelFit.current = false;
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }
  return (
    <div className="viewer flex min-h-0 flex-1 flex-col">
      <ViewerToolbar
        photo={photo}
        busy={busy}
        canPrevious={canPrevious}
        canNext={canNext}
        previous={previous}
        next={next}
        compare={compare}
        zoom={zoom}
        zoomDisabled={composition || compare}
        onAction={onAction}
        onToggleCompare={() => {
          if (!compare) refreshOriginal();
          setCompare(!compare);
          fit();
        }}
        onZoomOut={() => setZoom((z) => Math.max(0.25, z / 1.25))}
        onZoomIn={() => setZoom((z) => Math.min(8, z * 1.25))}
        onActualSize={() => {
          pixelFit.current = true;
          setFull(true);
          if (img.current) {
            setZoom(img.current.naturalWidth / (img.current.getBoundingClientRect().width / zoom));
            if (full) pixelFit.current = false;
          }
        }}
        onFit={fit}
      />
      <div
        className={`canvas ${composition && !compare ? "cropping" : ""} ${compare ? "comparing" : ""}`}
        onPointerDown={down}
        onPointerMove={move}
        onPointerLeave={() => onSample(null)}
        onPointerUp={() => {
          const currentDrag = drag.current;
          if (
            currentDrag &&
            currentDrag.photoId === photo.id &&
            currentDrag.revision === photo.revision &&
            currentDrag.handle !== "pan" &&
            !sameCrop(currentDrag.box, cropRef.current)
          ) {
            onCrop(cropRef.current, currentDrag.photoId, currentDrag.revision);
          } else if (
            currentDrag &&
            (currentDrag.photoId !== photo.id ||
              currentDrag.revision !== photo.revision)
          ) {
            const currentCrop = recipe.crop ?? fullCrop;
            cropRef.current = currentCrop;
            setCrop(currentCrop);
          }
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
          setCrop(recipe.crop ?? fullCrop);
        }}
        onWheel={(e) => {
          if (!composition && !compare)
            setZoom((z) =>
              Math.max(0.25, Math.min(8, z * (e.deltaY > 0 ? 0.9 : 1.1))),
            );
        }}
      >
        {compare && currentOriginal && (
          <figure className="compare-pane">
            <figcaption>Original</figcaption>
            <img
              src={currentOriginal}
              alt={`Original ${photo.name}`}
              draggable={false}
            />
          </figure>
        )}
        {currentSrc ? (
          <div
            className={compare ? "compare-pane" : "image-wrap"}
            style={
              compare
                ? undefined
                : {
                    transform: `translate(${pan.x}px,${pan.y}px) scale(${zoom})`,
                  }
            }
          >
            {compare && <div className="text-secondary label-xs">Edited</div>}
            <img
              ref={img}
              src={currentSrc}
              alt={compare ? `Edited ${photo.name}` : photo.name}
              draggable={false}
              // Anonymous CORS keeps the canvas readable for the histogram now
              // that frames arrive as lumaflux:// URLs rather than data URLs.
              crossOrigin="anonymous"
              onLoad={(e) => {
                analyzeImage(e.currentTarget);
                if (pixelFit.current) {
                  setZoom(
                    e.currentTarget.naturalWidth /
                      (e.currentTarget.getBoundingClientRect().width / zoom),
                  );
                  setPan({ x: 0, y: 0 });
                  pixelFit.current = false;
                }
              }}
            />
            <canvas
              ref={overlay}
              className="clipping-overlay"
              aria-hidden="true"
              data-active={clipping.shadows || clipping.highlights}
            />
            {composition && !compare && (
              <CropOverlay
                crop={crop}
                onResize={(handle, dx, dy) =>
                  onCrop(
                    resizeCrop(crop, handle, dx, dy, locked ? crop.width / crop.height : 0),
                    photo.id,
                    photo.revision,
                  )
                }
              />
            )}
          </div>
        ) : (
          photo.missing ? (
            <div role="alert" className="flex flex-col items-center gap-2 text-sm text-primary">
              <strong>Original missing</strong>
              <span className="text-tertiary label-xs">{photo.path}</span>
              <Button size="sm" disabled={busy} onClick={() => onAction("relink")}>
                Locate…
              </Button>
            </div>
          ) : (
            <p className="text-tertiary">
              {loading ? "Rendering preview…" : "Preview unavailable."}
            </p>
          )
        )}
        {loading && currentSrc && (
          <span className="canvas-status pointer-events-none absolute bottom-3.5 right-3.5 rounded-control bg-surface-floating px-2 py-1 text-secondary text-annotation">Rendering…</span>
        )}
        {currentFailure && (
          <div
            role="alert"
            className="absolute inset-x-4 top-4 z-10 flex items-center justify-between gap-3 rounded-control border border-primary bg-secondary px-3 py-2 text-sm text-primary shadow-md"
            title={currentFailure.message}
          >
            <span className="min-w-0 truncate">
              {currentSrc
                ? "Preview update failed."
                : "Couldn’t render this preview."}
            </span>
            <Button
              size="sm"
              onClick={retryPreview}
            >
              Retry preview
            </Button>
            {!photo.missing && (
              <Button size="sm" disabled={busy} onClick={() => onAction("relink")}>
                Relink original
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
