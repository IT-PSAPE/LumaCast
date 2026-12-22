import { Broadcast, Eye, Folder, PencilSimple, Trash } from '@phosphor-icons/react';
import type { ComponentType } from 'react';
import { ACTION_METADATA, type ActionRiskClass } from '@lumacast/commands';
import { Button, cn } from '@lumacast/ui';
import { useAgentButtonKeys } from '../agent-keyboard';
import { answerAgentPermission, type AgentPermissionAnswer, type AgentPermissionPrompt } from '../permission-queue';
import { focusComposer } from './chat-focus';
import { approvalQuestion } from './tool-call-summary';
import { useProjectNames } from './use-project-names';

const QUIET = 'border-primary bg-tertiary';
const LOOKS: Record<ActionRiskClass, { Icon: ComponentType<{ className?: string }>; surface: string; icon: string }> = {
  read: { Icon: Eye, surface: QUIET, icon: 'text-secondary' },
  write: { Icon: PencilSimple, surface: QUIET, icon: 'text-secondary' },
  filesystem: { Icon: Folder, surface: QUIET, icon: 'text-secondary' },
  destructive: { Icon: Trash, surface: 'border-error-border bg-error-soft', icon: 'text-error' },
  broadcast: { Icon: Broadcast, surface: 'border-warning-border bg-warning-soft', icon: 'text-warning' },
};

/**
 * One line asking for an answer, under the step that needs it. It never takes
 * focus: someone typing a reply must not approve something with their next
 * Enter. The buttons answer only to a click or a fresh key press.
 */
export function ApprovalRequest({ prompt }: { prompt: AgentPermissionPrompt }) {
  const names = useProjectNames();
  const buttonKeys = useAgentButtonKeys(prompt.requestId);
  const { risk } = ACTION_METADATA[prompt.actionId];
  const { Icon, surface, icon } = LOOKS[risk];
  const question = approvalQuestion(prompt.actionId, prompt.params, names);
  const path = (prompt.params as { path?: unknown } | null)?.path;

  function answer(event: React.MouseEvent<HTMLButtonElement>, value: AgentPermissionAnswer) {
    // The button goes away with its question; keep the keyboard in the chat.
    focusComposer(event.currentTarget);
    answerAgentPermission(prompt.requestId, value);
  }

  return (
    <div role="group" aria-label={question} {...buttonKeys} className={cn('my-1 flex items-center gap-2 rounded-container border py-0.5 pl-2 pr-0.5', surface)}>
      <Icon aria-hidden="true" className={cn('size-3.5 shrink-0', icon)} />
      {/* A long name wraps: what is being allowed must be readable in full. */}
      <span title={typeof path === 'string' ? path : undefined} className="min-w-0 flex-1 text-label-sm font-semibold text-primary wrap-anywhere">{question}</span>
      <div className="flex shrink-0 gap-1">
        <Button size="sm" variant="ghost" onClick={(event) => answer(event, 'deny')}>Block</Button>
        <Button size="sm" onClick={(event) => answer(event, 'always-allow')}>Always Allow</Button>
        <Button size="sm" variant={risk === 'destructive' ? 'default' : 'primary'} onClick={(event) => answer(event, 'allow-once')}>Allow Once</Button>
      </div>
    </div>
  );
}
