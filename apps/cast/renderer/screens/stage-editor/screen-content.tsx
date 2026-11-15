import { StagePanel } from '../../features/canvas';
import { StageEditorInspectorPanel } from './inspector-panel';
import { StageEditorLayersPanel } from './layers-panel';
import { useStageEditorScreen } from './screen-context';
import { StageList } from './stage-list';
import { CastResourceEditorLayout } from '../shared/cast-resource-editor-layout';

export function StageEditorScreenContent() {
  const { state, actions } = useStageEditorScreen();

  return (
    <CastResourceEditorLayout
      listPanelId="stage-list-panel"
      listPaneId="stage-list"
      layersPaneId="stage-objects"
      listTitle="Stages"
      addActionId="new-stage"
      createActionLabel="New stage"
      emptyTitle="No stages yet"
      emptyDescription="Click the + button to create your first stage layout."
      hasItems={state.stages.length > 0}
      onCreate={() => { void actions.createStage(); }}
      listContent={<StageList />}
      layersContent={<StageEditorLayersPanel />}
      canvasContent={<StagePanel />}
      inspectorContent={<StageEditorInspectorPanel />}
    />
  );
}
