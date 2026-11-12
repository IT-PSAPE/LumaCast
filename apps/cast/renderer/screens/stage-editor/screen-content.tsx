import { PanelErrorBoundary } from '@renderer/components/feedback/panel-error-boundary';
import { LumaCastPanel } from '@renderer/components/layout/panel';
import { StagePanel } from '../../features/canvas';
import { SplitPanel } from '@renderer/components/layout/panel-split/split-panel';
import { Button, EmptyState, DropdownMenu, Panel, ScrollArea } from '@lumacast/ui';
import { Plus } from 'lucide-react';
import { StageEditorInspectorPanel } from './inspector-panel';
import { StageEditorLayersPanel } from './layers-panel';
import { useStageEditorScreen } from './screen-context';
import { StageList } from './stage-list';

export function StageEditorScreenContent() {
  const { state, actions } = useStageEditorScreen();

  return (
    <SplitPanel.Panel splitId="editor-main" orientation="horizontal" className="h-full" data-ui-region="editor-layout">
      <SplitPanel.Segment id="editor-left" defaultSize={280} minSize={140} collapsible>
        <LumaCastPanel.Root className="h-full border-r border-secondary">
          <SplitPanel.Panel splitId="stage-list-panel" orientation="vertical" className="h-full">
            <SplitPanel.Segment id="stage-list" defaultSize={440} minSize={180}>
              <Panel className="min-h-0">
                <Panel.Header>
                  <Panel.HeaderTitle>Stages</Panel.HeaderTitle>
                  <Panel.HeaderActions>
                    <DropdownMenu
                      align="end"
                      trigger={(
                        <Button.Icon variant="default" size="sm" label="Add"><Plus /></Button.Icon>
                      )}
                      entries={[
                        { id: 'new-stage', label: 'New stage', onSelect: () => { void actions.createStage(); } },
                      ]}
                    />
                  </Panel.HeaderActions>
                </Panel.Header>
                <Panel.Body className="flex flex-col items-start scrollbar-hidden">
                  {state.stages.length === 0 ? (
                    <EmptyState.Root>
                      <EmptyState.Title>No stages yet</EmptyState.Title>
                      <EmptyState.Description>Click the + button to create your first stage layout.</EmptyState.Description>
                    </EmptyState.Root>
                  ) : (
                    <ScrollArea className="size-full" viewportClassName="p-2 scroll-p-2">
                        <StageList />
                    </ScrollArea>
                  )}
                </Panel.Body>
              </Panel>
            </SplitPanel.Segment>
            <SplitPanel.Segment id="stage-objects" fill defaultSize={220} minSize={160}>
              <Panel className="min-h-0">
                <Panel.Header className="border-t">
                  <Panel.HeaderTitle>Layers</Panel.HeaderTitle>
                </Panel.Header>
                <Panel.Body padded className="scrollbar-hidden">
                  <StageEditorLayersPanel />
                </Panel.Body>
              </Panel>
            </SplitPanel.Segment>
          </SplitPanel.Panel>
        </LumaCastPanel.Root>
      </SplitPanel.Segment>
      <SplitPanel.Segment id="editor-center" fill defaultSize={840} minSize={360}>
        <PanelErrorBoundary region="Canvas">
          <StagePanel />
        </PanelErrorBoundary>
      </SplitPanel.Segment>
      <SplitPanel.Segment id="editor-right" defaultSize={320} minSize={140} collapsible>
        <PanelErrorBoundary region="Inspector">
          <StageEditorInspectorPanel />
        </PanelErrorBoundary>
      </SplitPanel.Segment>
    </SplitPanel.Panel>
  );
}
