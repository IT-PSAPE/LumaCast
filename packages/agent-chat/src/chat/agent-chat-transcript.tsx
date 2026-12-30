import { ChatCircleDots } from '@phosphor-icons/react';
import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { AgentMessage, AgentMessagePart } from '@lumacast/agent-model';
import { Button, cn } from '@lumacast/ui';
import { useAgentApp, useThisComputer } from '../app';
import { getQueue, subscribe, type AgentPermissionPrompt } from '../permission-queue';
import { LiveActivity, SettledActivity } from './agent-chat-activity';
import { AttachmentChip } from './agent-chat-attachments';
import { useNotSetUp } from './agent-chat-composer';
import { useAgentChat } from './agent-chat-context';
import { Markdown } from './agent-chat-markdown';
import { ModelBlindNotice, ModelGoneNotice, RunErrorNotice } from './agent-chat-notices';
import { ChatPicture } from './agent-chat-picture';
import { focusComposer } from './chat-focus';
import type { ToolCallPart } from './sentence';

export function Transcript({ onChooseModel }: { onChooseModel: () => void }) {
  const { state } = useAgentChat();
  const containerRef = useRef<HTMLDivElement>(null);
  const userScrolledRef = useRef(false);
  const lastTopRef = useRef(0);
  const activeThreadMessages = state.activeThread?.messages;
  const messages = useMemo(() => activeThreadMessages ?? [], [activeThreadMessages]);
  const queue = useSyncExternalStore(subscribe, getQueue);
  const prompt = queue.find((entry) => entry.prompt.principal.kind === 'in-app' && entry.prompt.principal.threadId === state.threadId)?.prompt ?? null;
  const last = messages.at(-1);
  const saysModelIsGone = last?.parts.some((part) => part.type === 'error' && part.code === 'invalid-model') ?? false;
  const modelGone = state.modelValidation === 'not-found' && !saysModelIsGone && state.activeRunMessageId === null;

  const saysNoPictures = last?.parts.some((part) => part.type === 'error' && part.code === 'no-pictures') ?? false;
  const modelBlind = state.modelValidation === 'no-pictures' && !saysNoPictures && state.activeRunMessageId === null;

  // What the person just asked or is being asked is never left out of sight.
  // Before paint, so it cannot undo a scroll the person makes right after.
  const asked = messages.map((message) => message.role).lastIndexOf('user');
  useLayoutEffect(() => { userScrolledRef.current = false; }, [asked, state.queued, prompt?.requestId]);

  // Follow new content unless the user scrolled away — same convention as
  // log-viewer-section.tsx.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || userScrolledRef.current) return;
    container.scrollTop = container.scrollHeight;
    // The question stands above what the reply has said so far.
    if (prompt) container.querySelector('[data-agent-approval]')?.scrollIntoView?.({ block: 'nearest' });
    lastTopRef.current = container.scrollTop;
  }, [messages, prompt, state.queued, state.activeRunMessageId, modelGone, modelBlind]);

  function handleScroll() {
    const container = containerRef.current;
    if (!container) return;
    const atBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 24;
    // Only moving up is leaving the end. The chat's own scroll is reported a
    // frame later, when the reply may have grown past it already.
    if (atBottom) userScrolledRef.current = false;
    else if (container.scrollTop < lastTopRef.current) userScrolledRef.current = true;
    lastTopRef.current = container.scrollTop;
  }

  return (
    <div
      ref={containerRef}
      role="log"
      aria-live="polite"
      aria-label="Conversation"
      aria-busy={state.activeRunMessageId !== null}
      onScroll={handleScroll}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto p-3"
    >
      {messages.length === 0 && !state.queued ? <Welcome /> : null}
      <div className="mt-auto flex flex-col gap-4">
        {messages.map((message) => message.role === 'user' ? (
          <YouMessage
            key={message.id}
            text={message.parts.map((part) => (part.type === 'text' ? part.text : '')).filter(Boolean).join('\n\n')}
            files={message.parts.flatMap((part) => (part.type === 'attachment' ? [part.name] : []))}
            pictures={message.parts.flatMap((part) => (part.type === 'picture' ? [<ChatPicture key={part.picture.id} picture={part.picture} name={part.name} size="size-14" className="size-14 object-cover" />] : []))}
          />
        ) : (
          <Reply
            key={message.id}
            message={message}
            running={message.id === state.activeRunMessageId}
            stopped={state.stoppedMessageIds.includes(message.id)}
            prompt={message.id === state.activeRunMessageId ? prompt : null}
            isLast={message === last}
            onChooseModel={onChooseModel}
          />
        ))}
        {state.queued ? <YouMessage waiting text={state.queued.text} files={state.queued.attachments.flatMap((file) => (file.picture ? [] : [file.name]))}
          pictures={state.queued.attachments.flatMap(({ id, name, picture }) => (picture ? [<img key={id} src={picture} alt={name} className="size-14 rounded-control border border-secondary object-cover" />] : []))} /> : null}
        {modelGone ? <ModelGoneNotice model={state.model.model} onChooseModel={onChooseModel} /> : null}
        {modelBlind ? <ModelBlindNotice model={state.model.model} onChooseModel={onChooseModel} /> : null}
      </div>
    </div>
  );
}

function YouMessage({ text, files, pictures, waiting = false }: { text: string; files: string[]; pictures: ReactNode[]; waiting?: boolean }) {
  return (
    <div
      title={waiting ? 'Sends when this reply finishes' : undefined}
      className={cn('flex flex-col items-end gap-1.5 animate-chat-enter motion-reduce:animate-none', waiting && '[&>*]:opacity-60')}
    >
      {pictures.length > 0 ? <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">{pictures}</div> : null}
      {files.map((name, index) => <AttachmentChip key={index} name={name} />)}
      {text ? (
        <div className="max-w-[85%] select-text whitespace-pre-wrap wrap-anywhere rounded-surface rounded-br-hairline bg-tertiary px-3 py-2 text-body-md text-primary">{text}</div>
      ) : null}
      {waiting ? <span className="sr-only">Sends when this reply finishes</span> : null}
    </div>
  );
}

// A reply reads top to bottom as what was done, then what was said: its steps
// are gathered into one activity, however often it spoke between them.
function Reply({ message, running, stopped, prompt, isLast, onChooseModel }: {
  message: AgentMessage; running: boolean; stopped: boolean; prompt: AgentPermissionPrompt | null; isLast: boolean; onChooseModel: () => void;
}) {
  const steps = message.parts.filter((part): part is ToolCallPart => part.type === 'tool_call');
  const texts = message.parts.filter((part): part is Extract<AgentMessagePart, { type: 'text' }> => part.type === 'text' && part.text.length > 0);
  const errors = message.parts.filter((part): part is Extract<AgentMessagePart, { type: 'error' }> => part.type === 'error');
  const lastPart = message.parts.at(-1);
  const writing = running && lastPart?.type === 'text' && lastPart.text.length > 0;
  const wasStopped = stopped || steps.some((step) => step.status === 'cancelled');
  const { riskOf } = useAgentApp();
  const changedSomething = steps.some((step) => step.status === 'succeeded' && riskOf(step.actionId) !== 'read');

  return (
    <div className="flex flex-col gap-2 animate-chat-enter motion-reduce:animate-none">
      {running ? <LiveActivity steps={steps} prompt={prompt} writing={writing} />
        : steps.length > 0 || wasStopped ? <SettledActivity steps={steps} stopped={wasStopped} />
        : null}
      {texts.map((part, index) => (
        // The caret is an `::after` on the last rendered block rather than a
        // sibling element, so it sits at the end of the streaming line instead
        // of dropping below the paragraph react-markdown emits.
        <div
          key={index}
          className={cn(
            'w-full select-text text-body-md text-primary wrap-anywhere',
            writing && index === texts.length - 1 &&
              "[&>*:last-child]:after:ml-0.5 [&>*:last-child]:after:text-brand [&>*:last-child]:after:content-['▍'] [&>*:last-child]:after:animate-chat-caret motion-reduce:[&>*:last-child]:after:animate-none",
          )}
        >
          <Markdown text={part.text} />
        </div>
      ))}
      {errors.map((error, index) => (
        <RunErrorNotice key={index} error={error} changedSomething={changedSomething} isLast={isLast && !running} onChooseModel={onChooseModel} />
      ))}
    </div>
  );
}

function Welcome() {
  const { copy, useSuggestions } = useAgentApp();
  const thisComputer = useThisComputer();
  const suggestions = useSuggestions();
  const { state, actions } = useAgentChat();
  const notSetUp = useNotSetUp();

  function suggest(event: React.MouseEvent<HTMLButtonElement>, text: string) {
    actions.setDraft(text);
    focusComposer(event.currentTarget);
  }

  return (
    <div className="m-auto flex max-w-full flex-col items-center gap-2 p-4 text-center">
      <ChatCircleDots aria-hidden="true" className="size-icon-lg text-tertiary" />
      <span className="text-body-lg font-medium text-primary">{copy.welcomeTitle}</span>
      <p className="max-w-empty-state-copy text-body-md text-secondary">
        {notSetUp
          ? `Use Claude, ChatGPT, Gemini or another model, from an app on ${thisComputer} or with your own key.`
          : copy.welcome}
      </p>
      {copy.pictures ? <p className="max-w-empty-state-copy text-body-sm text-tertiary">{copy.pictures}</p> : null}
      {state.config && !notSetUp ? (
        <div className="mt-2 flex max-w-full flex-col items-center gap-2">
          {suggestions.map((text) => (
            <Button key={text} size="md" className="max-w-full" onClick={(event) => suggest(event, text)}><span className="truncate">{text}</span></Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
