import { useMemo, useState } from 'react';
import { useMetricsStore, useShallow, type ObsEventCategory } from './metrics-store';
import { SectionShell } from './section-shell';
import { EventRow } from './event-row';
import { Button, SegmentedControl } from '@lumacast/ui';

export function EventTimelineSection() {
  const { events, clearEvents, mirrorEventsToConsole, setMirrorEventsToConsole } = useMetricsStore(
    useShallow((s) => ({
      events: s.events,
      clearEvents: s.clearEvents,
      mirrorEventsToConsole: s.mirrorEventsToConsole,
      setMirrorEventsToConsole: s.setMirrorEventsToConsole,
    })),
  );
  const [filter, setFilter] = useState<'all' | ObsEventCategory>('all');
  const visible = useMemo(() => {
    const base = filter === 'all' ? events : events.filter((event) => event.category === filter);
    return base.slice().reverse();
  }, [events, filter]);
  return (
    <SectionShell
      title="Event timeline"
      subtitle="Recent in-app events, newest first. Cleared on app restart; enable log mirroring to persist them."
      headerExtra={(
        <div className="flex items-center gap-2">
          <Button
            variant={mirrorEventsToConsole ? 'success' : 'outline'}
            size="xs"
            pressed={mirrorEventsToConsole}
            onClick={() => setMirrorEventsToConsole(!mirrorEventsToConsole)}
          >
            {mirrorEventsToConsole ? 'Mirror to logs: on' : 'Mirror to logs: off'}
          </Button>
          <SegmentedControl
            value={filter}
            onValueChange={(next) => { if (typeof next === 'string' && next) setFilter(next as typeof filter); }}
            className="flex-wrap"
          >
            <SegmentedControl.Label value={'all' satisfies 'all' | ObsEventCategory}>All</SegmentedControl.Label>
            <SegmentedControl.Label value={'ndi' satisfies ObsEventCategory}>NDI</SegmentedControl.Label>
            <SegmentedControl.Label value={'layer' satisfies ObsEventCategory}>Layers</SegmentedControl.Label>
            <SegmentedControl.Label value={'overlay' satisfies ObsEventCategory}>Overlays</SegmentedControl.Label>
            <SegmentedControl.Label value={'slide' satisfies ObsEventCategory}>Slides</SegmentedControl.Label>
            <SegmentedControl.Label value={'playback' satisfies ObsEventCategory}>Playback</SegmentedControl.Label>
            <SegmentedControl.Label value={'system' satisfies ObsEventCategory}>System</SegmentedControl.Label>
            <SegmentedControl.Label value={'error' satisfies ObsEventCategory}>Errors</SegmentedControl.Label>
          </SegmentedControl>
          <Button variant="outline" size="xs" onClick={clearEvents}>Clear</Button>
        </div>
      )}
    >
      {visible.length === 0 ? (
        <p className="text-sm text-tertiary">No events yet.</p>
      ) : (
        <div className="max-h-72 overflow-y-auto rounded-control border border-secondary">
          <table className="w-full text-left text-xs">
            <tbody>
              {visible.map((event) => (
                <EventRow key={event.id} event={event} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SectionShell>
  );
}
