import { ElementInspector, SlideInspector } from '../../features/inspector';
import { EditorInspectorPanel } from '../shared/editor-inspector-panel';
import { useOverlayEditorScreen } from './screen-context';

export function OverlayEditorInspectorPanel() {
  const { state, actions } = useOverlayEditorScreen();

  return (
    <EditorInspectorPanel hasPendingChanges={state.hasPendingChanges} isPushingChanges={state.isPushingChanges} onSave={actions.saveChanges}>
      <ElementInspector textLink="overlay">
        <SlideInspector />
      </ElementInspector>
    </EditorInspectorPanel>
  );
}
