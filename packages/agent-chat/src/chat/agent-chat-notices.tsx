import { Warning, XCircle } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { AGENT_PROVIDERS, prettifyModelId, type AgentMessagePart } from '@lumacast/agent-model';
import { Button, cn } from '@lumacast/ui';
import { useAgentApp } from '../app';
import { useAgentChat, useOpenAssistantSettings } from './agent-chat-context';

/** Something went wrong, in a line or two, with what to do about it underneath. */
export function Notice({ tone = 'warning', title, detail, children }: { tone?: 'warning' | 'error'; title: string; detail?: ReactNode; children?: ReactNode }) {
  const Icon = tone === 'error' ? XCircle : Warning;
  return (
    <div className="flex w-full gap-2">
      <Icon aria-hidden="true" className={cn('size-icon-md shrink-0', tone === 'error' ? 'text-error' : 'text-warning')} />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
        <div role="alert" className="flex flex-col gap-1">
          <span className="text-label-sm text-primary wrap-anywhere">{title}</span>
          {detail ? <span className="text-body-sm text-tertiary wrap-anywhere">{detail}</span> : null}
        </div>
        {children ? <div className="mt-1 flex flex-wrap gap-2">{children}</div> : null}
      </div>
    </div>
  );
}

export function ModelGoneNotice({ model, onChooseModel }: { model: string | null; onChooseModel: (() => void) | null }) {
  return (
    <Notice title={`${model ? prettifyModelId(model) : 'This model'} is no longer available.`} detail="Pick another model to keep chatting.">
      {onChooseModel ? <Button size="md" onClick={onChooseModel}>Choose Model</Button> : null}
    </Notice>
  );
}

/** For a model that was chosen before, or that refused its first picture just now. */
export function ModelBlindNotice({ model, onChooseModel }: { model: string | null; onChooseModel: () => void }) {
  return (
    <Notice title={`${model ? prettifyModelId(model) : 'This model'} can’t look at pictures.`} detail="The assistant can’t check its work with it. Pick another model.">
      <Button size="md" onClick={onChooseModel}>Choose Model</Button>
    </Notice>
  );
}

const SETTINGS_ERRORS = new Set(['auth', 'no-credential', 'not-configured', 'agent-disabled']);

/** Why a reply failed. Only the last one can still be acted on. */
export function RunErrorNotice({ error, changedSomething, isLast, onChooseModel }: {
  error: Extract<AgentMessagePart, { type: 'error' }>;
  /** Whether a step of this reply went through before it failed. */
  changedSomething: boolean;
  isLast: boolean;
  onChooseModel: () => void;
}) {
  const { state, actions } = useAgentChat();
  const { copy: appCopy } = useAgentApp();
  const openSettings = useOpenAssistantSettings('providers');
  const { provider, model } = state.model;
  const ownServer = provider === 'openai-compatible';
  const providerName = ownServer ? 'your server' : AGENT_PROVIDERS.find((info) => info.id === provider)?.label ?? 'the provider';
  const status = state.credentialStatuses.find((candidate) => candidate.provider === provider);
  const say = (...sentences: string[]) => [...sentences, ...(changedSomething ? [] : [appCopy.nothingChanged])].join(' ');

  // Another model has been picked since, so there is something to try again.
  if (error.code === 'invalid-model' && !(isLast && (state.modelValidation === 'valid' || state.modelValidation === 'no-pictures'))) {
    return <ModelGoneNotice model={isLast ? model : null} onChooseModel={isLast ? onChooseModel : null} />;
  }

  const needsSettings = SETTINGS_ERRORS.has(error.code);
  // Fixed in the meantime: the statuses are read again each time the chat opens.
  const keyWorks = status?.connection === 'key' && !status.keyRejected && error.code !== 'agent-disabled';
  const connected = keyWorks || status?.connection === 'app';
  const copy = error.code === 'auth' && status?.app && status.connection !== 'key'
    ? { title: `${status.app.name} isn’t signed in.`, detail: say(`Sign in to ${status.app.name}, then try again.`) }
    : error.code === 'auth' ? { title: `${ownServer ? 'Your server' : providerName} didn’t accept your API key.`, detail: say('It may have been revoked or expired.') }
    : error.code === 'network' ? { title: `Couldn’t reach ${providerName}.`, detail: say(ownServer ? 'Check that it is running.' : 'Check the internet connection.') }
    : { title: error.message, detail: say() };

  return (
    <Notice tone={needsSettings ? 'error' : 'warning'} title={copy.title} detail={copy.detail}>
      {isLast && needsSettings && !keyWorks ? <Button size="md" onClick={openSettings}>Fix in Settings</Button> : null}
      {isLast && error.code === 'no-pictures' ? <Button size="md" onClick={onChooseModel}>Choose Model</Button> : null}
      {isLast && (!needsSettings || connected) ? <Button size="md" disabled={state.sending} onClick={() => void actions.retry()}>Retry</Button> : null}
    </Notice>
  );
}

/** A message that may not have arrived. Its text and files are kept until the person decides. */
export function SendFailureNotice() {
  const { state, actions } = useAgentChat();
  const failure = state.sendFailure;
  if (!failure) return null;
  const { threadId } = failure;
  return (
    <Notice
      tone="error"
      title={failure.operation === 'send'
        ? 'Couldn’t confirm message delivery. Check the conversation before sending again.'
        : 'Couldn’t create the conversation.'}
      detail={state.refreshError ? `Couldn’t refresh the conversation. ${state.refreshError}` : failure.message}
    >
      <Button size="md" disabled={state.sending} onClick={() => actions.restoreSendFailure(failure)}>
        {threadId === null && state.threadId !== null ? 'Restore Draft Here' : 'Restore Draft'}
      </Button>
      {threadId ? (
        <Button size="md" disabled={state.sending || state.refreshing} onClick={() => void actions.refreshThread(threadId)}>
          {state.refreshing ? 'Refreshing…' : 'Refresh Conversation'}
        </Button>
      ) : null}
      <Button size="md" variant="ghost" onClick={() => actions.dismissSendFailure(failure.id)}>Dismiss</Button>
    </Notice>
  );
}
