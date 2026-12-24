import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { cn, cv, Tooltip } from '@lumacast/ui';
import type { FlowMark } from '../../features/automation';
import { RunMark } from './run-mark';

const card = cv({
  base: 'flex h-14 w-full items-center gap-2.5 rounded-container border bg-secondary px-3 text-left outline-none transition-colors focus-visible:ring-1 focus-visible:ring-focus-ring',
  variants: {
    look: {
      idle: 'border-secondary hover:border-primary',
      selected: 'border-brand',
      running: 'border-brand bg-surface-selected',
      failed: 'border-error',
      skipped: 'border-secondary opacity-40',
    },
  },
});

const iconBox = cv({
  base: 'flex size-7 shrink-0 items-center justify-center rounded-control *:size-icon-md',
  variants: {
    kind: {
      trigger: 'bg-brand-soft text-brand',
      cue: 'bg-tertiary text-secondary',
      decision: 'border border-strong text-primary',
    },
  },
});

export interface FlowCardProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  kind: 'trigger' | 'cue' | 'decision';
  icon: ReactNode;
  /** The quiet first line: what it does. */
  action: string;
  /** The second line: to what. */
  target: string;
  /** Its target still has to be chosen. */
  needsTarget?: boolean;
  selected: boolean;
  mark: FlowMark;
  /** Why it failed. */
  error?: string;
  ref?: Ref<HTMLButtonElement>;
}

/** A step that changes the screen, or a decision. The trigger at the top looks the same. */
export function FlowCard({ kind, icon, action, target, needsTarget = false, selected, mark, error, ref, ...button }: FlowCardProps) {
  const look = mark === 'failed' ? 'failed' : mark === 'running' ? 'running' : selected ? 'selected' : mark === 'skipped' ? 'skipped' : 'idle';
  return (
    <Tooltip content={error} disabled={!error}>
      <button {...button} ref={ref} type="button" aria-pressed={selected} className={card({ look })}>
        <span aria-hidden="true" className={iconBox({ kind })}>{icon}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-label-sm text-tertiary">{action}</span>
          <span className={cn('truncate text-label-sm', needsTarget ? 'text-warning' : 'text-primary')}>{target}</span>
        </span>
        <RunMark mark={mark} />
      </button>
    </Tooltip>
  );
}
