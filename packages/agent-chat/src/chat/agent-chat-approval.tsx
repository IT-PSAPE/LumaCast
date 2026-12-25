import { Broadcast, Eye, Folder, PencilSimple, Trash } from '@phosphor-icons/react';
import type { AgentToolRisk } from '@lumacast/agent-model';
import { Button, cn } from '@lumacast/ui';
import { useAgentButtonKeys } from '../agent-keyboard';
import { useAgentApp, type Glyph } from '../app';
import { answerAgentPermission, type AgentPermissionAnswer, type AgentPermissionPrompt } from '../permission-queue';
import { focusComposer } from './chat-focus';

const QUIET = 'border-primary bg-tertiary';
const LOOKS: Record<AgentToolRisk, { Icon: Glyph; surface: string; icon: string }> = {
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
  const { riskOf, useWords } = useAgentApp();
  const words = useWords();
  const buttonKeys = useAgentButtonKeys(prompt.requestId);
  const risk = riskOf(prompt.actionId) ?? 'write';
  const { Icon, surface, icon } = LOOKS[risk];
  const { question, detail, row } = words.approval(prompt.actionId, prompt.params);

  function answer(event: React.MouseEvent<HTMLButtonElement>, value: AgentPermissionAnswer) {
    // The button goes away with its question; keep the keyboard in the chat.
    focusComposer(event.currentTarget);
    answerAgentPermission(prompt.requestId, value);
  }

  return (
    <>
      {row ? (
        <div className="flex min-w-0 gap-2 py-0.5 text-body-sm">
          <span className="shrink-0 text-tertiary">{row.label}</span>
          <span className="min-w-0 text-secondary wrap-anywhere">{row.after}</span>
        </div>
      ) : null}
      <div role="group" aria-label={question} data-agent-approval="" {...buttonKeys} className={cn('my-1 flex items-center gap-2 rounded-container border py-0.5 pl-2 pr-0.5', surface)}>
        <Icon aria-hidden="true" className={cn('size-3.5 shrink-0', icon)} />
        {/* A long name wraps: what is being allowed must be readable in full. */}
        <span title={detail} className="min-w-0 flex-1 text-label-sm font-semibold text-primary wrap-anywhere">{question}</span>
        <div className="flex shrink-0 gap-1">
          <Button size="sm" variant="ghost" onClick={(event) => answer(event, 'deny')}>Block</Button>
          <Button size="sm" onClick={(event) => answer(event, 'always-allow')}>Always Allow</Button>
          <Button size="sm" variant={risk === 'destructive' ? 'default' : 'primary'} onClick={(event) => answer(event, 'allow-once')}>Allow Once</Button>
        </div>
      </div>
    </>
  );
}
