import { ArrowUp, Square } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@lumacast/ui';
import { useWorkbench } from '@renderer/contexts/workbench-context';
import { useAgentChat } from './agent-chat-context';
import { isConfigured } from './agent-chat-format';
import { ModelPicker } from './agent-chat-model-picker';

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
  const [text, setText] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const threadId = state.activeThread?.id ?? null;
  const running = threadId ? isRunning(threadId) : false;

  useEffect(() => {
    autoGrowTextarea(textareaRef.current);
  }, [text]);

  const effectiveConfig = state.config ? { ...state.config, provider: state.activeThread?.provider ?? state.config.provider, model: state.activeThread?.model ?? state.config.model } : null;
  if (!isConfigured(effectiveConfig, state.credentialStatuses)) {
    return (
      <div className="mx-3 mb-3 flex shrink-0 items-center justify-between gap-2 rounded-container border border-primary bg-secondary px-3 py-2 text-sm text-secondary">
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
    );
  }

  function commitSend() {
    const trimmed = text.trim();
    if (trimmed.length === 0) return;
    setText('');
    void actions.send(trimmed);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    // Enter while an IME composition is open confirms the candidate, not the message.
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      commitSend();
      return;
    }
    if (event.key === 'Escape' && running) {
      // Stop generation without also letting the same keypress close the
      // popup (Root's Escape handler is a separate `window` listener).
      event.preventDefault();
      event.stopPropagation();
      void actions.stop();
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
    <div className="mx-3 mb-3 shrink-0 rounded-container border border-primary bg-secondary transition-colors focus-within:border-brand">
      <textarea
        ref={textareaRef}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="Message the assistant"
        aria-label="Message the assistant"
        rows={1}
        className="w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-sm text-primary placeholder:text-tertiary outline-none"
      />
      <div className="flex items-center justify-between gap-2 px-2 pb-2">
        <ModelPicker />
        <Button.Icon
          label={running ? 'Stop' : 'Send'}
          variant={running ? 'outline' : 'primary'}
          size="lg"
          shape="pill"
          onClick={handleSendOrStop}
          disabled={!running && text.trim().length === 0}
          className={running ? 'shrink-0 bg-primary hover:bg-tertiary' : 'shrink-0 data-disabled:opacity-40'}
        >
          {running ? <Square className="size-icon-xs fill-current" /> : <ArrowUp className="size-icon-sm" />}
        </Button.Icon>
      </div>
    </div>
  );
}
