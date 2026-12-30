import type { NdiActiveSenderDiagnostics, NdiFrameDropReason, NdiOutputAvailabilityDropCounts, NdiOutputName, NdiTallyState } from '@lumacast/protocol';
import { Accordion, Badge, Label } from '@lumacast/ui';
import { ndiOutputTone, type NdiOutputStatus } from '../../utils/ndi-output-status';
import { DROP_REASONS, OUTPUT_TITLES } from './observability-constants';
import { formatBytes, formatDuration, formatNumber } from './observability-format';
import { PipelineLatencyGroup } from './pipeline-latency-group';
import { Stat, StatGrid } from './stat';

const STATUS_WORDS: Record<NdiOutputStatus['kind'], string> = { off: 'Off', unavailable: 'Unavailable', ready: 'Ready, nobody is watching', live: 'Live' };

function tallyText(tally: NdiTallyState | null): string {
  if (!tally) return 'Not reported';
  if (tally.onProgram) return 'On program';
  return tally.onPreview ? 'In preview' : 'Not in use';
}

function dropReasons(...counts: Array<Partial<Record<NdiFrameDropReason, number>>>): string {
  const seen = counts.flatMap((group) => (Object.entries(group) as Array<[NdiFrameDropReason, number]>).filter(([, count]) => count > 0));
  return seen.length === 0 ? 'None' : seen.map(([reason, count]) => `${DROP_REASONS[reason]}: ${formatNumber(count)}`).join(', ');
}

export function SenderCard({ name, status, sender, availabilityDrops }: {
  name: NdiOutputName;
  status: NdiOutputStatus;
  sender: NdiActiveSenderDiagnostics | null;
  availabilityDrops: NdiOutputAvailabilityDropCounts;
}) {
  return (
    <div role="group" aria-label={`${OUTPUT_TITLES[name]} NDI output`} className="rounded-container border border-secondary">
      <div className="flex items-center justify-between gap-3 px-3 py-2">
        <h3 className="flex min-w-0 items-baseline gap-2">
          <Label.sm tone="primary">{OUTPUT_TITLES[name]}</Label.sm>
          {sender ? <Label.sm tone="muted" title={sender.senderName}>{sender.senderName}</Label.sm> : null}
        </h3>
        <Badge tone={ndiOutputTone[status.kind]}>{STATUS_WORDS[status.kind]}</Badge>
      </div>
      {sender ? <SenderFigures sender={sender} availabilityDrops={availabilityDrops} /> : null}
    </div>
  );
}

function SenderFigures({ sender, availabilityDrops }: { sender: NdiActiveSenderDiagnostics; availabilityDrops: NdiOutputAvailabilityDropCounts }) {
  const { performance, audio } = sender;
  const missed = performance.framesDroppedBackpressure;
  const missedShare = performance.framesCaptured > 0 ? (missed / performance.framesCaptured) * 100 : 0;
  const ms = (value: number) => `${value.toFixed(1)} ms`;
  return (
    <>
      <div className="px-3 pb-3">
        <StatGrid>
          <Stat label="Receivers" value={sender.connectionCount ?? 'Not reported'} />
          <Stat label="At the receiver" value={tallyText(sender.tally)} />
          <Stat label="Running for" value={formatDuration(Date.now() - sender.startedAtMs)} />
          <Stat label="Picture" value={`${sender.width} × ${sender.height}`} />
          <Stat label="Frames sent" value={formatNumber(performance.framesSent)} />
          <Stat label="Frames missed" value={`${formatNumber(missed)} (${missedShare.toFixed(1)}%)`} highlight={missedShare > 1} />
          <Stat label="Sound" value={audio.lastSampleRate > 0 ? `${formatNumber(audio.lastSampleRate)} Hz, ${audio.lastChannels} ch` : 'None'} />
          <Stat label="Audio queue drops" value={audio.audioFramesDropped == null ? 'Not reported' : formatNumber(audio.audioFramesDropped)} highlight={(audio.audioFramesDropped ?? 0) > 0} />
        </StatGrid>
      </div>
      <Accordion size="sm" chevron="trailing" className="border-t border-secondary">
        <Accordion.Item value="details">
          <Accordion.Header className="px-3"><Label.sm tone="secondary">Technical details</Label.sm></Accordion.Header>
          <Accordion.Panel className="flex flex-col gap-4 px-3 pt-1 pb-3">
            <StatGrid>
              <Stat label="Pixel format" value={sender.withAlpha ? 'BGRA' : 'BGRX'} />
              <Stat label="Sending" value={sender.asyncVideoSend ? 'Asynchronous' : 'Synchronous'} />
              <Stat label="Data received" value={formatBytes(performance.bytesReceived)} />
              <Stat label="Frames captured" value={formatNumber(performance.framesCaptured)} />
              <Stat label="Captures skipped" value={formatNumber(performance.skippedCaptures)} />
              <Stat label="Frames repeated" value={formatNumber(performance.framesReplayed)} />
              <Stat label="Frames retried" value={formatNumber(performance.correctiveFrameRetries)} highlight={performance.correctiveFrameRetries > 0} />
              <Stat label="Frames rejected" value={formatNumber(performance.framesRejected)} highlight={performance.framesRejected > 0} />
              <Stat label="Black frames sent" value={formatNumber(performance.blackoutFramesSent)} />
              <Stat label="Last frame size" value={formatBytes(performance.lastFrameBytes)} />
              <Stat label="Capture, average" value={ms(performance.avgCaptureDurationMs)} />
              <Stat label="Readback, average" value={ms(performance.avgReadbackDurationMs)} />
              <Stat label="Send, average" value={ms(performance.avgSendDurationMs)} />
              <Stat label="Send, p95" value={ms(performance.p95SendDurationMs)} highlight={performance.p95SendDurationMs > 16} />
              <Stat label="Send, p99" value={ms(performance.p99SendDurationMs)} highlight={performance.p99SendDurationMs > 33} />
              <Stat label="Send jitter" value={ms(performance.sendIntervalJitterMs)} highlight={performance.sendIntervalJitterMs > 5} />
              <Stat label="Audio frames in" value={formatNumber(audio.audioFramesReceived)} />
              <Stat label="Audio frames sent" value={formatNumber(audio.audioFramesSent)} />
              <Stat label="Silent audio frames" value={formatNumber(audio.audioSilenceFramesSent)} />
              <Stat label="Audio frames rejected" value={formatNumber(audio.audioFramesRejected)} highlight={audio.audioFramesRejected > 0} />
            </StatGrid>
            <p className="text-body-sm text-secondary"><span className="text-tertiary">Why frames were missed:</span> {dropReasons(performance.frameDrops, availabilityDrops)}</p>
            <PipelineLatencyGroup pipeline={performance.pipeline} />
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion>
    </>
  );
}
