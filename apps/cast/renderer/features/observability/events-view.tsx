import { useMemo, useState } from 'react';
import { WarningCircle, Warning } from '@phosphor-icons/react';
import { Badge, Button, EmptyState, Field, SegmentedControl, Select, Switch } from '@lumacast/ui';
import { useMetricsStore, useShallow, type ObsEvent, type ObsEventCategory, type ObsEventLevel } from './metrics-store';
import { CATEGORY_TITLES, LEVEL_TITLES } from './observability-constants';
import { colorForLevel, describeDetails, VIEW_HEIGHT } from './observability-format';

type CategoryFilter = 'all' | ObsEventCategory;
type LevelFilter = 'all' | Exclude<ObsEventLevel, 'info'>;

/** What LumaCast did, newest first. A failed stream is found under Stream and under Error. */
export function EventsView() {
  const { events, clearEvents, mirrorEventsToConsole, setMirrorEventsToConsole } = useMetricsStore(
    useShallow((s) => ({
      events: s.events,
      clearEvents: s.clearEvents,
      mirrorEventsToConsole: s.mirrorEventsToConsole,
      setMirrorEventsToConsole: s.setMirrorEventsToConsole,
    })),
  );
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [level, setLevel] = useState<LevelFilter>('all');
  const visible = useMemo(() => events
    .filter((event) => (category === 'all' || event.category === category) && (level === 'all' || event.level === level))
    .reverse(), [category, events, level]);

  return (
    <div className="flex flex-col gap-3">
      <div role="toolbar" aria-label="Events" className="flex items-center gap-2">
        <Select<CategoryFilter> size="sm" value={category} onValueChange={setCategory} aria-label="Show events from" className="w-40">
          <Select.Option value="all">Everything</Select.Option>
          <Select.Separator />
          {(Object.keys(CATEGORY_TITLES) as ObsEventCategory[]).map((id) => <Select.Option key={id} value={id}>{CATEGORY_TITLES[id]}</Select.Option>)}
        </Select>
        <SegmentedControl aria-label="Level" value={level} onValueChange={(next) => setLevel(next as LevelFilter)}>
          <SegmentedControl.Label value="all">All</SegmentedControl.Label>
          <SegmentedControl.Label value="warn">{LEVEL_TITLES.warn}</SegmentedControl.Label>
          <SegmentedControl.Label value="error">{LEVEL_TITLES.error}</SegmentedControl.Label>
        </SegmentedControl>
        <Button size="sm" className="ml-auto" onClick={clearEvents} disabled={events.length === 0}>Clear</Button>
      </div>
      <div className={`${VIEW_HEIGHT} overflow-y-auto rounded-container border border-secondary`}>
        {visible.length === 0 ? (
          <EmptyState.Root fill><EmptyState.Title>{events.length === 0 ? 'No events yet' : 'No matching events'}</EmptyState.Title></EmptyState.Root>
        ) : (
          <ul aria-label="Events" className="select-text">
            {visible.map((event) => <EventRow key={event.id} event={event} />)}
          </ul>
        )}
      </div>
      <Field labelPlacement="inline" size="sm">
        <Field.Label>Also write events to the log file</Field.Label>
        <Switch checked={mirrorEventsToConsole} onCheckedChange={setMirrorEventsToConsole} />
      </Field>
    </div>
  );
}

const timeOf = (ms: number): string => new Date(ms).toLocaleTimeString();

function EventRow({ event }: { event: ObsEvent }) {
  const { category, level, message, details, count } = event;
  const facts = describeDetails(details);
  const LevelIcon = level === 'error' ? WarningCircle : Warning;
  return (
    <li className="flex items-baseline gap-3 border-b border-secondary px-3 py-1.5 text-body-sm last:border-b-0">
      <time className="w-20 shrink-0 text-tertiary tabular-nums">{timeOf(event.capturedAtMs)}</time>
      <span className="w-20 shrink-0 text-tertiary">{CATEGORY_TITLES[category]}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 wrap-anywhere">
        <span className={colorForLevel(level)}>
          {level === 'info' ? null : <LevelIcon role="img" aria-label={LEVEL_TITLES[level]} className="mr-1 inline size-icon-sm align-[-0.125em]" />}
          {message}
        </span>
        {count > 1 ? <Badge size="sm">{count} times since {timeOf(event.firstCapturedAtMs)}</Badge> : null}
        {facts.length > 0 ? (
          <dl className="flex flex-wrap gap-x-3 text-tertiary">
            {facts.map(({ label, value }) => <div key={label}><dt className="inline">{label}: </dt><dd className="inline text-secondary">{value}</dd></div>)}
          </dl>
        ) : null}
      </div>
    </li>
  );
}
