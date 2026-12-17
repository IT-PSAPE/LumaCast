import { Spinner, StatusBar as UiStatusBar, StatusDot, StatusFigures } from '@lumacast/ui';
import type { NdiOutputName } from '@lumacast/protocol';
import { useNdiOutputStatus, useStatusBarState } from '../contexts/app-context';
import { ndiOutputStatusLabel } from '../utils/ndi-output-status';
import { useStatusFigures, useStreamSummary } from '../features/observability';

// The store's idle text. Stream's summary takes its place so the bar does not read "Live · stream healthy | Ready".
const IDLE_STATUS_TEXT = 'Ready';

const OUTPUTS: ReadonlyArray<{ name: NdiOutputName; label: string }> = [
  { name: 'audience', label: 'Audience' },
  { name: 'stage', label: 'Stage' },
];

export function StatusBar() {
  const { isRunningOperation, operationText, statusText, statusSeq } = useStatusBarState();
  const statuses = useNdiOutputStatus();
  const labels = OUTPUTS.map(({ name, label }) => ndiOutputStatusLabel(label, statuses[name]));
  const figures = useStatusFigures();
  const streamSummary = useStreamSummary();
  const displayText = isRunningOperation ? operationText ?? 'Processing...' : statusText;

  return (
    <UiStatusBar data-ui-region="status-bar">
      <UiStatusBar.Start>
        {streamSummary && (
          <UiStatusBar.Item tone={streamSummary.tone} live data-stream-summary={streamSummary.tone}>
            <StatusDot tone={streamSummary.tone} />
            {streamSummary.text}
          </UiStatusBar.Item>
        )}
        {streamSummary && !isRunningOperation && displayText === IDLE_STATUS_TEXT ? null : (
          <UiStatusBar.Item>
            {isRunningOperation && <Spinner size="xs" />}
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
        <StatusFigures {...figures} />
      </UiStatusBar.End>
    </UiStatusBar>
  );
}
