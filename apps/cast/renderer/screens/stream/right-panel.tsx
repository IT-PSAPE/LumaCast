import { ChannelAddMenu, ChannelList, ConnectedMixerDock, useStreamStudio, type StreamSettingsPageId } from '@lumacast/stream-studio';
import { EmptyState, Panel, ScrollArea, Tabs } from '@lumacast/ui';
import { SplitPanel } from '@renderer/components/layout/panel-split/split-panel';
import { PanelErrorBoundary } from '@renderer/components/feedback/panel-error-boundary';
import type { StreamView } from './center-panel';
import { useStreamSources } from './stream-sources-context';
import { useStoredChoice } from './use-stored-choice';

type LiveTab = 'mixer' | 'channel';

const LIVE_TABS = ['mixer', 'channel'] as const satisfies readonly LiveTab[];

function LivePanel({ onOpenSettings }: { onOpenSettings: (page: StreamSettingsPageId) => void }) {
  const { runtimeStats } = useStreamStudio();
  const [tab, setTab] = useStoredChoice<LiveTab>('lumacast.stream.right-tab', LIVE_TABS);
  return (
    <ConnectedMixerDock chrome={({ menuButton, body, overlays }) => (
      <Tabs value={tab} onValueChange={(next) => setTab(next as LiveTab)} className="contents">
        <div className="flex h-toolbar-sm shrink-0 items-center gap-1.5 border-b border-primary px-1">
          <Tabs.List aria-label="Mixer and channels" divided={false} className="w-auto shrink min-w-0 [&>*]:shrink-0">
            <Tabs.Tab value="mixer">Mixer</Tabs.Tab>
            <Tabs.Tab value="channel">Channel</Tabs.Tab>
          </Tabs.List>
          <div className="ml-auto flex shrink-0 items-center">{tab === 'mixer' ? menuButton : <ChannelAddMenu />}</div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col">
          {tab === 'mixer'
            ? <div className="flex min-h-0 flex-1 flex-col">{body}</div>
            : <ChannelList
              onOpenSettings={onOpenSettings}
              recordingWrittenBytes={runtimeStats?.recordingBytes ?? null}
              freeDiskBytes={runtimeStats?.diskFreeBytes ?? null}
            />}
        </div>
        {overlays}
      </Tabs>
    )} />
  );
}

function EditPanel() {
  const { addMenu, body, properties } = useStreamSources();
  return (
    <SplitPanel.Panel splitId="stream-edit-right" orientation="vertical" className="h-full">
      <SplitPanel.Segment id="stream-sources" defaultSize={170} minSize={96}>
        <Panel>
          <Panel.Header>
            <Panel.HeaderContent>Sources</Panel.HeaderContent>
            <Panel.HeaderActions>{addMenu}</Panel.HeaderActions>
          </Panel.Header>
          <Panel.Body>{body}</Panel.Body>
        </Panel>
      </SplitPanel.Segment>
      <SplitPanel.Segment id="stream-properties" fill defaultSize={420} minSize={140}>
        <PanelErrorBoundary region="Source properties">
          {properties
            ? <ScrollArea className="h-full">{properties}</ScrollArea>
            : <EmptyState.Root fill><EmptyState.Title>Select a source</EmptyState.Title></EmptyState.Root>}
        </PanelErrorBoundary>
      </SplitPanel.Segment>
    </SplitPanel.Panel>
  );
}

/** Live: Mixer and Channel tabs. Edit: the scene's sources over the selected source's properties. */
export function RightPanel({ view, onOpenSettings }: { view: StreamView; onOpenSettings: (page: StreamSettingsPageId) => void }) {
  return (
    <div className="flex h-full min-h-0 flex-col border-s border-secondary bg-primary">
      {view === 'live' ? <LivePanel onOpenSettings={onOpenSettings} /> : <EditPanel />}
    </div>
  );
}
