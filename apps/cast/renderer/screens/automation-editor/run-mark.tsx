import { CheckCircle, RadioButton, StopCircle, WarningCircle } from '@phosphor-icons/react';
import type { FlowMark } from '../../features/automation';

/** How a step went, on its card or in front of its label. Steps the run has not reached show nothing. */
export function RunMark({ mark }: { mark: FlowMark }) {
  if (mark === 'done') return <CheckCircle weight="fill" role="img" aria-label="Done" className="size-icon-md shrink-0 text-success" />;
  if (mark === 'failed') return <WarningCircle weight="fill" role="img" aria-label="Failed" className="size-icon-md shrink-0 text-error" />;
  if (mark === 'running') return <RadioButton weight="fill" role="img" aria-label="Running" className="size-icon-md shrink-0 text-brand" />;
  if (mark === 'stopped') return <StopCircle role="img" aria-label="Stopped" className="size-icon-md shrink-0 text-tertiary" />;
  return null;
}
