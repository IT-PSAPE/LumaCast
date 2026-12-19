import { useSlideSelectionKeyboard } from '../../hooks/use-slide-selection-keyboard';
import { runFocusedMenuCommand, type FocusedMenuCommand } from '../../utils/focused-menu-actions';
import { useSlideData } from '../../contexts/slide-context';
import { PanelErrorBoundary } from '@renderer/components/feedback/panel-error-boundary';
import { ResourceDrawer } from './resource-drawer';
import { ProgramPanel } from './program-panel';
import { DeckBrowserToolbar } from '../../features/items';
import { SplitPanel } from '@renderer/components/layout/panel-split/split-panel';
import { PlaylistPanels } from '../../features/playlists';
import { useShowScreen } from './screen-context';
import { ShowBrowserContent } from './browser-content';

export function ShowScreenContent() {
  const { currentSlide, liveSlide, isOutputArmedOnCurrent } = useSlideData();
  const { state: { browser } } = useShowScreen();
  const run = async (command: FocusedMenuCommand) => {
    const target = document.activeElement;
    if (target instanceof HTMLElement) await runFocusedMenuCommand(target, command);
  };
  // F6 focuses this section. Its mounted list or grid owns the selection.
  const onSelectionKey = useSlideSelectionKeyboard({
    selectAll: () => { void run('edit.selectAll'); },
    clearSelection: () => { void run('edit.clearSelection'); },
    duplicateSelected: () => run('edit.duplicate'),
    deleteSelected: () => run('edit.delete'),
  });

  return (
    <SplitPanel.Panel splitId="show-main" orientation="horizontal" className="h-full">
      <SplitPanel.Segment id="show-left" defaultSize={300} minSize={140} collapsible>
        <PanelErrorBoundary region="Library">
          <PlaylistPanels />
        </PanelErrorBoundary>
      </SplitPanel.Segment>
      <SplitPanel.Segment id="show-center" fill defaultSize={840} minSize={360}>
        <SplitPanel.Panel splitId="show-center" orientation="vertical" className="h-full">
          <SplitPanel.Segment id="show-middle" fill defaultSize={600} minSize={360} className="flex flex-col">
            <PanelErrorBoundary region="Slide browser">
              {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- F6 targets the browser region for slide selection. */}
              <section
                data-shortcut-panel="slide-browser"
                data-shortcut-selection={JSON.stringify([currentSlide?.id, liveSlide?.id, isOutputArmedOnCurrent])}
                tabIndex={-1}
                aria-label="Slide browser"
                onKeyDown={event => { if (event.currentTarget === event.target) onSelectionKey(event); }}
                className="flex min-h-0 flex-1 flex-col focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
              >
                <DeckBrowserToolbar items={browser.items} showPlaylistTabs={browser.showPlaylistTabs} />
                <div className="min-h-0 flex-1">
                  <ShowBrowserContent variant={browser.contentVariant} />
                </div>
              </section>
            </PanelErrorBoundary>
          </SplitPanel.Segment>
          <SplitPanel.Segment id="show-bottom" defaultSize={260} minSize={96} collapsible>
            <PanelErrorBoundary region="Resources">
              <ResourceDrawer.Root>
                <ResourceDrawer.Header />
                <ResourceDrawer.Body />
              </ResourceDrawer.Root>
            </PanelErrorBoundary>
          </SplitPanel.Segment>
        </SplitPanel.Panel>
      </SplitPanel.Segment>
      <SplitPanel.Segment id="show-right" defaultSize={320} minSize={140} maxSize={360} collapsible>
        <PanelErrorBoundary region="Playback">
          <ProgramPanel />
        </PanelErrorBoundary>
      </SplitPanel.Segment>
    </SplitPanel.Panel>
  );
}
