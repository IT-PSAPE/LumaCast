import { useEffect, useState } from "react";

const UNMEASURED_LIMIT = 120;

export interface GridWindowInput {
  count: number;
  /** Viewport size and scroll offset, in px. A zero width means "not measured": render everything. */
  width: number;
  height: number;
  scrollTop: number;
  /** Minimum tile width (the grid is `repeat(auto-fill, minmax(min, 1fr))`). */
  minTile: number;
  gap: number;
  padding: number;
  /** Tile media aspect (width / height). */
  aspect: number;
  /** Height of everything under the media (caption, borders). */
  extra: number;
  overscanRows?: number;
}
export interface GridWindow {
  cols: number;
  rowHeight: number;
  tileHeight: number;
  /** Half-open range of item indexes to render. */
  start: number;
  end: number;
  /** Space standing in for the rows before and after the rendered ones. */
  padTop: number;
  padBottom: number;
}

/** Which tiles of a CSS grid with uniform rows are near the viewport. */
export function gridWindow(input: GridWindowInput): GridWindow {
  const { count, width, height, scrollTop, minTile, gap, padding, aspect, extra } = input;
  const overscan = input.overscanRows ?? 2;
  if (width <= 0 || height <= 0) {
    // Not measured yet (first paint, or no layout): a small first window for big libraries.
    return { cols: 1, rowHeight: 0, tileHeight: 0, start: 0, end: Math.min(count, UNMEASURED_LIMIT), padTop: 0, padBottom: 0 };
  }
  const cols = Math.max(1, Math.floor((width - 2 * padding + gap) / (minTile + gap)));
  const tileWidth = (width - 2 * padding - (cols - 1) * gap) / cols;
  const tileHeight = tileWidth / aspect + extra;
  const rowHeight = tileHeight + gap;
  const rows = Math.ceil(count / cols);
  const firstRow = Math.max(0, Math.floor((scrollTop - padding) / rowHeight) - overscan);
  const lastRow = Math.min(rows - 1, Math.ceil((scrollTop + height - padding) / rowHeight) + overscan);
  return {
    cols,
    rowHeight,
    tileHeight,
    start: Math.min(count, firstRow * cols),
    end: Math.min(count, (lastRow + 1) * cols),
    padTop: firstRow * rowHeight,
    padBottom: Math.max(0, rows - 1 - lastRow) * rowHeight,
  };
}

export interface StripWindow {
  start: number;
  end: number;
  padStart: number;
  padEnd: number;
}

/** Which items of a one-row strip with fixed-size items are near the viewport. */
export function stripWindow(input: {
  count: number;
  width: number;
  scrollLeft: number;
  itemSize: number;
  gap: number;
  padding: number;
  overscan?: number;
}): StripWindow {
  const { count, width, scrollLeft, itemSize, gap, padding } = input;
  if (width <= 0) return { start: 0, end: Math.min(count, UNMEASURED_LIMIT), padStart: 0, padEnd: 0 };
  const overscan = input.overscan ?? 6;
  const pitch = itemSize + gap;
  const start = Math.max(0, Math.floor((scrollLeft - padding) / pitch) - overscan);
  const end = Math.min(count, Math.ceil((scrollLeft + width - padding) / pitch) + overscan);
  return { start, end, padStart: start * pitch, padEnd: Math.max(0, count - end) * pitch };
}

export interface ViewportMetrics {
  width: number;
  height: number;
  scrollLeft: number;
  scrollTop: number;
}

/**
 * Size and scroll offset of a scrolling element. Scroll offsets are bucketed so
 * a window only re-renders when it could actually change.
 */
export function useViewportMetrics(viewport: HTMLElement | null, bucket: number): ViewportMetrics {
  const [metrics, setMetrics] = useState<ViewportMetrics>({ width: 0, height: 0, scrollLeft: 0, scrollTop: 0 });
  useEffect(() => {
    if (!viewport) return;
    const read = () => {
      const next = {
        width: viewport.clientWidth,
        height: viewport.clientHeight,
        scrollLeft: Math.floor(viewport.scrollLeft / bucket) * bucket,
        scrollTop: Math.floor(viewport.scrollTop / bucket) * bucket,
      };
      setMetrics((previous) =>
        previous.width === next.width &&
        previous.height === next.height &&
        previous.scrollLeft === next.scrollLeft &&
        previous.scrollTop === next.scrollTop
          ? previous
          : next,
      );
    };
    read();
    viewport.addEventListener("scroll", read, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(read);
    observer?.observe(viewport);
    return () => {
      viewport.removeEventListener("scroll", read);
      observer?.disconnect();
    };
  }, [viewport, bucket]);
  return metrics;
}
