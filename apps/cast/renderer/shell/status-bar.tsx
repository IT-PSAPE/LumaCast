import { Spinner, StatusBar as UiStatusBar, StatusFigures } from '@lumacast/ui';
import type { NdiOutputName } from '@lumacast/protocol';
import { useNdiOutputStatus, useStatusBarState } from '../contexts/app-context';
import { ndiOutputStatusLabel } from '../utils/ndi-output-status';
import { useStatusFigures } from '../features/observability';

const OUTPUTS: ReadonlyArray<{ name: NdiOutputName; label: string }> = [
  { name: 'audience', label: 'Audience' },
  { name: 'stage', label: 'Stage' },
];

export function StatusBar() {
  const { isRunningOperation, operationText, statusText, statusSeq } = useStatusBarState();
  const statuses = useNdiOutputStatus();
  const labels = OUTPUTS.map(({ name, label }) => ndiOutputStatusLabel(label, statuses[name]));
  const figures = useStatusFigures();
  const displayText = isRunningOperation ? operationText ?? 'Processing...' : statusText;

  return (
    <UiStatusBar data-ui-region="status-bar">
      <UiStatusBar.Start>
        <UiStatusBar.Item>
          {isRunningOperation && <Spinner size="xs" />}
          <span role="status" aria-live="polite" aria-label="Status">
            {/* Keyed by the message sequence so Take/Clear/etc. announce again even
                when the text repeats ("All layers cleared" twice). */}
            <span key={statusSeq}>{displayText}</span>
          </span>
        </UiStatusBar.Item>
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
