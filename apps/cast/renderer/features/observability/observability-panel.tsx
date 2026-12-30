import { useState } from 'react';
import { Tabs } from '@lumacast/ui';
import { AudioHealthSection } from './audio-health-section';
import { EventsView } from './events-view';
import { ImageCacheSection } from './image-cache-section';
import { LogsView } from './logs-view';
import { MemorySection } from './memory-section';
import { NdiOutputsSection } from './ndi-outputs-section';
import { StreamSection } from './stream-section';
import { VideosSection } from './videos-section';
import { WindowRefreshSection } from './window-refresh-section';

const SECTIONS = 'flex flex-col gap-5';

export function ObservabilityPanel() {
  const [view, setView] = useState('outputs');
  return (
    <Tabs value={view} onValueChange={setView} className="@container/observability gap-5">
      <Tabs.List aria-label="Observability">
        <Tabs.Tab value="outputs">Outputs</Tabs.Tab>
        <Tabs.Tab value="performance">Performance</Tabs.Tab>
        <Tabs.Tab value="events">Events</Tabs.Tab>
        <Tabs.Tab value="logs">Logs</Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel value="outputs" className={SECTIONS}>
        <StreamSection />
        <NdiOutputsSection />
      </Tabs.Panel>
      <Tabs.Panel value="performance" className={SECTIONS}>
        <WindowRefreshSection />
        <VideosSection />
        <AudioHealthSection />
        <MemorySection />
        <ImageCacheSection />
      </Tabs.Panel>
      <Tabs.Panel value="events"><EventsView /></Tabs.Panel>
      <Tabs.Panel value="logs"><LogsView /></Tabs.Panel>
    </Tabs>
  );
}
