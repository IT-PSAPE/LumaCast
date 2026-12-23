import { ElementInspector, StageInspector } from '../../features/inspector';
import { EditorInspectorPanel } from '../shared/editor-inspector-panel';
import { useStageEditorScreen } from './screen-context';

export function StageEditorInspectorPanel() {
  const { state, actions } = useStageEditorScreen();

  return (
    <EditorInspectorPanel hasPendingChanges={state.hasPendingChanges} isPushingChanges={state.isPushingChanges} onSave={actions.saveChanges}>
      <ElementInspector textLink="stage">
        <StageInspector />
      </ElementInspector>
    </EditorInspectorPanel>
  );
}
