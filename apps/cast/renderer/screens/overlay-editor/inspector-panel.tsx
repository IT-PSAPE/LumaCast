import { ElementInspector, EntityBackgroundInspector, SlideInspector } from '../../features/inspector';
import { useOverlayEditor } from '@renderer/contexts/asset-editor/asset-editor-context';
import { useProjectContent } from '@renderer/contexts/use-project-content';
import { EditorInspectorPanel } from '../shared/editor-inspector-panel';
import { useOverlayEditorScreen } from './screen-context';

export function OverlayEditorInspectorPanel() {
  const { state, actions } = useOverlayEditorScreen();
  const { currentOverlay } = useOverlayEditor();
  const { overlaysById } = useProjectContent();

  return (
    <EditorInspectorPanel hasPendingChanges={state.hasPendingChanges} isPushingChanges={state.isPushingChanges} onSave={actions.saveChanges}>
      <ElementInspector textLink>
        <SlideInspector />
        {currentOverlay ? (
          <EntityBackgroundInspector
            ownerId={currentOverlay.id}
            background={overlaysById.get(currentOverlay.id)?.background ?? null}
          />
        ) : null}
      </ElementInspector>
    </EditorInspectorPanel>
  );
}
