import { useMemo, useRef } from 'react';
import { LAYER_PREVIEW_SLIDE, overlayToLayerElements } from '@lumacast/composition';
import { useOverlayEditor } from '@renderer/contexts/asset-editor/asset-editor-context';
import { ResourceList, type ResourceRowProps } from '../shared/resource-list';
import { ResourceListItem } from '../shared/resource-list-item';
import { useOverlayEditorScreen } from './screen-context';

type ListedOverlay = ReturnType<typeof useOverlayEditorScreen>['state']['overlays'][number];

function OverlayRow({ overlay, ...row }: { overlay: ListedOverlay } & ResourceRowProps) {
  const { duplicateOverlay, deleteOverlay, updateOverlayDraft } = useOverlayEditor();
  // The preview depends only on background and elements; the latest overlay is read
  // through a ref so unrelated row state (e.g. the name) does not rebuild it.
  const overlayRef = useRef(overlay);
  overlayRef.current = overlay;
  const elements = useMemo(
    () => overlayToLayerElements({ ...overlayRef.current, elements: overlay.elements }),
    [overlay.elements],
  );
  return (
    <ResourceListItem
      {...row}
      id={overlay.id}
      name={overlay.name}
      noun="overlay"
      preview={{ width: LAYER_PREVIEW_SLIDE.width, height: LAYER_PREVIEW_SLIDE.height, background: overlay.background ?? null, elements }}
      onDuplicate={duplicateOverlay}
      onDelete={deleteOverlay}
      onRename={(id, name) => updateOverlayDraft({ id, name })}
    />
  );
}

export function OverlayList() {
  const { state, actions } = useOverlayEditorScreen();
  const { reorderOverlay } = useOverlayEditor();
  return (
    <ResourceList
      items={state.overlays}
      currentId={state.currentOverlayId}
      scope="overlay-editor"
      ariaLabel="Library overlays"
      reorder={reorderOverlay}
      onOpen={actions.selectOverlay}
      renderRow={(overlay, row) => <OverlayRow overlay={overlay} {...row} />}
    />
  );
}
