import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { cv } from '@lumacast/ui';
import type { FlowMark } from '../../features/automation';
import { RunMark } from './run-mark';

const label = cv({
  base: 'flex h-6 items-center gap-1.5 whitespace-nowrap rounded-control border px-2 text-label-sm text-primary outline-none transition-colors focus-visible:ring-1 focus-visible:ring-focus-ring',
  variants: {
    kind: { step: '', path: '' },
    look: {
      idle: '',
      selected: 'border-brand',
      running: 'border-brand bg-surface-selected text-brand',
      skipped: 'opacity-40',
    },
  },
  compoundVariants: [
    { kind: 'step', look: ['idle', 'skipped'], className: 'border-transparent' },
    { kind: 'step', look: ['idle', 'skipped', 'selected'], className: 'bg-tertiary hover:bg-surface-hover' },
    { kind: 'path', look: ['idle', 'skipped'], className: 'border-strong hover:border-hover' },
    { kind: 'path', look: ['idle', 'skipped', 'selected'], className: 'bg-primary' },
  ],
});

export interface FlowLabelProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** A path is outlined: it is a way on from a decision, not a step. */
  kind: 'step' | 'path';
  icon?: ReactNode;
  text: string;
  selected: boolean;
  mark: FlowMark;
  ref?: Ref<HTMLButtonElement>;
}

/** Sits on a line and says when, or whether, the flow carries on along it. */
export function FlowLabel({ kind, icon, text, selected, mark, ref, ...button }: FlowLabelProps) {
  const look = mark === 'running' ? 'running' : selected ? 'selected' : mark === 'skipped' ? 'skipped' : 'idle';
  return (
    <button {...button} ref={ref} type="button" aria-pressed={selected} className={label({ kind, look })}>
      {mark === 'done' || mark === 'stopped' ? <RunMark mark={mark} /> : icon && <span aria-hidden="true" className="flex shrink-0 *:size-icon-sm">{icon}</span>}
      {text}
    </button>
  );
}
