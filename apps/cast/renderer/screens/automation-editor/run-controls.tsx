import { Play } from '@phosphor-icons/react';
import type { AutomationRunOutcome } from '@lumacast/automation';
import { Badge, Button } from '@lumacast/ui';
import { useAutomation } from '../../features/automation';
import { useSessionLock } from '../../contexts/session/session-store';
import { useAutomationEditorScreen } from './screen-context';
import { formatElapsed } from './step-text';
import { useNow } from './use-now';

const OUTCOMES: Record<AutomationRunOutcome, { word: string; tone: 'success' | 'error' | 'neutral' }> = {
  finished: { word: 'Finished', tone: 'success' },
  failed: { word: 'Failed', tone: 'error' },
  cancelled: { word: 'Cancelled', tone: 'neutral' },
};

/** Starts the open automation, says how its run is going, and stops it. */
export function RunControls() {
  const { state: { currentAutomation, steps, run, isRunning, hasPendingChanges, isPushingChanges }, actions: { runCurrentAutomation } } = useAutomationEditorScreen();
  const { actions: { stopAutomation } } = useAutomation();
  const locked = useSessionLock('automation') !== null;
  const now = useNow(isRunning);
  if (!currentAutomation) return null;

  const outcome = run?.outcome ? OUTCOMES[run.outcome] : null;
  return (
    <div className="absolute right-4 top-4 flex items-center gap-2">
      {run && (
        <Badge tone={outcome?.tone ?? 'brand'} className="tabular-nums">
          {`${outcome?.word ?? 'Running'} ${formatElapsed((run.endedAt ?? now) - run.startedAt)}`}
        </Badge>
      )}
      {isRunning ? (
        <>
          <Button size="md" disabled={locked} onClick={() => stopAutomation(currentAutomation.id, 'revert')}>Revert</Button>
          <Button size="md" disabled={locked} onClick={() => stopAutomation(currentAutomation.id, 'cancel')}>Cancel</Button>
        </>
      ) : (
        // Saving first can reject when the automation no longer exists (#214). mutatePatch has already reported it (#221).
        <Button size="md" disabled={locked || steps.length === 0 || isPushingChanges} onClick={() => { void runCurrentAutomation().catch(() => undefined); }}>
          <span className="inline-flex items-center gap-1.5">
            <Play className="size-icon-sm" />
            {hasPendingChanges ? 'Save and run' : 'Run now'}
          </span>
        </Button>
      )}
    </div>
  );
}
