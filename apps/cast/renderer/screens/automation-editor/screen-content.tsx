import { PanelErrorBoundary } from '@renderer/components/feedback/panel-error-boundary';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { hasPrimaryModifier, menuCommandClaimRegistry, setWorkspaceMenu } from '@lumacast/commands';
import { castApi } from '@renderer/runtime/cast-gateway';
import { SplitPanel } from '@renderer/components/layout/panel-split/split-panel';
import { Button, EmptyState, DropdownMenu, OverlayStackContext, Panel, ScrollArea, Plus } from '@lumacast/ui';
import { useAutomation } from '../../features/automation';
import { useAutomationEditorScreen } from './screen-context';
import { AutomationEditorStepsPanel } from './steps-panel';
import { AutomationEditorFlowCanvas } from './flow-canvas';
import { AutomationEditorInspectorPanel } from './inspector-panel';
import { AutomationList } from './automation-list';
import { useConfirmDeleteAutomation } from './use-confirm-delete-automation';
import { useConfirmRemoveStep } from './use-confirm-remove-step';
import { canRemoveFlowSelection, focusDuplicatedStep, focusedFlowSelection } from './automation-selection-shortcuts';
import type { FlowSelection } from './screen-context';
import type { Automation } from '@lumacast/automation';

export function AutomationEditorScreenContent() {
  const {
    state: { automations, currentAutomation, steps, selection, hasDraft, canUndoDraft, canRedoDraft, hasPendingChanges, isRunning, isPushingChanges },
    actions: { selectAutomation, select, duplicateStep, saveChanges, undoDraft, redoDraft },
  } = useAutomationEditorScreen();
  const { actions: { createAutomation, duplicateAutomation, deleteAutomation } } = useAutomation();
  const confirmDelete = useConfirmDeleteAutomation();
  const overlays = useContext(OverlayStackContext);
  const remove = useConfirmRemoveStep();
  const removeRef = useRef(remove);
  removeRef.current = remove;
  const [focused, setFocused] = useState<HTMLElement | null>(null);
  const focusedSelection = useMemo(() => focusedFlowSelection(focused, selection), [focused, selection]);
  const canRemove = !isRunning && canRemoveFlowSelection(steps, focusedSelection);

  function removeSelection(target: FlowSelection): void {
    if (isRunning || !canRemoveFlowSelection(steps, target)) return;
    if (target.kind === 'step') void removeRef.current.removeStep(target.stepId);
    if (target.kind === 'path') void removeRef.current.removePath(target.stepId, target.pathId);
  }

  const removeSelectionRef = useRef(removeSelection);
  removeSelectionRef.current = removeSelection;
  const unregisterMenu = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!selection) return;
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.target !== document.body || event.defaultPrevented || event.key !== 'Escape'
        || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      menuCommandClaimRegistry.claim('edit.clearSelection');
      select(null);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [select, selection]);

  useLayoutEffect(() => {
    const canEdit = !isRunning && !isPushingChanges;
    unregisterMenu.current = setWorkspaceMenu('automation-editor', {
      ownsHistory: hasDraft || !canEdit,
      undoLabel: canEdit && canUndoDraft ? 'Undo edit automation' : null,
      redoLabel: canEdit && canRedoDraft ? 'Redo edit automation' : null,
      actions: {
        ...(hasPendingChanges && canEdit ? { 'file.save': () => saveChanges().catch(() => undefined) } : {}),
        ...(canEdit && canUndoDraft ? { 'edit.undo': undoDraft } : {}),
        ...(canEdit && canRedoDraft ? { 'edit.redo': redoDraft } : {}),
        ...(canEdit && focusedSelection?.kind === 'step' ? { 'edit.duplicate': () => {
          focusDuplicatedStep(document.activeElement?.closest('[data-shortcut-panel]') ?? null, duplicateStep(focusedSelection.stepId));
        } } : {}),
        ...(canEdit && canRemove && focusedSelection ? { 'edit.delete': () => removeSelectionRef.current(focusedSelection) } : {}),
        ...(selection && focusedSelection ? { 'edit.clearSelection': () => select(null) } : {}),
      },
    });
  }, [canRedoDraft, canRemove, canUndoDraft, duplicateStep, focusedSelection, hasDraft, hasPendingChanges,
    isPushingChanges, isRunning, redoDraft, saveChanges, select, selection, undoDraft]);
  useLayoutEffect(() => () => { unregisterMenu.current?.(); }, []);

  useEffect(() => {
    function onSave(event: globalThis.KeyboardEvent) {
      const platform = castApi.platform === 'darwin' ? 'darwin' : 'other';
      if (event.defaultPrevented || event.isComposing || event.getModifierState('AltGraph')
        || !hasPrimaryModifier(event, platform) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's'
        || overlays?.stack.length) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('[role="dialog"], [role="menu"], .browser-interaction-region')) return;
      if (target?.closest('input, textarea, select, [contenteditable="true"]') && !target.closest('[data-automation-editor]')) return;
      event.preventDefault();
      menuCommandClaimRegistry.claim('file.save');
      if (!event.repeat && !isRunning && !isPushingChanges) void saveChanges().catch(() => undefined);
    }
    window.addEventListener('keydown', onSave);
    return () => window.removeEventListener('keydown', onSave);
  }, [isPushingChanges, isRunning, overlays?.stack.length, saveChanges]);

  function handleEditorKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target;
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.key === 'Dead'
      || event.getModifierState('AltGraph') || !(target instanceof HTMLElement)
      || !event.currentTarget.contains(target) || target.closest('[role="dialog"], [role="menu"]')) return;
    const platform = castApi.platform === 'darwin' ? 'darwin' : 'other';
    const primary = hasPrimaryModifier(event, platform);
    const editable = target.closest('input, textarea, select, [contenteditable="true"]');
    const key = event.key.toLowerCase();
    if (primary && !event.altKey && key === 'z' && !editable && hasDraft) {
      event.preventDefault();
      event.stopPropagation();
      menuCommandClaimRegistry.claim(event.shiftKey ? 'edit.redo' : 'edit.undo');
      if (!event.repeat && !isRunning && !isPushingChanges) {
        if (event.shiftKey) redoDraft();
        else undoDraft();
      }
      return;
    }
    const panel = target.closest<HTMLElement>('[data-shortcut-panel]');
    if (panel?.dataset.shortcutPanel === 'steps' && !editable) {
      const ownSelection = focusedFlowSelection(target, selection);
      const duplicate = primary && !event.altKey && !event.shiftKey && key === 'd';
      const deletion = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && (key === 'delete' || key === 'backspace');
      if (duplicate || deletion) {
        event.preventDefault();
        event.stopPropagation();
        menuCommandClaimRegistry.claim(duplicate ? 'edit.duplicate' : 'edit.delete');
        if (!event.repeat && !isRunning && ownSelection) {
          if (duplicate && ownSelection.kind === 'step') focusDuplicatedStep(panel, duplicateStep(ownSelection.stepId));
          if (deletion) removeSelection(ownSelection);
        }
        return;
      }
    }
    if (selection && event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && !editable) {
      event.preventDefault();
      event.stopPropagation();
      menuCommandClaimRegistry.claim('edit.clearSelection');
      select(null);
    }
  }

  async function handleDelete(automation: Automation) {
    // deleteAutomation rejects when the automation no longer exists (#214), which a
    // delete can race with a concurrent delete. mutatePatch has already
    // reported the failure, so absorb the rethrow here.
    if (isRunning && automation.id === currentAutomation?.id) return;
    if (await confirmDelete(automation)) await deleteAutomation(automation.id).catch(() => undefined);
  }

  return (
    <SplitPanel.Panel splitId="editor-main" orientation="horizontal" className="h-full" data-ui-region="editor-layout" data-automation-editor="" onKeyDown={handleEditorKeyDown}
      onFocusCapture={(event) => { if (event.target instanceof HTMLElement && event.currentTarget.contains(event.target)) setFocused(event.target); }}
      onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null); }}>
      <SplitPanel.Segment id="editor-left" defaultSize={280} minSize={140} collapsible>
        <Panel divider="end">
          <SplitPanel.Panel splitId="automation-list-panel" orientation="vertical" className="h-full">
            <SplitPanel.Segment id="automation-list" defaultSize={440} minSize={180}>
              <Panel className="min-h-0">
                <Panel.Header>
                  <Panel.HeaderContent>Automations</Panel.HeaderContent>
                  <Panel.HeaderActions>
                    <DropdownMenu
                      align="end"
                      trigger={(
                        <Button.Icon variant="default" size="md" label="Add"><Plus /></Button.Icon>
                      )}
                      entries={[
                        { id: 'new-automation', label: 'New automation', onSelect: () => { void createAutomation(); } },
                      ]}
                    />
                  </Panel.HeaderActions>
                </Panel.Header>
                <Panel.Body className="flex flex-col items-start scrollbar-hidden">
                  {automations.length === 0 ? (
                    <EmptyState.Root fill>
                      <EmptyState.Title>No automations yet</EmptyState.Title>
                      <EmptyState.Description>Click the + button to create your first automation.</EmptyState.Description>
                    </EmptyState.Root>
                  ) : (
                    <ScrollArea className="size-full" viewportClassName="p-2 scroll-p-2">
                        <AutomationList
                          automations={automations}
                          currentAutomationId={currentAutomation?.id ?? null}
                          onSelect={selectAutomation}
                          onDuplicate={(id) => { void duplicateAutomation(id); }}
                          onDelete={(automation) => { void handleDelete(automation); }}
                        />
                    </ScrollArea>
                  )}
                </Panel.Body>
              </Panel>
            </SplitPanel.Segment>
            <SplitPanel.Segment id="automation-cues" fill defaultSize={220} minSize={160}>
              <Panel className="min-h-0">
                <Panel.Header>
                  <Panel.HeaderContent>Steps</Panel.HeaderContent>
                </Panel.Header>
                <Panel.Body padded className="scrollbar-hidden">
                  <AutomationEditorStepsPanel />
                </Panel.Body>
              </Panel>
            </SplitPanel.Segment>
          </SplitPanel.Panel>
        </Panel>
      </SplitPanel.Segment>
      <SplitPanel.Segment id="editor-center" fill defaultSize={840} minSize={360}>
        <PanelErrorBoundary region="Canvas">
          <AutomationEditorFlowCanvas />
        </PanelErrorBoundary>
      </SplitPanel.Segment>
      <SplitPanel.Segment id="editor-right" defaultSize={320} minSize={140} collapsible>
        <PanelErrorBoundary region="Property panel">
          <AutomationEditorInspectorPanel />
        </PanelErrorBoundary>
      </SplitPanel.Segment>
    </SplitPanel.Panel>
  );
}
