import { Info, LockSimple, WarningCircle } from '@phosphor-icons/react';
import { Button, EmptyState } from '@lumacast/ui';
import { problemWords } from '../messages';
import type { StageProps } from '../stage-contract';
import { Message } from './Message';

const icons = { info: Info, warning: WarningCircle, lock: LockSimple };

/** What stands in place of a file that cannot be used, and what can be done about it. */
export function Problem({ file, others, toolCheck, locked, onProblemAction }: StageProps) {
  const words = problemWords(file, others, toolCheck);
  if (!words) return null;
  const Icon = icons[words.icon];
  return <Message icon={<Icon weight="regular" />} tone={words.icon === 'warning' ? 'text-warning' : undefined} title={words.title}>
    <EmptyState.Description role="status">{words.text}</EmptyState.Description>
    <EmptyState.Action>
      {words.actions.map(({ action, label }, index) => <Button key={action} variant={index === words.actions.length - 1 ? 'primary' : 'default'} disabled={locked}
        loading={action === 'check-again' && toolCheck === 'checking'} onClick={() => onProblemAction(action)}>{label}</Button>)}
    </EmptyState.Action>
  </Message>;
}
