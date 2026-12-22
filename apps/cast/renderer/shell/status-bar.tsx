import { Popover, Spinner, StatusBar as UiStatusBar, StatusDot, StatusFigures } from '@lumacast/ui';
import { useStatusBarState } from '../contexts/app-context';
import { useOutputChannels } from '../contexts/output-channels';
import { ndiOutputStatusLabel } from '../utils/ndi-output-status';
import { AgentChatTrigger } from '../features/agent';
import { SessionTrigger } from '../features/session';
import { useStatusFigures, useStreamSummary } from '../features/observability';
import './status-bar.css';

// The store's idle text. Stream's summary takes its place so the bar does not read "Live · stream healthy | Ready".
const IDLE_STATUS_TEXT = 'Ready';
const compactFrameCount = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

function FrameDiagnostics({ displayMisses, missed, ndiMissedFrames, captureMissedFrames, repeatedFrames, compact = false }: {
  displayMisses: ReturnType<typeof useOutputChannels>;
  missed: number;
  ndiMissedFrames?: number;
  captureMissedFrames?: number;
  repeatedFrames?: number;
  compact?: boolean;
}) {
  const count = (value: number) => compact && value >= 1_000_000 ? compactFrameCount.format(value) : String(value);
  return <>
    {missed > 0 && (
      <UiStatusBar.Item tone="warning" title={displayMisses.map(({ channel, status }) =>
        `${channel.name} missed ${status.missedFrames} display frames`).join(' · ')}>
        Display missed {count(missed)}
      </UiStatusBar.Item>
    )}
    {ndiMissedFrames != null && ndiMissedFrames > 0 && (
      <UiStatusBar.Item tone="warning" title={`Stream NDI send intervals missed since starting the output · ${ndiMissedFrames}`}>
        NDI missed {count(ndiMissedFrames)}
      </UiStatusBar.Item>
    )}
    {captureMissedFrames != null && captureMissedFrames > 0 && (
      <UiStatusBar.Item tone="warning" title={`Capture clock slots and backpressure frames missed by active outputs · ${captureMissedFrames}`}>
        Capture missed {count(captureMissedFrames)}
      </UiStatusBar.Item>
    )}
    {repeatedFrames != null && repeatedFrames > 0 && (
      <UiStatusBar.Item title={`Highest number of frames repeated by a live encoder to maintain the output rate · ${repeatedFrames}`}>
        Repeated {count(repeatedFrames)}
      </UiStatusBar.Item>
    )}
  </>;
}

export function StatusBar() {
  const { isRunningOperation, operationText, statusText, statusSeq } = useStatusBarState();
  const outputs = useOutputChannels();
  const labels = outputs.map(({ channel, status }) => ndiOutputStatusLabel(channel.name, status));
  const { ndiMissedFrames, captureMissedFrames, repeatedFrames, ...figures } = useStatusFigures();
  const { cpuPercent, memoryBytes, memoryEstimated, diskFreeBytes, fps, ...transferFigures } = figures;
  const displayMisses = outputs.filter(({ status }) => status.kind === 'live' && status.missedFrames);
  const missed = displayMisses.reduce((total, { status }) => total + (status.missedFrames ?? 0), 0);
  const streamSummary = useStreamSummary();
  const displayText = isRunningOperation ? operationText ?? 'Processing...' : statusText;
  const hasSystemFigures = [cpuPercent, memoryBytes, diskFreeBytes, fps].some((value) => typeof value === 'number' && Number.isFinite(value));
  const hasTransferFigures = transferFigures.network !== undefined || typeof transferFigures.bitrateKbps === 'number';
  const hasFrameWarnings = missed > 0 || (ndiMissedFrames ?? 0) > 0 || (captureMissedFrames ?? 0) > 0 || (transferFigures.droppedFrames ?? 0) > 0;
  const hasActivity = Boolean(streamSummary || hasFrameWarnings || repeatedFrames || transferFigures.bitrateKbps != null);
  const detailsLabel = hasFrameWarnings ? 'Frame warnings' : repeatedFrames ? 'Frame details' : 'Status details';
  const diagnostics = { displayMisses, missed, ndiMissedFrames, captureMissedFrames, repeatedFrames };

  return (
    <UiStatusBar data-ui-region="status-bar" className="cast-status-bar">
      <UiStatusBar.Start className="cast-status-start">
        {streamSummary && (
          <UiStatusBar.Item tone={streamSummary.tone} live data-stream-summary={streamSummary.tone}>
            <StatusDot tone={streamSummary.tone} />
            {streamSummary.text}
          </UiStatusBar.Item>
        )}
        {streamSummary && !isRunningOperation && displayText === IDLE_STATUS_TEXT ? null : (
          <UiStatusBar.Item className="cast-status-message" title={displayText}>
            {isRunningOperation && <Spinner size="sm" />}
            <span role="status" aria-live="polite" aria-label="Status">
              {/* Keyed by the message sequence so Take/Clear/etc. announce again even
                  when the text repeats ("All layers cleared" twice). */}
              <span key={statusSeq}>{displayText}</span>
            </span>
          </UiStatusBar.Item>
        )}
      </UiStatusBar.Start>
      <UiStatusBar.End className="cast-status-end" data-status-activity={hasActivity || undefined}>
        {/* Output state is announced on change; the toolbar toggles carry the visual state. */}
        <span role="status" aria-live="polite" aria-atomic="true" aria-label="Output state" className="sr-only">
          {`${labels.join('. ')}.`}
        </span>
        <div className="cast-status-frame-diagnostics">
          <FrameDiagnostics {...diagnostics} compact />
        </div>
        <div className="cast-status-transfer"><StatusFigures {...transferFigures} /></div>
        {hasSystemFigures && (
          <div className="cast-status-system">
            {hasTransferFigures && <UiStatusBar.Divider />}
            <StatusFigures cpuPercent={cpuPercent} memoryBytes={memoryBytes} memoryEstimated={memoryEstimated} diskFreeBytes={diskFreeBytes} fps={fps} />
          </div>
        )}
        <Popover.Root>
          <Popover.Trigger className={`cast-status-details-trigger${hasFrameWarnings ? ' cast-status-warning' : ''}`}>
            {detailsLabel}
          </Popover.Trigger>
          <Popover.Content placement="top-end" className="cast-status-details">
            <Popover.Title className="cast-status-detail-title">Status details</Popover.Title>
            <div className="cast-status-detail-figures">
              <FrameDiagnostics {...diagnostics} />
              <StatusFigures {...figures} />
            </div>
            {displayMisses.length > 0 && (
              <ul className="cast-status-detail-outputs">
                {displayMisses.map(({ channel, status }) => (
                  <li key={channel.id}>{channel.name} missed {status.missedFrames} display frames</li>
                ))}
              </ul>
            )}
          </Popover.Content>
        </Popover.Root>
      </UiStatusBar.End>
      {/* Outside End, whose figures give way in a narrow window. */}
      <UiStatusBar.Divider />
      <SessionTrigger />
      <AgentChatTrigger />
    </UiStatusBar>
  );
}
