import { Paperclip, Square } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import type { AgentAttachFilesInput, AgentAttachFilesResult } from '@lumacast/agent-model';
import { Button, ArrowUp, DropdownMenu, Spinner } from '@lumacast/ui';
import { isPlainAgentKey } from '../agent-keyboard';
import { useAgentApp } from '../app';
import { AttachmentChip } from './agent-chat-attachments';
import { useAgentChat, useOpenAssistantSettings } from './agent-chat-context';
import { isConfigured } from './agent-chat-format';
import { ModelPicker } from './agent-chat-model-picker';
import { Notice, SendFailureNotice } from './agent-chat-notices';
import { PictureTile } from './agent-chat-picture';
import { isEmptyMessage } from './agent-chat-state';

type AttachFailures = AgentAttachFilesResult['failed'];

const FAILURES_SHOWN_MS = 8_000;

/** Attaches files, and keeps the ones that couldn't be read on screen for a moment. */
export function useAttachFiles(): { attach: (what?: AgentAttachFilesInput) => Promise<void>; failures: AttachFailures } {
  const { actions } = useAgentChat();
  const [failures, setFailures] = useState<AttachFailures>([]);

  useEffect(() => {
    if (failures.length === 0) return undefined;
    const timer = setTimeout(() => setFailures([]), FAILURES_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [failures]);

  return { failures, attach: async (what) => { setFailures(await actions.attachFiles(what)); } };
}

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

/** Whether no provider is connected, so there is nothing to chat with yet. */
export function useNotSetUp(): boolean {
  const { state } = useAgentChat();
  return state.config !== null && !state.credentialStatuses.some((status) => status.connection !== null);
}

interface ComposerProps {
  attachFailures: AttachFailures;
  onAttach: (what?: AgentAttachFilesInput) => void;
  modelPickerOpen: boolean;
  onModelPickerOpenChange: (open: boolean) => void;
}

export function Composer({ attachFailures, ...props }: ComposerProps) {
  const { state, actions } = useAgentChat();
  const notSetUp = useNotSetUp();
  const openSettings = useOpenAssistantSettings('providers');

  return (
    <div className="flex shrink-0 flex-col gap-2 px-3 pb-3">
      <SendFailureNotice />
      {attachFailures.length > 0 ? (
        <Notice title="Couldn’t attach every file." detail={attachFailures.map(({ name, message }) => <span key={name} className="block">{name}: {message}</span>)} />
      ) : null}
      {state.configError ? (
        <Notice tone="error" title="Couldn’t load assistant settings." detail={state.configError}>
          <Button size="md" onClick={actions.reloadConfig}>Retry</Button>
        </Notice>
      ) : !state.config ? (
        <div role="status" className="text-body-sm text-tertiary">Loading assistant settings…</div>
      ) : notSetUp ? (
        <div className="flex items-center gap-2 rounded-container border border-primary bg-tertiary p-3">
          <span className="min-w-0 flex-1 text-body-md text-secondary">Connect a model to start chatting.</span>
          <Button variant="primary" onClick={openSettings}>Set Up Assistant</Button>
        </div>
      ) : <MessageBox {...props} />}
    </div>
  );
}

function MessageBox({ onAttach, modelPickerOpen, onModelPickerOpenChange }: Omit<ComposerProps, 'attachFailures'>) {
  const { state, actions, isRunning } = useAgentChat();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const { draft } = state;
  const running = state.threadId ? isRunning(state.threadId) : false;
  const empty = isEmptyMessage(draft);
  // Creating a chat takes a moment, and until it exists there is nowhere to keep a second message.
  const canSend = !empty && !state.attaching && !state.refreshing && !(state.sending && state.threadId === null)
    && isConfigured(state.model, state.credentialStatuses);

  useEffect(() => { textareaRef.current?.focus(); }, [state.threadId]);
  useEffect(() => { autoGrowTextarea(textareaRef.current); }, [draft.text]);

  function send() {
    if (canSend) void actions.send();
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    // Enter while an IME composition is open confirms the candidate, not the message.
    if (event.key !== 'Enter' || !isPlainAgentKey(event.nativeEvent)) return;
    event.preventDefault();
    if (!event.repeat) send();
  }

  return (
    <div className="flex flex-col rounded-container border border-primary bg-tertiary transition-colors focus-within:border-focus-ring">
      {draft.attachments.length > 0 || state.attaching ? (
        <div className="flex flex-wrap items-center gap-2 px-2 pt-2">
          {draft.attachments.map(({ id, name, picture }) => picture
            ? <PictureTile key={id} url={picture} name={name} onRemove={() => actions.removeAttachment(id)} />
            : <AttachmentChip key={id} name={name} onRemove={() => actions.removeAttachment(id)} />)}
          {state.attaching ? <Spinner size="sm" label="Attaching" /> : null}
        </div>
      ) : null}
      <textarea
        ref={textareaRef}
        value={draft.text}
        onChange={(event) => actions.setDraft(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={running ? 'Reply while it works, or press Esc to stop' : 'Ask the assistant'}
        aria-label="Message the assistant"
        rows={1}
        className="w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-body-md text-primary outline-none placeholder:text-tertiary"
      />
      <div className="flex items-center gap-1 p-2">
        <AttachButton onAttach={onAttach} />
        <ModelPicker open={modelPickerOpen} onOpenChange={onModelPickerOpenChange} />
        <span className="flex-1" />
        {running ? (
          <Button.Icon label="Stop" size="lg" onClick={() => void actions.stop()}><Square weight="fill" className="size-icon-sm" /></Button.Icon>
        ) : null}
        {!running || !empty ? (
          <Button.Icon label="Send" variant="primary" size="lg" disabled={!canSend} onClick={send} className="data-disabled:opacity-40"><ArrowUp /></Button.Icon>
        ) : null}
      </div>
    </div>
  );
}

const NOTHING_ATTACHABLE = () => [];

/** Asks for files at once, unless something open in the app can be attached too. */
function AttachButton({ onAttach }: Pick<ComposerProps, 'onAttach'>) {
  const { useAttachable = NOTHING_ATTACHABLE } = useAgentApp();
  const attachable = useAttachable();
  if (attachable.length === 0) return <Button.Icon label="Attach files" size="md" onClick={() => onAttach()}><Paperclip /></Button.Icon>;
  return (
    <DropdownMenu trigger={<Button.Icon label="Attach" size="md"><Paperclip /></Button.Icon>}>
      {attachable.map(({ label, items }) => <DropdownMenu.Item key={label} label={label} onSelect={() => onAttach({ items: [...items] })} />)}
      <DropdownMenu.Item label="Files…" onSelect={() => onAttach()} />
    </DropdownMenu>
  );
}
