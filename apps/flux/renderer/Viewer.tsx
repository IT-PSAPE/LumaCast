import { useEffect, useRef, useState, type PointerEvent } from "react";
import {
  Maximize,
  ZoomIn,
  ZoomOut,
  Columns2,
  ChevronLeft,
  ChevronRight,
  Undo2,
  Redo2,
  RefreshCcw,
} from "lucide-react";
import type { Photo, Recipe } from "@lumacast/photo-model";
import { neutralRecipe } from "@lumacast/photo-model";
import { LatestPreview } from "./latest-preview";
import { ReacstButton, Toolbar } from "@lumacast/ui";
import {
  histogram,
  clippingPixels,
  samplePixel,
  type HistogramData,
  type PixelReadout,
} from "./histogram-data";
import { fullCrop, resizeCrop, sameCrop, type CropBox } from "./crop";
import { primaryShortcutLabel } from "./shortcuts";
// Main caps 1:1 renders at the same edge length, bounding memory on both sides.
const FULL_PREVIEW_MAX_DIMENSION = 8192;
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
  preview: (id: string, recipe: Recipe, max?: number) => Promise<string>;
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
  const [frame, setFrame] = useState<{
    source: string;
    src: string;
  } | null>(null),
    [original, setOriginal] = useState<{
      source: string;
      src: string;
    } | null>(null),
    [compare, setCompare] = useState(false),
    [loading, setLoading] = useState(false);
  const [previewFailure, setPreviewFailure] = useState<{
    requestKey: string;
    message: string;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const [zoom, setZoom] = useState(1),
    [pan, setPan] = useState({ x: 0, y: 0 }),
    [full, setFull] = useState(false);
  const [crop, setCrop] = useState<CropBox>(recipe.crop ?? fullCrop);
  const rasterPhoto = useRef("");
  const [raster, setRaster] = useState<ImageData | null>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  function analyzeImage(element: HTMLImageElement) {
    const canvas = document.createElement("canvas");
    const factor = Math.min(
      1,
      1024 / Math.max(element.naturalWidth, element.naturalHeight),
    );
    canvas.width = Math.max(1, Math.round(element.naturalWidth * factor));
    canvas.height = Math.max(1, Math.round(element.naturalHeight * factor));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    context.drawImage(element, 0, 0, canvas.width, canvas.height);
    rasterPhoto.current = photo.id;
    setRaster(context.getImageData(0, 0, canvas.width, canvas.height));
  }
  const img = useRef<HTMLImageElement>(null),
    serial = useRef(0),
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
  const lastAspect = useRef(aspect);
  useEffect(() => {
    setCrop(recipe.crop ?? fullCrop);
  }, [photo.id, recipe.crop?.x, recipe.crop?.y, recipe.crop?.width, recipe.crop?.height]);
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setCompare(false);
    setFull(false);
    setOriginal(null);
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
    onCrop(box);
  }, [aspect, composition]);
  const renderRecipe =
    composition && !compare ? { ...recipe, crop: null } : recipe;
  // Content key of the request: a structural identity string, not an equality shortcut.
  const recipeKey = JSON.stringify(renderRecipe);
  const sourceKey = `${photo.id}:${photo.path}:${photo.size}`;
  const context = JSON.stringify([
    sourceKey,
    composition,
    compare,
    full,
  ]);
  const requestKey = JSON.stringify([context, recipeKey, retry]);
  const activeContext = useRef(context);
  activeContext.current = context;
  const activeRequest = useRef(requestKey);
  activeRequest.current = requestKey;
  const currentSrc = frame?.source === sourceKey ? frame.src : "";
  const currentOriginal =
    original?.source === sourceKey ? original.src : "";
  const currentFailure =
    previewFailure?.requestKey === requestKey ? previewFailure : null;
  const originalCache = useRef<{ key: string; src: string } | undefined>(
    undefined,
  );
  type Request = {
    id: string;
    source: string;
    recipe: Recipe;
    compare: boolean;
    full: boolean;
  };
  const queue = useRef<LatestPreview<
    Request,
    { before: string; after: string }
  > | null>(null);
  if (!queue.current)
    queue.current = new LatestPreview(async (request) => {
      let before = "";
      if (request.compare) {
        if (originalCache.current?.key === request.source)
          before = originalCache.current.src;
        else {
          before = await preview(request.id, neutralRecipe(), 1600);
          originalCache.current = { key: request.source, src: before };
        }
      }
      const after = await preview(
        request.id,
        request.recipe,
        request.full ? FULL_PREVIEW_MAX_DIMENSION : 1600,
      );
      return { before, after };
    });
  useEffect(() => {
    const id = ++serial.current;
    setLoading(true);
    setPreviewFailure(null);
    void queue
      .current!.request({
        id: photo.id,
        source: sourceKey,
        recipe: renderRecipe,
        compare,
        full,
      })
      .then(({ before, after }) => {
        // Show completed frames while dragging; coalesce waiting work, not visible feedback.
        // A different photo or viewing mode must never receive a stale frame.
        if (activeContext.current === context) {
          setOriginal({ source: sourceKey, src: before });
          setFrame({ source: sourceKey, src: after });
        }
      })
      .catch((e) => {
        if (
          serial.current === id &&
          activeContext.current === context &&
          activeRequest.current === requestKey &&
          !String(e).includes("SUPERSEDED")
        ) {
          setPreviewFailure({ requestKey, message: String(e) });
          onError(String(e));
        }
      })
      .finally(() => {
        if (serial.current === id) setLoading(false);
      });
  }, [requestKey]);
  useEffect(
    () => () => {
      activeContext.current = "";
      serial.current++;
    },
    [],
  );
  useEffect(() => {
    rasterPhoto.current = "";
    setRaster(null);
    onHistogram(photo.id, null);
    onSample(null);
  }, [photo.id, photo.path]);
  useEffect(() => {
    if (raster && rasterPhoto.current === photo.id)
      onHistogram(
        photo.id,
        histogram(
          raster.data,
          raster.width,
          composition && !compare ? crop : undefined,
        ),
      );
  }, [raster, crop.x, crop.y, crop.width, crop.height, composition, compare, photo.id]);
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
  }, [raster, clipping.shadows, clipping.highlights, compare]);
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
    <div className="viewer">
      <Toolbar size="sm" label="Viewer tools">
        <Toolbar.Group label="Edit history">
          <ReacstButton.Icon
            size="sm"
            title={`Undo (${primaryShortcutLabel(window.lumaflux?.platform, "Z")})`}
            aria-label="Undo"
            disabled={!photo.history.length || busy}
            onClick={() => onAction("undo")}
          >
            <Undo2 size={14} />
          </ReacstButton.Icon>
          <ReacstButton.Icon
            size="sm"
            title={`Redo (${primaryShortcutLabel(window.lumaflux?.platform, "Z", true)})`}
            aria-label="Redo"
            disabled={!photo.future.length || busy}
            onClick={() => onAction("redo")}
          >
            <Redo2 size={14} />
          </ReacstButton.Icon>
          <ReacstButton.Icon
            size="sm"
            title="Reset edits"
            aria-label="Reset edits"
            disabled={busy}
            onClick={() => onAction("reset_edits")}
          >
            <RefreshCcw size={14} />
          </ReacstButton.Icon>
        </Toolbar.Group>
        <ReacstButton.Icon
          size="sm"
          aria-label="Previous photo"
          disabled={!canPrevious}
          onClick={previous}
        >
          <ChevronLeft size={14} />
        </ReacstButton.Icon>
        <ReacstButton.Icon size="sm" aria-label="Next photo" disabled={!canNext} onClick={next}>
          <ChevronRight size={14} />
        </ReacstButton.Icon>
        <Toolbar.Spacer />
        <ReacstButton
          size="sm"
          pressed={compare}
          onClick={() => {
            if (!compare) {
              // An explicit comparison starts with a fresh read of the source;
              // it may have been replaced outside Flux since the last session.
              originalCache.current = undefined;
              setOriginal(null);
            }
            setCompare(!compare);
            fit();
          }}
        >
          <Columns2 size={13} />
          Compare
        </ReacstButton>
        <ReacstButton.Icon
          size="sm"
          aria-label="Zoom out"
          disabled={composition || compare}
          onClick={() => setZoom((z) => Math.max(0.25, z / 1.25))}
        >
          <ZoomOut size={14} />
        </ReacstButton.Icon>
        <span className="zoom-label">{Math.round(zoom * 100)}%</span>
        <ReacstButton.Icon
          size="sm"
          aria-label="Zoom in"
          disabled={composition || compare}
          onClick={() => setZoom((z) => Math.min(8, z * 1.25))}
        >
          <ZoomIn size={14} />
        </ReacstButton.Icon>
        <ReacstButton
          size="sm"
          disabled={composition || compare}
          onClick={() => {
            pixelFit.current = true;
            setFull(true);
            if (img.current) {
              setZoom(
                img.current.naturalWidth /
                  (img.current.getBoundingClientRect().width / zoom),
              );
              if (full) pixelFit.current = false;
            }
          }}
        >
          1:1
        </ReacstButton>
        <ReacstButton size="sm" onClick={fit}>
          <Maximize size={13} />
          Fit
        </ReacstButton>
      </Toolbar>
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
            {compare && <div className="compare-label">Edited</div>}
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
              <div
                className="crop-rectangle"
                data-handle="move"
                style={{
                  left: `${crop.x * 100}%`,
                  top: `${crop.y * 100}%`,
                  width: `${crop.width * 100}%`,
                  height: `${crop.height * 100}%`,
                }}
              >
                <i />
                <i />
                {["n", "ne", "e", "se", "s", "sw", "w", "nw"].map((h) => (
                  <button
                    key={h}
                    data-handle={h}
                    className={`crop-handle handle-${h}`}
                    aria-label={`Resize crop ${h}`}
                    onKeyDown={(e) => {
                      const delta = e.shiftKey ? 0.02 : 0.005;
                      const dx =
                        e.key === "ArrowLeft"
                          ? -delta
                          : e.key === "ArrowRight"
                            ? delta
                            : 0;
                      const dy =
                        e.key === "ArrowUp"
                          ? -delta
                          : e.key === "ArrowDown"
                            ? delta
                            : 0;
                      if (dx || dy) {
                        e.preventDefault();
                        onCrop(
                          resizeCrop(
                            crop,
                            h,
                            dx,
                            dy,
                            locked ? crop.width / crop.height : 0,
                          ),
                          photo.id,
                          photo.revision,
                        );
                      }
                    }}
                  />
                ))}
              </div>
            )}
          </div>
        ) : (
          photo.missing ? (
            <div role="alert" className="flex flex-col items-center gap-2 text-sm text-primary">
              <strong>Original missing</strong>
              <span className="muted small">{photo.path}</span>
              <ReacstButton size="sm" disabled={busy} onClick={() => onAction("relink")}>
                Locate…
              </ReacstButton>
            </div>
          ) : (
            <p className="muted">
              {loading ? "Rendering preview…" : "Preview unavailable."}
            </p>
          )
        )}
        {loading && currentSrc && (
          <span className="canvas-status">Rendering…</span>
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
            <ReacstButton
              size="sm"
              onClick={() => {
                originalCache.current = undefined;
                setPreviewFailure(null);
                setRetry((value) => value + 1);
              }}
            >
              Retry preview
            </ReacstButton>
            {!photo.missing && (
              <ReacstButton size="sm" disabled={busy} onClick={() => onAction("relink")}>
                Relink original
              </ReacstButton>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
