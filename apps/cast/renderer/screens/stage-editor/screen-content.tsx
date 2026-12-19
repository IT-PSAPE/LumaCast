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
      createEntries={[{ id: 'new-stage', label: 'New stage', onSelect: () => { void actions.createStage(); } }]}
      emptyState={state.stages.length === 0 ? { title: 'No stages yet', description: 'Click the + button to create your first stage layout.' } : null}
      listContent={<StageList />}
      layersContent={<StageEditorLayersPanel />}
      canvasContent={<StagePanel />}
      inspectorContent={<StageEditorInspectorPanel />}
    />
  );
}
