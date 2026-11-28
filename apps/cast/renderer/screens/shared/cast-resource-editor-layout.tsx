import { PanelErrorBoundary } from '@renderer/components/feedback/panel-error-boundary';
import { LumaCastPanel } from '@renderer/components/layout/panel';
import { SplitPanel } from '@renderer/components/layout/panel-split/split-panel';
import { Button, EmptyState, DropdownMenu, Panel, ScrollArea } from '@lumacast/ui';
import { Plus } from 'lucide-react';
import type { ReactNode } from 'react';

interface CastResourceEditorLayoutProps {
  listPanelId: string;
  listPaneId: string;
  layersPaneId: string;
  listTitle: string;
  addActionId: string;
  createActionLabel: string;
  emptyTitle: string;
  emptyDescription: string;
  hasItems: boolean;
  onCreate: () => void;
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
  addActionId,
  createActionLabel,
  emptyTitle,
  emptyDescription,
  hasItems,
  onCreate,
  listContent,
  layersContent,
  canvasContent,
  inspectorContent,
}: CastResourceEditorLayoutProps) {
  return (
    <SplitPanel.Panel splitId="editor-main" orientation="horizontal" className="h-full" data-ui-region="editor-layout">
      <SplitPanel.Segment id="editor-left" defaultSize={280} minSize={140} collapsible>
        <LumaCastPanel.Root className="h-full border-r border-secondary">
          <SplitPanel.Panel splitId={listPanelId} orientation="vertical" className="h-full">
            <SplitPanel.Segment id={listPaneId} defaultSize={440} minSize={180}>
              <Panel className="min-h-0">
                <Panel.Header>
                  <Panel.HeaderContent>{listTitle}</Panel.HeaderContent>
                  <Panel.HeaderActions>
                    <DropdownMenu
                      align="end"
                      trigger={(
                        <Button.Icon variant="default" size="sm" label="Add"><Plus /></Button.Icon>
                      )}
                      entries={[
                        { id: addActionId, label: createActionLabel, onSelect: onCreate },
                      ]}
                    />
                  </Panel.HeaderActions>
                </Panel.Header>
                <Panel.Body className="flex flex-col items-start scrollbar-hidden">
                  {hasItems ? (
                    <ScrollArea className="size-full" viewportClassName="p-2 scroll-p-2">
                      {listContent}
                    </ScrollArea>
                  ) : (
                    <EmptyState.Root fill>
                      <EmptyState.Title>{emptyTitle}</EmptyState.Title>
                      <EmptyState.Description>{emptyDescription}</EmptyState.Description>
                    </EmptyState.Root>
                  )}
                </Panel.Body>
              </Panel>
            </SplitPanel.Segment>
            <SplitPanel.Segment id={layersPaneId} fill defaultSize={220} minSize={160}>
              <Panel className="min-h-0">
                <Panel.Header className="border-t">
                  <Panel.HeaderContent>Layers</Panel.HeaderContent>
                </Panel.Header>
                <Panel.Body padded className="scrollbar-hidden">
                  {layersContent}
                </Panel.Body>
              </Panel>
            </SplitPanel.Segment>
          </SplitPanel.Panel>
        </LumaCastPanel.Root>
      </SplitPanel.Segment>
      <SplitPanel.Segment id="editor-center" fill defaultSize={840} minSize={360}>
        <PanelErrorBoundary region="Canvas">
          {canvasContent}
        </PanelErrorBoundary>
      </SplitPanel.Segment>
      <SplitPanel.Segment id="editor-right" defaultSize={320} minSize={140} collapsible>
        <PanelErrorBoundary region="Inspector">
          {inspectorContent}
        </PanelErrorBoundary>
      </SplitPanel.Segment>
    </SplitPanel.Panel>
  );
}
