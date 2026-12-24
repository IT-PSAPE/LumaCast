import { useEffect, useRef } from 'react';
import { ChannelAddMenu, ChannelList, ConnectedMixerDock, useWorkbenchContext, type StreamSettingsPageId } from '@lumacast/stream-studio';
import { Tabs } from '@lumacast/ui';
import { SourcePanels } from './source-panels';
import { useSceneEditing } from './use-scene-editing';
import { useStreamSources } from './stream-sources-context';
import { useStoredChoice } from './use-stored-choice';

type RightTab = 'mixer' | 'channel' | 'sources';

const TABS = ['mixer', 'channel', 'sources'] as const satisfies readonly RightTab[];

/** Mixer and Channel, and with Studio Mode on the sources of the scene in Preview. Selecting one there opens them. */
export function RightPanel({ onOpenSettings }: { onOpenSettings: (page: StreamSettingsPageId) => void }) {
  const { runtime, features: { sources } } = useWorkbenchContext();
  const { addMenu } = useStreamSources();
  const { editSource } = useSceneEditing();
  const { studioMode } = runtime.project;
  const [storedTab, setTab] = useStoredChoice<RightTab>('lumacast.stream.right-tab', TABS);
  const tab = storedTab === 'sources' && !studioMode ? 'mixer' : storedTab;

  const { selectedSourceId } = sources;
  const shownSourceId = useRef(selectedSourceId);
  useEffect(() => {
    const changed = selectedSourceId !== shownSourceId.current;
    shownSourceId.current = selectedSourceId;
    if (changed && selectedSourceId && studioMode) setTab('sources');
  }, [selectedSourceId, studioMode, setTab]);

  const openSourceProperties = (sourceId: string) => {
    editSource(sourceId);
    if (studioMode) setTab('sources');
  };

  return (
    <div className="flex h-full min-h-0 flex-col border-s border-secondary bg-primary"
      {...(tab === 'sources' ? {} : { 'data-shortcut-panel': 'stream-mixer', 'aria-label': 'Mixer and channels', role: 'region', tabIndex: -1 })}>
      <ConnectedMixerDock onOpenSourceProperties={openSourceProperties} chrome={({ menuButton, body, overlays }) => (
        <Tabs value={tab} onValueChange={(next) => setTab(next as RightTab)} className="contents">
          <div className="flex h-toolbar-sm shrink-0 items-center gap-1.5 border-b border-primary px-1">
            <Tabs.List aria-label="Mixer, channels and sources" divided={false} className="w-auto shrink min-w-0 [&>*]:shrink-0">
              <Tabs.Tab value="mixer">Mixer</Tabs.Tab>
              <Tabs.Tab value="channel">Channel</Tabs.Tab>
              {studioMode && <Tabs.Tab value="sources">Sources</Tabs.Tab>}
            </Tabs.List>
            <div className="ml-auto flex shrink-0 items-center">{tab === 'mixer' ? menuButton : tab === 'channel' ? <ChannelAddMenu /> : addMenu}</div>
          </div>
          <div className="flex min-h-0 flex-1 flex-col">
            {tab === 'mixer' && <div className="flex min-h-0 flex-1 flex-col">{body}</div>}
            {tab === 'channel' && <ChannelList onOpenSettings={onOpenSettings} />}
            {tab === 'sources' && <SourcePanels splitId="stream-edit-right" />}
          </div>
          {overlays}
        </Tabs>
      )} />
    </div>
  );
}
