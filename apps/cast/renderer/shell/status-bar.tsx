import { StatusBar as UiStatusBar, StatusDot } from '@lumacast/ui';
import type { NdiOutputName } from '@lumacast/protocol';
import { useNdiOutputStatus, useStatusBarState } from '../contexts/app-context';
import { ndiOutputStatusLabel, type NdiOutputStatus } from '../utils/ndi-output-status';
import { AgentChatTrigger } from '../features/agent';

// Tally contract: red = on-air, green = ready. Ready is `success`, not
// `neutral` — a neutral dot is `bg-tertiary`, one step from the bar's own
// `bg-secondary`, which renders it invisible at 6px. The same status drives the
// toolbar toggles, so the two can never disagree.
function dotTone(status: NdiOutputStatus): 'error' | 'success' | 'warning' | 'neutral' {
  switch (status.kind) {
    case 'live': return 'error';
    case 'ready': return 'success';
    case 'unavailable': return 'warning';
    case 'off': return 'neutral';
  }
}

const OUTPUTS: ReadonlyArray<{ name: NdiOutputName; label: string }> = [
  { name: 'audience', label: 'Audience' },
  { name: 'stage', label: 'Stage' },
];

export function StatusBar() {
  const { isRunningOperation, operationText, statusText, statusSeq } = useStatusBarState();
  const statuses = useNdiOutputStatus();
  const labels = OUTPUTS.map(({ name, label }) => ndiOutputStatusLabel(label, statuses[name]));
  const displayText = isRunningOperation ? operationText ?? 'Processing...' : statusText;

  return (
    <UiStatusBar data-ui-region="status-bar">
      <UiStatusBar.Start>
        <UiStatusBar.Item busy={isRunningOperation}>
          <span role="status" aria-live="polite" aria-label="Status">
            {/* Keyed by the message sequence so Take/Clear/etc. announce again even
                when the text repeats ("All layers cleared" twice). */}
            <span key={statusSeq}>{displayText}</span>
          </span>
        </UiStatusBar.Item>
      </UiStatusBar.Start>
      <UiStatusBar.End>
        {/* On-air state is announced on change; the dots below are visual only. */}
        <span role="status" aria-live="polite" aria-atomic="true" aria-label="Output state" className="sr-only">
          {`${labels.join('. ')}.`}
        </span>
        {OUTPUTS.map(({ name }, index) => (
          <UiStatusBar.Item key={name} icon={<StatusDot tone={dotTone(statuses[name])} />}>{labels[index]}</UiStatusBar.Item>
        ))}
        <AgentChatTrigger />
      </UiStatusBar.End>
    </UiStatusBar>
  );
}
