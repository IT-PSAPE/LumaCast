import { ElementInspector, ItemInspector, SlideBackgroundInspector } from '../../features/inspector';
import { EditorInspectorPanel } from '../shared/editor-inspector-panel';
import { useItemEditorScreen } from './screen-context';

export function ItemEditorInspectorPanel() {
  const { state, actions } = useItemEditorScreen();

  return (
    <EditorInspectorPanel hasPendingChanges={state.hasPendingChanges} isPushingChanges={state.isPushingChanges} onSave={actions.saveChanges}>
      <ElementInspector>
        <ItemInspector />
        <SlideBackgroundInspector />
      </ElementInspector>
    </EditorInspectorPanel>
  );
}
