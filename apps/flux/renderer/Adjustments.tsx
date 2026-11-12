import { Histogram } from "./Histogram";
import { useCallback, useEffect, useRef } from "react";
import { type Recipe } from "@lumacast/photo-model";
import { Copy, ClipboardPaste, Layers } from "lucide-react";
import { Button, Panel, Tabs } from "@lumacast/ui";
import type { AdjustmentsProps, NumericAdjustmentKey, RecipeControls } from "./adjustment-types";
import { AdjustmentsPanel } from "./adjustment-light-panels";
import { CompositionPanel } from "./adjustment-composition-panel";
import { InfoPanel } from "./adjustment-info-panel";

export function Adjustments({
  histogramData,
  pixelSample,
  clipping,
  onClipping,
  onClipHover,
  photo,
  recipe,
  onDraft,
  onCommit,
  onAction,
  copied,
  busy,
  tab,
  onTab,
  aspect,
  onAspect,
  locked,
  onLocked,
}: AdjustmentsProps) {
  const off = !photo || busy;
  const gesture = useRef<{
    photoId: string;
    revision: number;
    recipe: Recipe;
  } | null>(null);
  const cancelGesture = useCallback(() => {
    const activeGesture = gesture.current;
    if (!activeGesture) return;
    gesture.current = null;
    onDraft(null, activeGesture.photoId, activeGesture.revision);
  }, [onDraft]);
  useEffect(() => {
    const activeGesture = gesture.current;
    if (activeGesture && (busy || activeGesture.photoId !== photo?.id
      || activeGesture.revision !== photo?.revision)) cancelGesture();
  }, [busy, photo?.id, photo?.revision, cancelGesture]);
  function change(key: NumericAdjustmentKey, value: number) {
    if (!photo || !recipe || busy) return;
    if (gesture.current && gesture.current.photoId !== photo.id) return;
    if (!gesture.current) {
      gesture.current = {
        photoId: photo.id,
        revision: photo.revision,
        recipe: { ...recipe },
      };
    }
    gesture.current.recipe = { ...gesture.current.recipe, [key]: value };
    onDraft(
      gesture.current.recipe,
      gesture.current.photoId,
      gesture.current.revision,
    );
  }
  function commit(key: NumericAdjustmentKey, value: number) {
    if (!photo) return;
    const activeGesture = gesture.current;
    gesture.current = null;
    if (activeGesture && (activeGesture.photoId !== photo.id || busy)) {
      onDraft(null, activeGesture.photoId, activeGesture.revision);
      return;
    }
    if (busy || !recipe) return;
    onCommit(
      { [key]: value },
      activeGesture?.revision ?? photo.revision,
      activeGesture?.photoId ?? photo.id,
    );
  }
  const controls: RecipeControls = {
    recipe,
    disabled: !photo || !recipe,
    readOnly: busy,
    interactionKey: photo ? `${photo.id}:${photo.revision}` : undefined,
    onCancel: cancelGesture,
    onChange: change,
    onCommitValue: commit,
    onCommit,
  };
  return (
    <Panel className="border-l border-primary bg-secondary">
      <Histogram
        data={histogramData}
        sample={pixelSample}
        photo={photo}
        recipe={recipe}
        busy={busy}
        onDraft={(next, photoId, revision) =>
          onDraft(next, photoId ?? photo?.id, revision ?? photo?.revision)
        }
        onCommit={onCommit}
        clipping={clipping}
        onClipping={onClipping}
        onHover={onClipHover}
      />
      <Tabs value={tab} onValueChange={onTab} className="min-h-0 flex-1">
        <Tabs.List aria-label="Photo tools" className="flex-none">
          <Tabs.Tab value="Adjustments" className="min-h-9 flex-1">
            Adjustments
          </Tabs.Tab>
          <Tabs.Tab value="Composition" className="min-h-9 flex-1">
            Composition
          </Tabs.Tab>
          <Tabs.Tab value="Info" className="min-h-9 flex-1">
            Info
          </Tabs.Tab>
        </Tabs.List>
        <AdjustmentsPanel photo={photo} controls={controls} onAction={onAction} />
        <CompositionPanel
          photo={photo}
          controls={controls}
          onAction={onAction}
          aspect={aspect}
          onAspect={onAspect}
          locked={locked}
          onLocked={onLocked}
        />
        <InfoPanel photo={photo} onAction={onAction} />
      </Tabs>
      <Panel.Footer className="gap-1 py-2">
        <Button.Icon
          size="sm"
          aria-label="Copy"
          title="Copy adjustments"
          className="shrink-0"
          disabled={!photo}
          onClick={() => onAction("copy")}
        >
          <Copy size={14} />
        </Button.Icon>
        <Button.Icon
          size="sm"
          aria-label="Paste"
          title="Paste adjustments"
          className="shrink-0"
          disabled={!photo || !copied || busy}
          onClick={() => onAction("paste")}
        >
          <ClipboardPaste size={14} />
        </Button.Icon>
        <Button
          size="sm"
          className="flex-1"
          disabled={off}
          onClick={() => onAction("sync")}
        >
          <Layers size={13} />
          Apply to selected
        </Button>
      </Panel.Footer>
    </Panel>
  );
}
