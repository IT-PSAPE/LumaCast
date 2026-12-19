import { PanelErrorBoundary } from '@renderer/components/feedback/panel-error-boundary';
import { SplitPanel } from '@renderer/components/layout/panel-split/split-panel';
import { Button, EmptyState, DropdownMenu, Panel, ScrollArea, Plus } from '@lumacast/ui';
import type { ReactNode } from 'react';

interface CastResourceEditorLayoutProps {
  listPanelId: string;
  listPaneId: string;
  layersPaneId: string;
  listTitle: string;
  /** The entries of the + menu. */
  createEntries: Array<{ id: string; label: string; onSelect: () => void }>;
  /** Shown in place of the list while there is nothing to list. Leave out when the list draws its own empty state. */
  emptyState?: { title: string; description: string } | null;
  listContent: ReactNode;
  layersContent: ReactNode;
  canvasContent: ReactNode;
  inspectorContent: ReactNode;
}

export function CastResourceEditorLayout({
  listPanelId,
  listPaneId,
  layersPaneId,
  listTitle,
  createEntries,
  emptyState,
  listContent,
  layersContent,
  canvasContent,
  inspectorContent,
}: CastResourceEditorLayoutProps) {
  return (
    <SplitPanel.Panel splitId="editor-main" orientation="horizontal" className="h-full" data-ui-region="editor-layout">
      <SplitPanel.Segment id="editor-left" defaultSize={280} minSize={140} collapsible>
        <Panel divider="end">
          <SplitPanel.Panel splitId={listPanelId} orientation="vertical" className="h-full">
            <SplitPanel.Segment id={listPaneId} defaultSize={440} minSize={180}>
              <Panel className="min-h-0">
                <Panel.Header>
                  <Panel.HeaderContent>{listTitle}</Panel.HeaderContent>
                  <Panel.HeaderActions>
                    <DropdownMenu
                      align="end"
                      trigger={(
                        <Button.Icon variant="default" size="md" label="Add"><Plus /></Button.Icon>
                      )}
                      entries={createEntries}
                    />
                  </Panel.HeaderActions>
                </Panel.Header>
                <Panel.Body className="flex flex-col items-start scrollbar-hidden">
                  {emptyState ? (
                    <EmptyState.Root fill>
                      <EmptyState.Title>{emptyState.title}</EmptyState.Title>
                      <EmptyState.Description>{emptyState.description}</EmptyState.Description>
                    </EmptyState.Root>
                  ) : (
                    <ScrollArea className="size-full" viewportClassName="p-2 scroll-p-2">
                      {listContent}
                    </ScrollArea>
                  )}
                </Panel.Body>
              </Panel>
            </SplitPanel.Segment>
            <SplitPanel.Segment id={layersPaneId} fill defaultSize={220} minSize={160}>
              <Panel className="min-h-0">
                <Panel.Header>
                  <Panel.HeaderContent>Layers</Panel.HeaderContent>
                </Panel.Header>
                <Panel.Body padded className="scrollbar-hidden">
                  {layersContent}
                </Panel.Body>
              </Panel>
            </SplitPanel.Segment>
          </SplitPanel.Panel>
        </Panel>
      </SplitPanel.Segment>
      <SplitPanel.Segment id="editor-center" fill defaultSize={840} minSize={360}>
        <PanelErrorBoundary region="Canvas">
          {canvasContent}
        </PanelErrorBoundary>
      </SplitPanel.Segment>
      <SplitPanel.Segment id="editor-right" defaultSize={320} minSize={140} collapsible>
        <PanelErrorBoundary region="Property panel">
          {inspectorContent}
        </PanelErrorBoundary>
      </SplitPanel.Segment>
    </SplitPanel.Panel>
  );
}
