import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { neutralRecipe, type Recipe } from "@lumacast/photo-model";
import {
  FULL_PREVIEW_MAX_DIMENSION,
  usePreviewPipeline,
} from "../../../../../apps/flux/renderer/hooks/use-preview-pipeline";

const photo = (id: string) => ({ id, path: `/p/${id}.jpg`, size: 10 });

type Props = {
  id?: string;
  recipe?: Recipe;
  composition?: boolean;
  compare?: boolean;
  full?: boolean;
};
function setup(preview: Parameters<typeof usePreviewPipeline>[0]["preview"], onError = vi.fn()) {
  const hook = renderHook(
    ({ id = "a", recipe = neutralRecipe(), composition = false, compare = false, full = false }: Props) =>
      usePreviewPipeline({ photo: photo(id), recipe, composition, compare, full, preview, onError }),
    { initialProps: {} as Props },
  );
  return { ...hook, onError };
}

describe("usePreviewPipeline", () => {
  it("renders a fit preview for the photo", async () => {
    const preview = vi.fn(async () => "lumaflux://preview/one");
    const { result } = setup(preview);
    await waitFor(() => expect(result.current.src).toBe("lumaflux://preview/one"));
    expect(preview).toHaveBeenCalledWith("a", expect.anything(), 1600);
    expect(result.current.loading).toBe(false);
  });

  it("asks for the capped 1:1 size when full", async () => {
    const preview = vi.fn(async () => "u");
    const { result, rerender } = setup(preview);
    await waitFor(() => expect(result.current.src).toBe("u"));
    rerender({ full: true });
    await waitFor(() => expect(preview).toHaveBeenLastCalledWith("a", expect.anything(), FULL_PREVIEW_MAX_DIMENSION));
  });

  it("never exposes the previous photo's frame while the next renders", async () => {
    let finishSecond!: (value: string) => void;
    const preview = vi
      .fn<(id: string, recipe: Recipe, max?: number) => Promise<string>>()
      .mockResolvedValueOnce("first")
      .mockReturnValueOnce(new Promise<string>((resolve) => { finishSecond = resolve; }));
    const { result, rerender } = setup(preview);
    await waitFor(() => expect(result.current.src).toBe("first"));
    rerender({ id: "b" });
    expect(result.current.src).toBe("");
    await act(async () => finishSecond("second"));
    await waitFor(() => expect(result.current.src).toBe("second"));
  });

  it("drops a frame that resolves after the photo changed", async () => {
    let finishFirst!: (value: string) => void;
    const preview = vi
      .fn<(id: string, recipe: Recipe, max?: number) => Promise<string>>()
      .mockReturnValueOnce(new Promise<string>((resolve) => { finishFirst = resolve; }))
      .mockResolvedValueOnce("second");
    const { result, rerender } = setup(preview);
    rerender({ id: "b" });
    // The superseded request resolves late; its frame belongs to photo a.
    await act(async () => finishFirst("stale"));
    expect(result.current.src).not.toBe("stale");
    await waitFor(() => expect(result.current.src).toBe("second"));
  });

  it("reports a failure once, exposes it, and retries on demand", async () => {
    const preview = vi
      .fn<(id: string, recipe: Recipe, max?: number) => Promise<string>>()
      .mockRejectedValueOnce(new Error("decode failed"))
      .mockResolvedValueOnce("ok");
    const { result, onError } = setup(preview);
    await waitFor(() => expect(result.current.failure?.message).toContain("decode failed"));
    expect(onError).toHaveBeenCalledTimes(1);
    act(() => result.current.retryPreview());
    await waitFor(() => expect(result.current.src).toBe("ok"));
    expect(result.current.failure).toBeNull();
  });

  it("renders the original once for Compare and re-reads it after refreshOriginal", async () => {
    const preview = vi.fn(async (_id: string, recipe: Recipe, _max?: number) => (recipe === neutralRecipe() ? "x" : "edited"));
    const seen: Recipe[] = [];
    const tracked = vi.fn(async (id: string, recipe: Recipe, max?: number) => {
      seen.push(recipe);
      return preview(id, recipe, max);
    });
    const { result, rerender } = setup(tracked);
    rerender({ compare: true });
    await waitFor(() => expect(result.current.originalSrc).not.toBe(""));
    const originalRenders = () => tracked.mock.calls.filter((c) => c[2] === 1600 && JSON.stringify(c[1]) === JSON.stringify(neutralRecipe())).length;
    const afterCompare = originalRenders();
    rerender({ compare: true, recipe: { ...neutralRecipe(), exposure: 0.5 } as Recipe });
    await waitFor(() => expect(tracked.mock.calls.length).toBeGreaterThan(3));
    // Recipe edits during Compare reuse the cached original (neutral renders do not grow beyond the cache hit).
    expect(originalRenders()).toBeLessThanOrEqual(afterCompare + 1);
    act(() => result.current.refreshOriginal());
    expect(result.current.originalSrc).toBe("");
  });

  it("marks only Compare's original for retention when both panes render neutral", async () => {
    const preview = vi.fn(async () => "lumaflux://preview/frame");
    const { result, rerender } = setup(preview);
    rerender({ compare: true });
    await waitFor(() => {
      expect(result.current.originalSrc).not.toBe("");
      expect(result.current.src).not.toBe("");
    });
    expect(preview).toHaveBeenNthCalledWith(
      2,
      "a",
      neutralRecipe(),
      1600,
      "compare-original",
    );
    expect(preview).toHaveBeenNthCalledWith(3, "a", neutralRecipe(), 1600);
  });
});
