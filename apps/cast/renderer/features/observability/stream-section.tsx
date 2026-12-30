import { Badge } from '@lumacast/ui';
import { SectionShell } from './section-shell';
import { Stat, StatGrid } from './stat';
import { formatNumber } from './observability-format';
import { usePublishedStreamFigures, useStreamSummary } from './status-figures';

/** What Stream sends and saves. Each figure is there only while it means something. */
export function StreamSection() {
  const summary = useStreamSummary();
  const figures = usePublishedStreamFigures();
  const { bitrateKbps, droppedFrames, recordingDroppedFrames, replayDroppedFrames, fps } = figures ?? {};
  const missed: Array<[string, number | null | undefined]> = [
    ['Frames missed by the stream', droppedFrames], ['Frames missed by the recording', recordingDroppedFrames], ['Frames missed by the replay', replayDroppedFrames],
  ];
  const shown = [
    bitrateKbps != null ? <Stat key="sending" label="Sending" value={`${formatNumber(bitrateKbps)} kbps`} highlight={bitrateKbps === 0} /> : null,
    ...missed.map(([label, count]) => (count != null ? <Stat key={label} label={label} value={formatNumber(count)} highlight={count > 0} /> : null)),
    fps != null ? <Stat key="fps" label="Video in Program" value={`${formatNumber(fps)} pictures per second`} /> : null,
  ].filter((stat) => stat !== null);
  return (
    <SectionShell title="Stream and recording">
      {summary ? <Badge tone={summary.tone}>{summary.text}</Badge> : <p className="text-body-sm text-tertiary">Nothing is streaming or recording.</p>}
      {shown.length > 0 ? <StatGrid>{shown}</StatGrid> : null}
    </SectionShell>
  );
}
