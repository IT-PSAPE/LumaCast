import { Square } from '@phosphor-icons/react';
import { useEffect, useRef } from 'react';
import { Button, ArrowUp } from '@lumacast/ui';
import { useWorkbench } from '@renderer/contexts/workbench-context';
import { useAgentChat } from './agent-chat-context';
import { isConfigured } from './agent-chat-format';
import { ModelPicker } from './agent-chat-model-picker';
import { isPlainAgentKey } from '../agent-keyboard';

function autoGrowTextarea(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = 'auto';
  const style = window.getComputedStyle(el);
  const lineHeight = Number.parseFloat(style.lineHeight) || 20;
  const paddingTop = Number.parseFloat(style.paddingTop) || 0;
  const paddingBottom = Number.parseFloat(style.paddingBottom) || 0;
  const maxHeight = lineHeight * 6 + paddingTop + paddingBottom;
  el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
  el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden';
}

export function Composer() {
  const { state, actions, isRunning } = useAgentChat();
  const { actions: workbenchActions } = useWorkbench();
  const text = state.draft;
  const setText = actions.setDraft;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const threadId = state.activeThread?.id ?? null;
  const running = threadId ? isRunning(threadId) : false;

  useEffect(() => {
    autoGrowTextarea(textareaRef.current);
  }, [text]);

  const failure = state.sendFailure;
  const unassignedNotice = state.unassignedDraft ? (
    <div className="mx-3 mb-3 space-y-2 rounded-container border border-primary bg-secondary px-3 py-2 text-body-sm">
      <div className="text-secondary">Unsent draft from a new conversation</div>
      <div className="max-h-20 overflow-y-auto whitespace-pre-wrap break-words text-primary">{state.unassignedDraft}</div>
      <div className="flex gap-2">
        <Button variant="default" disabled={text.length > 0} onClick={actions.restoreUnassignedDraft}>Restore draft here</Button>
        <Button variant="ghost" onClick={actions.discardUnassignedDraft}>Discard</Button>
      </div>
    </div>
  ) : null;
  const failureNotice = failure ? (
    <div className="mx-3 mb-3 space-y-2 rounded-container border border-primary bg-secondary px-3 py-2 text-body-sm">
      <div role="alert" className="text-error" title={failure.message}>
        {failure.operation === 'send'
          ? 'Couldn’t confirm message delivery. Check the conversation before sending again.'
          : 'Couldn’t create the conversation.'}
        <div className="text-secondary">{failure.message}</div>
      </div>
      <div className="flex gap-2">
        <Button variant="default" disabled={text.length > 0 || state.sending} onClick={() => {
          setText(failure.text);
          actions.dismissSendFailure(failure.id);
        }}>{failure.threadId === null && state.threadId !== null ? 'Restore draft here' : 'Restore draft'}</Button>
        {failure.threadId ? (
          <Button variant="default" disabled={state.sending || state.refreshing} onClick={() => void actions.refreshThread(failure.threadId!)}>
            {state.refreshing ? 'Refreshing…' : 'Refresh conversation'}
          </Button>
        ) : null}
        <Button variant="ghost" onClick={() => actions.dismissSendFailure(failure.id)}>Dismiss</Button>
      </div>
      {state.refreshError ? <div role="alert" className="text-error">Couldn’t refresh the conversation. {state.refreshError}</div> : null}
    </div>
  ) : null;

  if (state.configError) {
    return <>{unassignedNotice}{failureNotice}<div className="mx-3 mb-3 flex items-center justify-between gap-2 rounded-container border border-primary bg-secondary px-3 py-2 text-body-sm">
      <span role="alert" title={state.configError} className="text-error">Couldn’t load assistant settings.</span>
      <Button variant="default" onClick={actions.reloadConfig}>Retry</Button>
    </div></>;
  }
  if (state.configLoading) {
    return <>{unassignedNotice}{failureNotice}<div role="status" className="mx-3 mb-3 text-body-sm text-tertiary">Loading assistant settings…</div></>;
  }
  const effectiveConfig = state.config ? { ...state.config, provider: state.activeThread?.provider ?? state.config.provider, model: state.activeThread?.model ?? state.config.model } : null;
  if (!isConfigured(effectiveConfig, state.credentialStatuses)) {
    return (
      <>{unassignedNotice}{failureNotice}
      <div className="mx-3 mb-3 flex shrink-0 items-center justify-between gap-2 rounded-container border border-primary bg-secondary px-3 py-2 text-body-sm text-secondary">
        <span>Assistant isn&rsquo;t configured.</span>
        <Button
          variant="default"
          onClick={() => {
            actions.close();
            workbenchActions.setSettingsTab('assistant');
            workbenchActions.setWorkbenchMode('settings');
          }}
        >
          Open settings
        </Button>
      </div>
      </>
    );
  }

  function commitSend() {
    if (state.sending || state.refreshing || running) return;
    const trimmed = text.trim();
    if (trimmed.length === 0) return;
    setText('');
    void actions.send(trimmed);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    // Enter while an IME composition is open confirms the candidate, not the message.
    if (event.key === 'Enter' && isPlainAgentKey(event.nativeEvent)) {
      event.preventDefault();
      if (!event.repeat) commitSend();
      return;
    }
    if (event.key === 'Escape' && isPlainAgentKey(event.nativeEvent) && running) {
      // Stop generation without also letting the same keypress close the
      // popup (Root's Escape handler is a separate `window` listener).
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) void actions.stop();
    }
  }

  function handleSendOrStop() {
    if (running) {
      void actions.stop();
      return;
    }
    commitSend();
  }

  return (
    <>{unassignedNotice}{failureNotice}<div className="mx-3 mb-3 shrink-0 rounded-container border border-primary bg-secondary transition-colors focus-within:border-brand">
      <textarea
        ref={textareaRef}
        value={text}
        disabled={state.sending}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="Message the assistant"
        aria-label="Message the assistant"
        rows={1}
        className="w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-body-sm text-primary placeholder:text-tertiary outline-none"
      />
      <div className="flex items-center justify-between gap-2 px-2 pb-2">
        <ModelPicker />
        <Button.Icon
          label={running ? 'Stop' : 'Send'}
          variant={running ? 'default' : 'primary'}
          size="lg"
          onClick={handleSendOrStop}
          disabled={!running && (state.sending || state.refreshing || text.trim().length === 0)}
          className={running ? 'shrink-0' : 'shrink-0 data-disabled:opacity-40'}
        >
          {running ? <Square className="size-icon-sm fill-current" /> : <ArrowUp className="size-icon-md" />}
        </Button.Icon>
      </div>
    </div>
    </>
  );
}
