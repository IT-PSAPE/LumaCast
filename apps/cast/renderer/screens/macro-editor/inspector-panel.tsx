import { EmptyState, InspectorHeading, Panel, Button } from '@lumacast/ui';
import { Lightning, Stack, Trash } from '@phosphor-icons/react';
import { EditorInspectorPanel } from '../shared/editor-inspector-panel';
import { useMacroEditorScreen } from './screen-context';
import { MacroInspector } from './macro-inspector';
import { CueInspector } from './cue-inspector';
import { TriggersInspector } from './triggers-inspector';
import { useConfirmDeleteMacro } from './use-confirm-delete-macro';

export function MacroEditorInspectorPanel() {
  const { state: { currentMacro, rows, selectedRowId, hasPendingChanges, isPushingChanges }, actions: { saveChanges, deleteCurrentMacro, deleteRow, selectRow } } = useMacroEditorScreen();
  const confirmDelete = useConfirmDeleteMacro();
  const selectedRow = rows.find((row) => row.localId === selectedRowId) ?? null;

  if (!currentMacro) {
    return (
      <Panel divider="start" data-ui-region="macro-inspector-panel">
        <EmptyState.Root fill>
          <EmptyState.Title>No macro selected</EmptyState.Title>
        </EmptyState.Root>
      </Panel>
    );
  }

  return (
    <EditorInspectorPanel
      region="macro-inspector-panel"
      hasPendingChanges={hasPendingChanges}
      isPushingChanges={isPushingChanges}
      // saveChanges → updateMacroFields/setMacroCues → updateMacro rejects when
      // the macro no longer exists (#214); mutatePatch has already reported the
      // failure (#221), and EditorInspectorPanel absorbs the rethrow.
      onSave={saveChanges}
    >
      {selectedRow ? (
        <>
          <InspectorHeading icon={<Stack />} name="Cue">
            <Button.Icon variant="ghost" size="md" label="Remove cue" onClick={() => { deleteRow(selectedRow.localId); selectRow(null); }}>
              <Trash />
            </Button.Icon>
          </InspectorHeading>
          <CueInspector row={selectedRow} />
        </>
      ) : (
        <>
          <InspectorHeading icon={<Lightning />} name="Macro">
            {/* deleteCurrentMacro → deleteMacro rejects when the macro no longer
                exists (#214), which a delete can race with a concurrent delete.
                mutatePatch has already reported the failure, so absorb the rethrow
                here. */}
            <Button.Icon variant="ghost" size="md" label="Delete macro" onClick={() => { void confirmDelete(currentMacro).then((ok) => { if (ok) return deleteCurrentMacro(); }).catch(() => undefined); }}>
              <Trash />
            </Button.Icon>
          </InspectorHeading>
          <MacroInspector />
          <TriggersInspector />
        </>
      )}
    </EditorInspectorPanel>
  );
}
