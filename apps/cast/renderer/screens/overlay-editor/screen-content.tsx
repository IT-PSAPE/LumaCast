import { PanelErrorBoundary } from '@renderer/components/feedback/panel-error-boundary';
import { LumaCastPanel } from '@renderer/components/layout/panel';
import { StagePanel } from '../../features/canvas';
import { SplitPanel } from '@renderer/components/layout/panel-split/split-panel';
import { Button, EmptyState, DropdownMenu, Panel, ScrollArea } from '@lumacast/ui';
import { Plus } from 'lucide-react';
import { OverlayEditorInspectorPanel } from './inspector-panel';
import { OverlayEditorLayersPanel } from './layers-panel';
import { useOverlayEditorScreen } from './screen-context';
import { OverlayList } from './overlay-list';

export function OverlayEditorScreenContent() {
  const { state, actions } = useOverlayEditorScreen();

  return (
    <SplitPanel.Panel splitId="editor-main" orientation="horizontal" className="h-full" data-ui-region="editor-layout">
      <SplitPanel.Segment id="editor-left" defaultSize={280} minSize={140} collapsible>
        <LumaCastPanel.Root className="h-full border-r border-secondary">
          <SplitPanel.Panel splitId="overlay-list-panel" orientation="vertical" className="h-full">
            <SplitPanel.Segment id="overlay-list" defaultSize={440} minSize={180}>
              <Panel className="min-h-0">
                <Panel.Header>
                  <Panel.HeaderTitle>Overlays</Panel.HeaderTitle>
                  <Panel.HeaderActions>
                    <DropdownMenu
                      align="end"
                      trigger={(
                        <Button.Icon variant="default" size="sm" label="Add"><Plus /></Button.Icon>
                      )}
                      entries={[
                        { id: 'new-overlay', label: 'New overlay', onSelect: () => { void actions.createOverlay(); } },
                      ]}
                    />
                  </Panel.HeaderActions>
                </Panel.Header>
                <Panel.Body className="flex flex-col items-start scrollbar-hidden">
                  {state.overlays.length === 0 ? (
                    <EmptyState.Root>
                      <EmptyState.Title>No overlays yet</EmptyState.Title>
                      <EmptyState.Description>Click the + button to create your first overlay.</EmptyState.Description>
                    </EmptyState.Root>
                  ) : (
                    <ScrollArea className="size-full" viewportClassName="p-2 scroll-p-2">
                        <OverlayList />
                    </ScrollArea>
                  )}
                </Panel.Body>
              </Panel>
            </SplitPanel.Segment>
            <SplitPanel.Segment id="overlay-objects" fill defaultSize={220} minSize={160}>
              <Panel className="min-h-0">
                <Panel.Header className="border-t">
                  <Panel.HeaderTitle>Layers</Panel.HeaderTitle>
                </Panel.Header>
                <Panel.Body padded className="scrollbar-hidden">
                  <OverlayEditorLayersPanel />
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
          <OverlayEditorInspectorPanel />
        </PanelErrorBoundary>
      </SplitPanel.Segment>
    </SplitPanel.Panel>
  );
}
