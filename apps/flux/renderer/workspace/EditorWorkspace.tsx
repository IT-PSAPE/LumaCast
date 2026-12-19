import { useCallback } from "react";
import { ResizeHandle } from "@lumacast/ui";
import type { Recipe } from "@lumacast/photo-model";
import { Adjustments } from "../Adjustments";
import { PhotoFilmstrip } from "../PhotoFilmstrip";
import { Viewer } from "../Viewer";
import type { HistogramData, PixelReadout } from "../histogram-data";
import { useUi, useUiStore } from "../store/ui-store";
import { useApp } from "./app-context";
import { notify } from "./work";

/** Viewer and filmstrip: the main-area content of the editor view. */
export function EditorWorkspace() {
  const ui = useUiStore();
  const { api, library, editor, selection, actions, safe, busy } = useApp();
  const { photo, recipe, photos, activeIndex, selected } = library;
  const clipping = useUi((s) => s.clipping);
  const clipHover = useUi((s) => s.clipHover);
  const tab = useUi((s) => s.tab);
  const aspect = useUi((s) => s.aspect);
  const locked = useUi((s) => s.locked);
  const activeId = useUi((s) => s.activeId);

  const onHistogram = useCallback((id: string, data: HistogramData | null) => ui.set({ histogramFrame: { id, data } }), [ui]);
  const onSample = useCallback(
    (value: PixelReadout) =>
      ui.set((s) => ({ pixelSample: samePixel(s.pixelSample, value) ? s.pixelSample : value })),
    [ui],
  );
  const assetUrl = useCallback((id: string, revision: number) => api.assetUrl(id, revision), [api]);

  if (!photo || !recipe) return null;
  return (
    <>
      <Viewer
        photo={photo}
        onHistogram={onHistogram}
        onSample={onSample}
        clipping={{
          shadows: clipping.shadows || clipHover === "shadows",
          highlights: clipping.highlights || clipHover === "highlights",
        }}
        busy={busy}
        onAction={(name) => void safe(() => editor.action(name))}
        composition={tab === "Composition"}
        aspect={aspect}
        locked={locked}
        previous={() => editor.navigate(-1)}
        next={() => editor.navigate(1)}
        canPrevious={activeIndex > 0}
        canNext={activeIndex < photos.length - 1}
        recipe={recipe}
        preview={api.preview}
        onCrop={(crop: Recipe["crop"], photoId, revision) => void editor.commit({ crop }, revision, photoId)}
        onError={(message) => notify(ui, message, "error")}
      />
      <PhotoFilmstrip
        photos={photos}
        selected={selected}
        activeId={activeId}
        onSelect={selection.select}
        assetUrl={assetUrl}
        onKeyDown={actions.onCollectionKeyDown}
      />
    </>
  );
}

export function EditorInspector() {
  const ui = useUiStore();
  const { library, editor, safe, busy } = useApp();
  const { photo, recipe } = library;
  const rightWidth = useUi((s) => s.rightWidth);
  const histogramFrame = useUi((s) => s.histogramFrame);
  const pixelSample = useUi((s) => s.pixelSample);
  const clipping = useUi((s) => s.clipping);
  const tab = useUi((s) => s.tab);
  const aspect = useUi((s) => s.aspect);
  const locked = useUi((s) => s.locked);
  const copied = useUi((s) => !!s.clipboard);
  return (
    <>
      <ResizeHandle orientation="horizontal" variant="panel" label="Resize right panel" value={rightWidth} min={240} max={480} reverse onValueChange={(width) => ui.set({ rightWidth: width })} />
      <div className="inspector-shell flex min-w-0 flex-none" style={{ width: rightWidth }}>
        <Adjustments
          histogramData={histogramFrame?.id === photo?.id ? (histogramFrame?.data ?? null) : null}
          pixelSample={pixelSample}
          clipping={clipping}
          onClipHover={(kind) => ui.set({ clipHover: kind })}
          onClipping={(kind) => ui.set((s) => ({ clipping: { ...s.clipping, [kind]: !s.clipping[kind] } }))}
          tab={tab}
          onTab={(next) => ui.set({ tab: next })}
          aspect={aspect}
          onAspect={(value) => ui.set({ aspect: value, locked: value !== "free" })}
          locked={locked}
          onLocked={(value) => ui.set({ locked: value })}
          photo={photo}
          recipe={recipe}
          onDraft={editor.updateDraft}
          onCommit={(patch, revision, photoId) => void editor.commit(patch, revision, photoId)}
          onAction={(name) => void safe(() => editor.action(name))}
          copied={copied}
          busy={busy}
        />
      </div>
    </>
  );
}

function samePixel(a: PixelReadout, b: PixelReadout): boolean {
  if (a === b) return true;
  return !!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}
