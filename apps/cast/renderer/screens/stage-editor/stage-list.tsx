import { useStageEditor } from '@renderer/contexts/asset-editor/asset-editor-context';
import { ResourceList } from '../shared/resource-list';
import { ResourceListItem } from '../shared/resource-list-item';
import { useStageEditorScreen } from './screen-context';

export function StageList() {
  const { state, actions } = useStageEditorScreen();
  const { reorderStage, duplicateStage, deleteStage, requestNameFocus } = useStageEditor();
  return (
    <ResourceList
      items={state.stages}
      currentId={state.currentStageId}
      scope="stage-editor"
      ariaLabel="Stages"
      reorder={reorderStage}
      onOpen={actions.selectStage}
      renderRow={(stage, row) => (
        <ResourceListItem
          {...row}
          id={stage.id}
          name={stage.name}
          noun="stage"
          preview={{ width: stage.width, height: stage.height, background: stage.background ?? null, elements: stage.elements }}
          onDuplicate={duplicateStage}
          onDelete={deleteStage}
          onRename={requestNameFocus}
        />
      )}
    />
  );
}
