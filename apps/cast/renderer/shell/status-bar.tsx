import { useState } from 'react';
import { Warning } from '@phosphor-icons/react';
import { Body, Button, Label, Popover, Spinner, StatusBar as UiStatusBar, StatusDot, StatusFigures } from '@lumacast/ui';
import { useStatusBarState } from '../contexts/app-context';
import { useOutputChannels } from '../contexts/output-channels';
import { ndiOutputStatusLabel } from '../utils/ndi-output-status';
import { AgentChatTrigger } from '../features/agent';
import { useFrameProblems, useStatusFigures, useStreamSummary, type FrameCount } from '../features/observability';
import './status-bar.css';

// The store's idle text. Stream's summary takes its place so the bar does not read "Live · stream healthy | Ready".
const IDLE_STATUS_TEXT = 'Ready';
const count = new Intl.NumberFormat('en-US');

/** Missed frames, out of the way: an icon while they are happening, and which output they are on behind it. */
function FrameProblems({ counts }: { counts: FrameCount[] }) {
  const { problems, noticeable } = useFrameProblems(counts);
  const [open, setOpen] = useState(false);
  // Frames recovering must not take away the details someone is reading.
  if (!noticeable && !(open && problems.length > 0)) return null;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger render={<Button.Icon size="sm" variant="ghost" label="Missed frames"><Warning weight="fill" className="text-warning" /></Button.Icon>} />
      <Popover.Content placement="top-end" className="w-72">
        <Popover.Title render={<Label.sm tone="primary" />}>Missed frames</Popover.Title>
        <Body.sm tone="secondary">Pictures that were too late to be shown or sent.</Body.sm>
        <table className="cast-status-frames">
          <thead><tr><th scope="col">Output</th><th scope="col">Last minute</th><th scope="col">Total</th></tr></thead>
          <tbody>
            {problems.map(({ id, name, recent, missed }) => (
              <tr key={id}><th scope="row">{name}</th><td>{count.format(recent)}</td><td>{count.format(missed)}</td></tr>
            ))}
          </tbody>
        </table>
      </Popover.Content>
    </Popover.Root>
  );
}

export function StatusBar() {
  const { isRunningOperation, operationText, statusText, statusSeq } = useStatusBarState();
  const outputs = useOutputChannels();
  const labels = outputs.map(({ channel, status }) => ndiOutputStatusLabel(channel.name, status));
  const { captureMissedFrames, droppedFrames, ...figures } = useStatusFigures();
  const counts: FrameCount[] = outputs.filter(({ status }) => status.kind === 'live')
    .map(({ channel, status }) => ({ id: channel.id, name: channel.name, missed: status.missedFrames ?? 0 }));
  if (captureMissedFrames != null) counts.push({ id: 'capture', name: 'Recording and streaming', missed: captureMissedFrames });
  if (droppedFrames != null) counts.push({ id: 'dropped', name: 'Stream upload', missed: droppedFrames });
  const streamSummary = useStreamSummary();
  const displayText = isRunningOperation ? operationText ?? 'Processing...' : statusText;

  return (
    <UiStatusBar data-ui-region="status-bar">
      <UiStatusBar.Start>
        {streamSummary && (
          <UiStatusBar.Item tone={streamSummary.tone} live data-stream-summary={streamSummary.tone} className="cast-status-summary" title={streamSummary.text}>
            <StatusDot tone={streamSummary.tone} />
            <span>{streamSummary.text}</span>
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
      <UiStatusBar.End>
        {/* Output state is announced on change; the toolbar toggles carry the visual state. */}
        <span role="status" aria-live="polite" aria-atomic="true" aria-label="Output state" className="sr-only">
          {`${labels.join('. ')}.`}
        </span>
        <FrameProblems counts={counts} />
        <StatusFigures {...figures} />
        {figures.fps == null && (
          <>
            <UiStatusBar.Divider />
            <UiStatusBar.Item className="shrink-0" title="Measured while Stream’s Program shows video">– FPS</UiStatusBar.Item>
          </>
        )}
        <UiStatusBar.Divider />
        <AgentChatTrigger />
      </UiStatusBar.End>
    </UiStatusBar>
  );
}
