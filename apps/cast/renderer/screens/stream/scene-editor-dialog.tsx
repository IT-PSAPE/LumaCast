import { useRef, type ComponentProps } from 'react';
import { flattenSourceLeaves } from '@lumacast/stream-model';
import { FileDropOverlay, ProgramPicture, SceneEditorCanvas, useStreamStudio, useWorkbenchContext } from '@lumacast/stream-studio';
import { ArrowUUpLeft, ArrowUUpRight, Button, EmptyState, Label, Modal, Plus, useConfirm } from '@lumacast/ui';
import { PanelErrorBoundary } from '@renderer/components/feedback/panel-error-boundary';
import { SourcePanels } from './source-panels';

const sourceCount = (count: number) => count === 0 ? 'no sources' : count === 1 ? '1 source' : `${count} sources`;

/** Edits one scene away from Program while Studio Mode is off. Nothing goes out, or is kept, until it is saved. */
export function SceneEditorDialog() {
  const { features: { workspace, sources }, runtime: { activeScene, liveScene }, lockedReason, working } = useWorkbenchContext();
  const { fileDrop } = useStreamStudio();
  const confirm = useConfirm();
  const asking = useRef(false);
  const edit = workspace.sceneEdit;
  if (!edit) return null;

  const onAir = edit.sceneId === liveScene.id;
  const isEmpty = activeScene.sources.length === 0;
  const addSource = () => sources.setSourceMenuOpen(true);

  function finish(save: boolean) {
    sources.selectSource(null);
    if (save) workspace.saveSceneEdit();
    else workspace.cancelSceneEdit();
  }

  async function requestClose() {
    if (asking.current) return;
    if (edit?.changed) {
      asking.current = true;
      const discard = await confirm({ title: 'Discard changes?', confirmLabel: 'Discard', tone: 'danger' });
      asking.current = false;
      if (!discard) return;
    }
    finish(false);
  }

  const handleKeyDown: ComponentProps<typeof Modal>['onKeyDown'] = (event) => {
    if (!(event.target instanceof Element) || !event.target.closest('[data-shortcut-panel="stream-canvas"], [data-shortcut-panel="stream-sources"]')) return;
    // The source keys listen on the window, and a dialog stops arrow keys on their way there.
    event.preventBaseUIHandler();
    // Escape first ends what is being edited or selected, as it does in Preview, and only then closes the dialog.
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (!sources.canvasEdit && !sources.selectedSourceId) return;
    event.preventDefault();
    event.stopPropagation();
    if (sources.canvasEdit) sources.endCanvasEdit(); else sources.clearSourceSelection();
  };

  return (
    <Modal open onClose={() => { void requestClose(); }} size="lg" onKeyDown={handleKeyDown} className="h-[min(var(--spacing-overlay-height-lg),92vh)]">
      <Modal.Header><Modal.Title>{edit.isNew ? 'New scene' : 'Edit scene'}</Modal.Title></Modal.Header>
      <Modal.Body className="flex">
        <div data-scene-editor="" className="flex min-w-0 flex-1">
          <div {...fileDrop.handlers} className="relative flex min-w-0 flex-1 flex-col [&>section]:min-h-0 [&>section]:flex-1">
            <PanelErrorBoundary region="Scene">
              <SceneEditorCanvas toolbar={(browserControl) => (
                <div className="flex h-toolbar-sm shrink-0 items-center gap-1 border-b border-primary px-3">
                  <Button.Icon label={workspace.undoLabel ?? 'Undo'} variant="ghost" size="md" disabled={!workspace.undoAvailable} onClick={workspace.undoSceneEdit}><ArrowUUpLeft /></Button.Icon>
                  <Button.Icon label={workspace.redoLabel ?? 'Redo'} variant="ghost" size="md" disabled={!workspace.redoAvailable} onClick={workspace.redoSceneEdit}><ArrowUUpRight /></Button.Icon>
                  <div className="ml-auto flex items-center gap-1">
                    {browserControl}
                    <Button size="md" disabled={working || Boolean(lockedReason)} onClick={addSource}><Plus className="size-icon-md" />Add Source</Button>
                  </div>
                </div>
              )} />
            </PanelErrorBoundary>
            {isEmpty && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 top-toolbar-sm grid place-items-center">
                <EmptyState.Root className="pointer-events-auto">
                  <EmptyState.Title>No sources</EmptyState.Title>
                  <EmptyState.Description>Add one, or drop a file here.</EmptyState.Description>
                  <EmptyState.Action><Button variant="primary" disabled={working || Boolean(lockedReason)} onClick={addSource}>Add Source</Button></EmptyState.Action>
                </EmptyState.Root>
              </div>
            )}
            {fileDrop.isDragActive && <FileDropOverlay sceneName={activeScene.name} contained />}
          </div>
          <div className="flex w-[min(26rem,45%)] shrink-0 flex-col border-s border-primary">
            {onAir && <div className="shrink-0 border-b border-primary p-3"><ProgramPicture /></div>}
            {!isEmpty && <div className="min-h-0 flex-1"><SourcePanels splitId="stream-scene-editor" /></div>}
          </div>
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Label.sm tone="muted" className="mr-auto">{activeScene.name}, {sourceCount(flattenSourceLeaves(activeScene.sources).length)}</Label.sm>
        <Button variant="ghost" onClick={() => { void requestClose(); }}>Cancel</Button>
        <Button variant="primary" disabled={!edit.changed || working || Boolean(lockedReason)} onClick={() => finish(true)}>{onAir ? 'Update Program' : 'Save'}</Button>
      </Modal.Footer>
    </Modal>
  );
}
