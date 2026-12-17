import { ElementInspector, ThemeInspector } from '../../features/inspector';
import { EditorInspectorPanel } from '../shared/editor-inspector-panel';
import { useThemeEditorScreen } from './screen-context';

export function ThemeEditorInspectorPanel() {
  const { state, actions } = useThemeEditorScreen();

  return (
    <EditorInspectorPanel hasPendingChanges={state.hasPendingChanges} isPushingChanges={state.isPushingChanges} onSave={actions.saveChanges}>
      <ElementInspector>
        <ThemeInspector />
      </ElementInspector>
    </EditorInspectorPanel>
  );
}
