import { useCallback, useEffect, useRef, useState } from "react";
import type { Photo, Recipe } from "@lumacast/photo-model";
import { neutralRecipe } from "@lumacast/photo-model";
import type { PreviewPurpose } from "../../shared/desktop-api";
import { LatestPreview } from "../latest-preview";

/** Main caps 1:1 renders at the same edge length, bounding memory on both sides. */
export const FULL_PREVIEW_MAX_DIMENSION = 8192;
export const FIT_PREVIEW_MAX_DIMENSION = 1600;

export type PreviewRequest = (id: string, recipe: Recipe, max?: number, purpose?: PreviewPurpose) => Promise<string>;

interface Frame {
  source: string;
  src: string;
}
interface Request {
  id: string;
  source: string;
  recipe: Recipe;
  compare: boolean;
  full: boolean;
}

/**
 * Preview rendering for the Viewer: coalesces requests to the latest, keeps
 * the original (for Compare) cached per source, and never lets a frame from a
 * different photo or viewing mode reach the screen.
 */
export function usePreviewPipeline({
  photo,
  recipe,
  composition,
  compare,
  full,
  preview,
  onError,
}: {
  photo: Pick<Photo, "id" | "path" | "size">;
  recipe: Recipe;
  composition: boolean;
  compare: boolean;
  full: boolean;
  preview: PreviewRequest;
  onError: (message: string) => void;
}) {
  const [frame, setFrame] = useState<Frame | null>(null);
  const [original, setOriginal] = useState<Frame | null>(null);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<{ requestKey: string; message: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const serial = useRef(0);
  const originalCache = useRef<{ key: string; src: string } | undefined>(undefined);

  // Compare shows the edit without the crop; composition hides it behind the crop UI.
  const renderRecipe = composition && !compare ? { ...recipe, crop: null } : recipe;
  // Content key of the request: a structural identity string, not an equality shortcut.
  const recipeKey = JSON.stringify(renderRecipe);
  const sourceKey = `${photo.id}:${photo.path}:${photo.size}`;
  const context = JSON.stringify([sourceKey, composition, compare, full]);
  const requestKey = JSON.stringify([context, recipeKey, retry]);
  const activeContext = useRef(context);
  activeContext.current = context;
  const activeRequest = useRef(requestKey);
  activeRequest.current = requestKey;
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  // The request effect is keyed on `requestKey`, which already encodes every one of these inputs.
  const requestInputs = useRef({ id: photo.id, sourceKey, renderRecipe, compare, full, context });
  requestInputs.current = { id: photo.id, sourceKey, renderRecipe, compare, full, context };

  const queue = useRef<LatestPreview<Request, { before: string; after: string }> | null>(null);
  if (!queue.current)
    queue.current = new LatestPreview(async (request) => {
      let before = "";
      if (request.compare) {
        if (originalCache.current?.key === request.source) before = originalCache.current.src;
        else {
          before = await previewRef.current(
            request.id,
            neutralRecipe(),
            FIT_PREVIEW_MAX_DIMENSION,
            "compare-original",
          );
          originalCache.current = { key: request.source, src: before };
        }
      }
      const after = await previewRef.current(
        request.id,
        request.recipe,
        request.full ? FULL_PREVIEW_MAX_DIMENSION : FIT_PREVIEW_MAX_DIMENSION,
      );
      return { before, after };
    });

  useEffect(() => {
    setOriginal(null);
  }, [photo.id, composition]);

  useEffect(() => {
    const { id: photoId, sourceKey, renderRecipe, compare, full, context } = requestInputs.current;
    const id = ++serial.current;
    setLoading(true);
    setFailure(null);
    void queue
      .current!.request({ id: photoId, source: sourceKey, recipe: renderRecipe, compare, full })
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
          setFailure({ requestKey, message: String(e) });
          onErrorRef.current(String(e));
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

  /** An explicit comparison starts with a fresh read of the source; it may have been replaced outside Flux. */
  const refreshOriginal = useCallback(() => {
    originalCache.current = undefined;
    setOriginal(null);
  }, []);
  const retryPreview = useCallback(() => {
    originalCache.current = undefined;
    setFailure(null);
    setRetry((value) => value + 1);
  }, []);

  return {
    src: frame?.source === sourceKey ? frame.src : "",
    originalSrc: original?.source === sourceKey ? original.src : "",
    failure: failure?.requestKey === requestKey ? failure : null,
    loading,
    refreshOriginal,
    retryPreview,
  };
}
