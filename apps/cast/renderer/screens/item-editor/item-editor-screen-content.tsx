import { PanelErrorBoundary } from '@renderer/components/feedback/panel-error-boundary';
import { SlideTimingModal } from '../../features/items';
import { useCallback, useRef, useState } from 'react';
import { SplitPanel } from '@renderer/components/layout/panel-split/split-panel';
import { Button, EmptyState, DropdownMenu, Panel, ScrollArea, Textarea, Plus } from '@lumacast/ui';
import { StagePanel } from '../../features/canvas';
import { useItemEditorScreen } from './screen-context';
import { ItemPicker } from './item-picker';
import { ItemEditorSlideList } from './item-editor-slide-list';
import { ItemEditorLayersPanel } from './layers-panel';
import { ItemEditorInspectorPanel } from './inspector-panel';

export function ItemEditorScreenContent() {
  const [timingOpen, setTimingOpen] = useState(false);
  const { state, actions } = useItemEditorScreen();
  const slideListViewportRef = useRef<HTMLDivElement | null>(null);
  const getSlideListScrollElement = useCallback(() => slideListViewportRef.current, []);

  const layout = (
    <SplitPanel.Panel splitId="edit-main" orientation="horizontal" className="h-full" data-ui-region="item-editor-layout">
      {/* LEFT PANEL: LAYERS PANEL */}
      <SplitPanel.Segment id="edit-left" defaultSize={280} minSize={140} collapsible>
        <Panel divider="end">
          <SplitPanel.Panel splitId={'slide-list-panel'} orientation="vertical" className="h-full">
            <SplitPanel.Segment id={'slide-list'} defaultSize={440} minSize={180}>
              <Panel className="min-h-0">
                <Panel.Header>
                  <ItemPicker />
                  <Panel.HeaderActions>
                    <DropdownMenu
                      align="end"
                      trigger={(
                        <Button.Icon variant="default" size="md" label="Add"><Plus /></Button.Icon>
                      )}
                      entries={[
                        { id: 'new-lyric', label: 'New lyric', onSelect: () => actions.openCreateItem('lyric') },
                        { id: 'new-presentation', label: 'New presentation', onSelect: () => actions.openCreateItem('presentation') },
                        { separator: true },
                        { id: 'slide-timing', label: 'Slide timing', disabled: !state.currentItemRef, onSelect: () => setTimingOpen(true) },
                        { id: 'new-slide', label: 'New slide', disabled: !state.currentItem, onSelect: () => { void actions.createSlide(); } },
                      ]}
                    />
                  </Panel.HeaderActions>
                </Panel.Header>
                <Panel.Body className="flex flex-col items-start scrollbar-hidden">
                  {!state.currentItem ? (
                    <EmptyState.Root fill>
                      <EmptyState.Title>No item selected</EmptyState.Title>
                      <EmptyState.Description>Pick a presentation or lyric from the menu above to start editing.</EmptyState.Description>
                    </EmptyState.Root>
                  ) : state.slides.length === 0 ? (
                    <EmptyState.Root fill>
                      <EmptyState.Title>No slides yet</EmptyState.Title>
                      <EmptyState.Description>Click the + button to add your first slide.</EmptyState.Description>
                    </EmptyState.Root>
                  ) : (
                    <ScrollArea className="size-full" viewportRef={slideListViewportRef} viewportClassName="p-2 scroll-p-2">
                        <ItemEditorSlideList getScrollElement={getSlideListScrollElement} />
                    </ScrollArea>
                  )}
                </Panel.Body>
              </Panel>
            </SplitPanel.Segment>
            <SplitPanel.Segment id={"slide-objects"} fill defaultSize={220} minSize={160}>
              <Panel className="min-h-0">
                <Panel.Header>
                  <Panel.HeaderContent>Layers</Panel.HeaderContent>
                </Panel.Header>
                <Panel.Body padded className="scrollbar-hidden">
                  <ItemEditorLayersPanel />
                </Panel.Body>
              </Panel>
            </SplitPanel.Segment>
          </SplitPanel.Panel>
        </Panel>
      </SplitPanel.Segment>

      {/* CENTER PANEL: CANVAS & NOTES PANEL */}
      <SplitPanel.Segment id="edit-center" fill defaultSize={840} minSize={360}>
        <SplitPanel.Panel splitId="edit-center" orientation="vertical" className="h-full">
          <SplitPanel.Segment id="edit-middle" fill defaultSize={620} minSize={240}>
            <PanelErrorBoundary region="Canvas">
              <StagePanel />
            </PanelErrorBoundary>
          </SplitPanel.Segment>
          <SplitPanel.Segment id="edit-bottom" defaultSize={220} minSize={120} collapsible>
            <section data-ui-region="slide-notes-panel" className="relative h-full min-h-0 overflow-hidden border-t border-primary bg-secondary">
              {/* <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex justify-end">
                <div className="pointer-events-auto flex items-center gap-2 rounded-surface border border-primary bg-surface-floating p-1 shadow-sm backdrop-blur-sm">
                  <Button onClick={state.notesPanel.handleResetNotes} disabled={!state.notesPanel.hasSlide || !state.notesPanel.isDirty} variant="ghost">
                    Reset
                  </Button>
                  <Button onClick={state.notesPanel.handleSaveNotes} disabled={!state.notesPanel.canEdit || !state.notesPanel.isDirty}>
                    Save
                  </Button>
                </div>
              </div> */}
              <Textarea
                aria-label="Slide notes"
                value={state.notesPanel.notesDraft}
                onValueChange={state.notesPanel.handleNotesChange}
                onBlur={state.notesPanel.handleSaveNotes}
                placeholder={state.notesPanel.placeholder}
                className="h-full"
              />
            </section>
          </SplitPanel.Segment>
        </SplitPanel.Panel>
      </SplitPanel.Segment>

      {/* RIGHT PANEL: INSPECTOR PANEL*/}
      <SplitPanel.Segment id="edit-right" defaultSize={320} minSize={140} collapsible>
        <PanelErrorBoundary region="Property panel">
          <ItemEditorInspectorPanel />
        </PanelErrorBoundary>
      </SplitPanel.Segment>
    </SplitPanel.Panel>
  );

  return (
    <>
      {layout}
      <SlideTimingModal isOpen={timingOpen} onClose={() => setTimingOpen(false)} />
    </>
  );
}
