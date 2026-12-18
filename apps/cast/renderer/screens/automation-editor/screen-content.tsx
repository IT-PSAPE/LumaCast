import { PanelErrorBoundary } from '@renderer/components/feedback/panel-error-boundary';
import { useEffect } from 'react';
import { SplitPanel } from '@renderer/components/layout/panel-split/split-panel';
import { Button, EmptyState, DropdownMenu, Panel, ScrollArea, Plus } from '@lumacast/ui';
import { useAutomation } from '../../features/automation';
import { useAutomationEditorScreen } from './screen-context';
import { AutomationEditorStepsPanel } from './steps-panel';
import { AutomationEditorFlowCanvas } from './flow-canvas';
import { AutomationEditorInspectorPanel } from './inspector-panel';
import { AutomationList } from './automation-list';
import { useConfirmDeleteAutomation } from './use-confirm-delete-automation';
import type { Automation } from '@lumacast/automation';

export function AutomationEditorScreenContent() {
  const { state: { automations, currentAutomation, selection }, actions: { selectAutomation, select } } = useAutomationEditorScreen();
  const { actions: { createAutomation, duplicateAutomation, deleteAutomation } } = useAutomation();
  const confirmDelete = useConfirmDeleteAutomation();

  // ESC clears the selection and shows the automation's own properties again.
  // Skip when the user is editing a form field — they expect ESC to blur the
  // field, not navigate.
  useEffect(() => {
    if (!selection) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.key !== 'Escape'
        || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.getAttribute('contenteditable') === 'true') return;
      event.preventDefault();
      select(null);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selection, select]);

  async function handleDelete(automation: Automation) {
    // deleteAutomation rejects when the automation no longer exists (#214), which a
    // delete can race with a concurrent delete. mutatePatch has already
    // reported the failure, so absorb the rethrow here.
    if (await confirmDelete(automation)) await deleteAutomation(automation.id).catch(() => undefined);
  }

  return (
    <SplitPanel.Panel splitId="editor-main" orientation="horizontal" className="h-full" data-ui-region="editor-layout">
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
