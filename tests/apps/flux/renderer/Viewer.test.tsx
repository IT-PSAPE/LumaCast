import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { neutralRecipe, type Photo, type Recipe } from "@lumacast/photo-model";
import { Viewer } from "../../../../apps/flux/renderer/Viewer";
import { ViewerToolbar } from "../../../../apps/flux/renderer/viewer-toolbar";

afterEach(cleanup);

function photo(id: string): Photo {
  return {
    id,
    path: `/photos/${id}.jpg`,
    name: `${id}.jpg`,
    folder: "/photos",
    width: 24,
    height: 16,
    format: "jpeg",
    size: 100,
    metadata: {},
    importedAt: "2026-10-01T00:00:00.000Z",
    modifiedAt: "2026-10-01T00:00:00.000Z",
    rating: 0,
    favorite: false,
    missing: false,
    recipe: neutralRecipe(),
    revision: 0,
    history: [],
    future: [],
  };
}

function renderViewer(
  currentPhoto: Photo,
  preview: (id: string, recipe: ReturnType<typeof neutralRecipe>, max?: number) => Promise<string>,
  onAction = vi.fn(),
  recipe: Recipe = currentPhoto.recipe,
) {
  return render(
    <Viewer
      photo={currentPhoto}
      recipe={recipe}
      preview={preview}
      onCrop={vi.fn()}
      onError={vi.fn()}
      onHistogram={vi.fn()}
      onSample={vi.fn()}
      clipping={{ shadows: false, highlights: false }}
      composition={false}
      aspect="free"
      locked={false}
      previous={vi.fn()}
      next={vi.fn()}
      canPrevious={false}
      canNext={false}
      busy={false}
      onAction={onAction}
    />,
  );
}

describe("Flux photo preview", () => {
  it("uses roving keyboard focus across the viewer actions and preserves action behavior", async () => {
    const onAction = vi.fn();
    render(
      <ViewerToolbar
        photo={{ ...photo("first"), history: [neutralRecipe()], future: [neutralRecipe()] }}
        busy={false}
        canPrevious
        canNext
        previous={vi.fn()}
        next={vi.fn()}
        compare={false}
        zoom={1}
        zoomDisabled={false}
        onAction={onAction}
        onToggleCompare={vi.fn()}
        onZoomOut={vi.fn()}
        onZoomIn={vi.fn()}
        onActualSize={vi.fn()}
        onFit={vi.fn()}
      />,
    );

    const toolbar = screen.getByRole("toolbar", { name: "Viewer tools" });
    const undo = screen.getByRole("button", { name: "Undo" });
    const redo = screen.getByRole("button", { name: "Redo" });
    const reset = screen.getByRole("button", { name: "Reset edits" });
    expect(toolbar).toContainElement(undo);
    expect(undo.title).toMatch(/Z/);
    expect(redo.title).toMatch(/Z/);
    expect(undo.tabIndex).toBe(0);
    expect(redo.tabIndex).toBe(-1);
    expect(reset.tabIndex).toBe(-1);

    undo.focus();
    fireEvent.keyDown(undo, { key: "ArrowRight" });
    await act(async () => {});
    expect(redo).toHaveFocus();
    fireEvent.click(redo);
    expect(onAction).toHaveBeenCalledWith("redo");
  });

  it("keeps disabled viewer actions out of the toolbar roving sequence", () => {
    render(
      <ViewerToolbar
        photo={photo("first")}
        busy={false}
        canPrevious={false}
        canNext={false}
        previous={vi.fn()}
        next={vi.fn()}
        compare={false}
        zoom={1}
        zoomDisabled={false}
        onAction={vi.fn()}
        onToggleCompare={vi.fn()}
        onZoomOut={vi.fn()}
        onZoomIn={vi.fn()}
        onActualSize={vi.fn()}
        onFit={vi.fn()}
      />,
    );

    const undo = screen.getByRole("button", { name: "Undo" });
    const redo = screen.getByRole("button", { name: "Redo" });
    const reset = screen.getByRole("button", { name: "Reset edits" });
    expect(undo).toBeDisabled();
    expect(redo).toBeDisabled();
    expect(reset.tabIndex).toBe(0);
    expect(screen.getByRole("button", { name: "Previous photo" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next photo" })).toBeDisabled();
  });

  it("loads previews with crossOrigin=anonymous so the histogram can read pixels from lumaflux:// URLs", async () => {
    const preview = vi.fn(async () => "lumaflux://preview/00000000-0000-4000-8000-000000000000");
    renderViewer(photo("first"), preview);
    const image = await screen.findByRole("img", { name: "first.jpg" });
    expect(image.getAttribute("crossorigin")).toBe("anonymous");
  });

  it("shows an inline error and retries a failed preview", async () => {
    const preview = vi
      .fn<(id: string, recipe: ReturnType<typeof neutralRecipe>, max?: number) => Promise<string>>()
      .mockRejectedValueOnce(new Error("decode failed"))
      .mockResolvedValueOnce("data:image/jpeg;base64,ok");
    renderViewer(photo("first"), preview);

    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry preview" }));

    expect(await screen.findByRole("img", { name: "first.jpg" })).toBeTruthy();
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
  });

  it("does not show the previous photo while the next preview is pending", async () => {
    let resolveSecond!: (value: string) => void;
    const secondPreview = new Promise<string>((resolve) => {
      resolveSecond = resolve;
    });
    const preview = vi
      .fn<(id: string, recipe: ReturnType<typeof neutralRecipe>, max?: number) => Promise<string>>()
      .mockResolvedValueOnce("data:image/jpeg;base64,first")
      .mockReturnValueOnce(secondPreview);
    const view = renderViewer(photo("first"), preview);
    expect(await screen.findByRole("img", { name: "first.jpg" })).toBeTruthy();

    view.rerender(
      <Viewer
        photo={photo("second")}
        recipe={photo("second").recipe}
        preview={preview}
        onCrop={vi.fn()}
        onError={vi.fn()}
        onHistogram={vi.fn()}
        onSample={vi.fn()}
        clipping={{ shadows: false, highlights: false }}
        composition={false}
        aspect="free"
        locked={false}
        previous={vi.fn()}
        next={vi.fn()}
        canPrevious={false}
        canNext={false}
        busy={false}
        onAction={vi.fn()}
      />,
    );

    expect(screen.queryByRole("img", { name: "first.jpg" })).toBeNull();
    expect(screen.getByText("Rendering preview…")).toBeTruthy();
    resolveSecond("data:image/jpeg;base64,second");
    expect(await screen.findByRole("img", { name: "second.jpg" })).toBeTruthy();
  });

  it("loads a fresh original preview when Compare is opened again", async () => {
    const editedRecipe = { ...neutralRecipe(), exposure: 1 };
    const currentPhoto = { ...photo("first"), recipe: editedRecipe };
    const preview = vi.fn(async (_id: string, _recipe: Recipe) => "data:image/jpeg;base64,frame");
    renderViewer(currentPhoto, preview, vi.fn(), editedRecipe);

    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    const compare = screen.getByRole("button", { name: "Compare" });
    fireEvent.click(compare);
    await screen.findByRole("img", { name: "Original first.jpg" });
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(3));

    fireEvent.click(compare);
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(4));
    fireEvent.click(compare);
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(6));

    const neutralCalls = preview.mock.calls.filter(([, recipe]) =>
      JSON.stringify(recipe) === JSON.stringify(neutralRecipe()),
    );
    expect(neutralCalls).toHaveLength(2);
  });

  it("offers Relink when preview fails even if the catalog still says the file exists", async () => {
    const currentPhoto = { ...photo("first"), missing: false };
    const onAction = vi.fn();
    const preview = vi
      .fn<(id: string, recipe: Recipe, max?: number) => Promise<string>>()
      .mockRejectedValue(new Error("ENOENT: source disappeared"));
    renderViewer(currentPhoto, preview, onAction);

    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Relink original" }));
    expect(onAction).toHaveBeenCalledWith("relink");
  });

  it("shows an Original missing state with Locate when the catalog flags the file", async () => {
    const onAction = vi.fn();
    const preview = vi.fn(async () => {
      throw new Error("ENOENT");
    });
    renderViewer({ ...photo("gone"), missing: true }, preview, onAction);

    expect(await screen.findByText("Original missing")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Locate…" }));
    expect(onAction).toHaveBeenCalledWith("relink");
  });
});
