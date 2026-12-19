import { ConnectedSourcesDock, type StreamSettingsPageId } from '@lumacast/stream-studio';
import { PanelErrorBoundary } from '@renderer/components/feedback/panel-error-boundary';
import { SplitPanel } from '@renderer/components/layout/panel-split/split-panel';
import { CenterPanel, type StreamView } from './center-panel';
import { LibraryDrawer } from './library-drawer';
import { PlaylistsPanel } from './playlists-panel';
import { RightPanel } from './right-panel';
import { ScenesPanel } from './scenes-panel';
import { StreamSourcesProvider } from './stream-sources-context';
import { useStreamPageShortcuts } from './stream-shortcuts';
import { useStoredChoice } from './use-stored-choice';

const VIEWS = ['live', 'edit'] as const satisfies readonly StreamView[];

/** Playlists and scenes on the left, Preview and Program in the centre with the library under them, Mixer, Channel or Sources on the right. */
export function StreamScreenContent({ onOpenSettings }: { onOpenSettings: (page: StreamSettingsPageId) => void }) {
  const [view, setView] = useStoredChoice<StreamView>('lumacast.stream.view', VIEWS);
  const newPlaylistId = useStreamPageShortcuts(setView);

  return (
    <ConnectedSourcesDock includeReferencedSourceProperties chrome={(sources) => (
      <StreamSourcesProvider value={sources}>
        <SplitPanel.Panel splitId="stream-main" orientation="horizontal" className="h-full">
          <SplitPanel.Segment id="stream-left" defaultSize={270} minSize={220} maxSize={420} collapsible>
            <SplitPanel.Panel splitId="stream-left" orientation="vertical" className="h-full">
              <SplitPanel.Segment id="stream-playlists" defaultSize={180} minSize={96}>
                <PanelErrorBoundary region="Playlists"><PlaylistsPanel newPlaylistId={newPlaylistId} /></PanelErrorBoundary>
              </SplitPanel.Segment>
              <SplitPanel.Segment id="stream-scenes" fill defaultSize={420} minSize={120}>
                <PanelErrorBoundary region="Scenes"><ScenesPanel /></PanelErrorBoundary>
              </SplitPanel.Segment>
            </SplitPanel.Panel>
          </SplitPanel.Segment>
          <SplitPanel.Segment id="stream-center-split" fill defaultSize={740} minSize={360}>
            <SplitPanel.Panel splitId="stream-center-split" orientation="vertical" className="h-full">
              <SplitPanel.Segment id="stream-center" fill defaultSize={480} minSize={280}>
                <PanelErrorBoundary region="Monitors"><CenterPanel view={view} onViewChange={setView} /></PanelErrorBoundary>
              </SplitPanel.Segment>
              <SplitPanel.Segment id="stream-bottom" defaultSize={340} minSize={120} collapsible>
                <PanelErrorBoundary region="Library"><LibraryDrawer view={view} /></PanelErrorBoundary>
              </SplitPanel.Segment>
            </SplitPanel.Panel>
          </SplitPanel.Segment>
          <SplitPanel.Segment id="stream-right" defaultSize={290} minSize={250} maxSize={420} collapsible>
            <PanelErrorBoundary region="Mixer and channels"><RightPanel view={view} onViewChange={setView} onOpenSettings={onOpenSettings} /></PanelErrorBoundary>
          </SplitPanel.Segment>
        </SplitPanel.Panel>
        {sources.overlays}
      </StreamSourcesProvider>
    )} />
  );
}
