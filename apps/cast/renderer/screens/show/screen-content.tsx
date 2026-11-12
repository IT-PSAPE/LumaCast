import { PanelErrorBoundary } from '@renderer/components/feedback/panel-error-boundary';
import { ResourceDrawer } from './resource-drawer';
import { ProgramPanel } from './program-panel';
import { DeckBrowserToolbar } from '../../features/items';
import { SplitPanel } from '@renderer/components/layout/panel-split/split-panel';
import { PlaylistPanels } from '../../features/playlists';
import { useShowScreen } from './screen-context';
import { ShowBrowserContent } from './browser-content';

export function ShowScreenContent() {
  const { state: { browser } } = useShowScreen();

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
              <DeckBrowserToolbar items={browser.items} showPlaylistTabs={browser.showPlaylistTabs} />
              <div className="min-h-0 flex-1">
                <ShowBrowserContent variant={browser.contentVariant} />
              </div>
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
