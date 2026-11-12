import { describe, expect, it } from "vitest";
import { gridWindow, stripWindow } from "../../../../apps/flux/renderer/workspace/virtual-window";

const base = { minTile: 190, gap: 12, padding: 12, aspect: 1.4, extra: 30 };

describe("gridWindow", () => {
  it("renders a small first window until the viewport is measured", () => {
    expect(gridWindow({ ...base, count: 10_000, width: 0, height: 0, scrollTop: 0 })).toMatchObject({ start: 0, end: 120, padTop: 0 });
    expect(gridWindow({ ...base, count: 5, width: 0, height: 0, scrollTop: 0 }).end).toBe(5);
  });

  it("mounts only the rows near the viewport and stands in for the rest with spacers", () => {
    const w = gridWindow({ ...base, count: 10_000, width: 1200, height: 800, scrollTop: 0 });
    expect(w.cols).toBe(Math.floor((1200 - 24 + 12) / 202));
    expect(w.end - w.start).toBeLessThan(80);
    expect(w.start).toBe(0);
    const total = w.padTop + w.padBottom + Math.ceil((w.end - w.start) / w.cols) * w.rowHeight;
    expect(total).toBeCloseTo(Math.ceil(10_000 / w.cols) * w.rowHeight, 3);
  });

  it("keeps the spacers exact at any scroll position and covers the visible rows", () => {
    const rows = (count: number, cols: number) => Math.ceil(count / cols);
    for (const scrollTop of [0, 1234, 50_000, 400_000]) {
      const w = gridWindow({ ...base, count: 10_000, width: 1200, height: 800, scrollTop });
      const rendered = Math.ceil((w.end - w.start) / w.cols);
      expect(w.padTop + w.padBottom + rendered * w.rowHeight).toBeCloseTo(rows(10_000, w.cols) * w.rowHeight, 3);
      const firstVisibleRow = Math.floor(Math.max(0, scrollTop - base.padding) / w.rowHeight);
      expect(Math.floor(w.start / w.cols)).toBeLessThanOrEqual(firstVisibleRow);
      expect(Math.ceil(w.end / w.cols)).toBeGreaterThanOrEqual(Math.floor((scrollTop + 800) / w.rowHeight));
    }
  });

  it("handles an empty library and a single column", () => {
    expect(gridWindow({ ...base, count: 0, width: 1200, height: 800, scrollTop: 0 })).toMatchObject({ start: 0, end: 0 });
    expect(gridWindow({ ...base, count: 50, width: 100, height: 800, scrollTop: 0 }).cols).toBe(1);
  });
});

describe("stripWindow", () => {
  it("windows a long filmstrip and preserves total width", () => {
    const w = stripWindow({ count: 10_000, width: 1000, scrollLeft: 30_000, itemSize: 70, gap: 4, padding: 8 });
    expect(w.end - w.start).toBeLessThan(40);
    expect(w.padStart + w.padEnd + (w.end - w.start) * 74).toBe(10_000 * 74);
    expect(w.start * 74).toBeLessThanOrEqual(30_000);
  });
});
