import { StagePanel } from '../../features/canvas';
import { OverlayEditorInspectorPanel } from './inspector-panel';
import { OverlayEditorLayersPanel } from './layers-panel';
import { useOverlayEditorScreen } from './screen-context';
import { OverlayList } from './overlay-list';
import { CastResourceEditorLayout } from '../shared/cast-resource-editor-layout';

export function OverlayEditorScreenContent() {
  const { state, actions } = useOverlayEditorScreen();

  return (
    <CastResourceEditorLayout
      listPanelId="overlay-list-panel"
      listPaneId="overlay-list"
      layersPaneId="overlay-objects"
      listTitle="Overlays"
      addActionId="new-overlay"
      createActionLabel="New overlay"
      emptyTitle="No overlays yet"
      emptyDescription="Click the + button to create your first overlay."
      hasItems={state.overlays.length > 0}
      onCreate={() => { void actions.createOverlay(); }}
      listContent={<OverlayList />}
      layersContent={<OverlayEditorLayersPanel />}
      canvasContent={<StagePanel />}
      inspectorContent={<OverlayEditorInspectorPanel />}
    />
  );
}
