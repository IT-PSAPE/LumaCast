import { Sparkle } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef } from 'react';
import type { AgentMessage, AgentMessagePart } from '@lumacast/protocol';
import { EmptyState, cn } from '@lumacast/ui';
import { ActivityGroup } from './agent-chat-activity';
import { useAgentChat } from './agent-chat-context';
import { Markdown } from './agent-chat-markdown';
import { isToolCallSettled, type ToolCallPart } from './tool-call-summary';

// ─── Transcript ─────────────────────────────────────────────

export function Transcript() {
  const { state, isRunning } = useAgentChat();
  const containerRef = useRef<HTMLDivElement>(null);
  const userScrolledRef = useRef(false);
  const activeThreadMessages = state.activeThread?.messages;
  const messages = useMemo(() => activeThreadMessages ?? [], [activeThreadMessages]);
  const activeThreadId = state.activeThread?.id ?? null;
  const isActiveRun = activeThreadId != null && isRunning(activeThreadId);

  // Auto-scroll to bottom on new content unless the user scrolled away —
  // same convention as log-viewer-section.tsx.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    if (userScrolledRef.current) return;
    container.scrollTop = container.scrollHeight;
  }, [messages]);

  function handleScroll() {
    const container = containerRef.current;
    if (!container) return;
    const atBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 24;
    userScrolledRef.current = !atBottom;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {state.modelValidation === 'not-found' ? (
        <div className="mx-3 mt-3 shrink-0 rounded-control bg-tertiary px-3 py-2 text-body-sm text-secondary">
          Model {state.activeThread?.model ?? state.config?.model} is no longer available.
        </div>
      ) : null}
      <div
        ref={containerRef}
        role="log"
        aria-live="polite"
        aria-label="Conversation"
        aria-busy={isActiveRun}
        onScroll={handleScroll}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3"
      >
        {messages.length === 0 ? (
          <EmptyState.Root className="flex-1">
            <EmptyState.Icon><Sparkle className="size-icon-lg" /></EmptyState.Icon>
            <EmptyState.Title>Ask the assistant anything</EmptyState.Title>
          </EmptyState.Root>
        ) : (
          messages.map((message) => (
            <MessageRow
              key={message.id}
              message={message}
              isActiveRun={isActiveRun && message.id === state.activeRunMessageId}
            />
          ))
        )}
      </div>
    </div>
  );
}

// A message's parts render as segments, not one row per part: a run of
// consecutive `tool_call` parts becomes a single collapsible ActivityGroup
// (Linear-style step narration) instead of one card per call.
type MessageSegment =
  | { kind: 'text'; part: Extract<AgentMessagePart, { type: 'text' }> }
  | { kind: 'error'; part: Extract<AgentMessagePart, { type: 'error' }> }
  | { kind: 'tool_calls'; parts: ToolCallPart[] };

function groupMessageParts(parts: AgentMessagePart[]): MessageSegment[] {
  const segments: MessageSegment[] = [];
  for (const part of parts) {
    if (part.type === 'tool_call') {
      const last = segments[segments.length - 1];
      if (last && last.kind === 'tool_calls') {
        last.parts.push(part);
      } else {
        segments.push({ kind: 'tool_calls', parts: [part] });
      }
    } else if (part.type === 'text') {
      segments.push({ kind: 'text', part });
    } else {
      segments.push({ kind: 'error', part });
    }
  }
  return segments;
}

function MessageRow({ message, isActiveRun }: { message: AgentMessage; isActiveRun: boolean }) {
  const isUser = message.role === 'user';
  const segments = groupMessageParts(message.parts);
  const lastPart = message.parts[message.parts.length - 1] as AgentMessagePart | undefined;
  const lastSegment = segments[segments.length - 1];
  const lastToolGroupSettled = lastSegment?.kind === 'tool_calls' && lastSegment.parts.every((part) => isToolCallSettled(part.status));
  // The ticker narrates only what the transcript can't already say for
  // itself: an in-progress ActivityGroup already shows "Listing…" in its own
  // header, and a non-empty text part gets its own caret instead (below).
  const showCaret = isActiveRun && !isUser && lastPart?.type === 'text' && lastPart.text.length > 0;
  const showTicker =
    isActiveRun &&
    !isUser &&
    (lastPart === undefined ||
      lastToolGroupSettled ||
      (lastPart.type === 'text' && lastPart.text.length === 0));

  return (
    <div className={cn('flex flex-col gap-1.5 animate-chat-enter motion-reduce:animate-none', isUser ? 'items-end' : 'items-start')}>
      {segments.map((segment, index) => {
        const isLastSegment = index === segments.length - 1;
        if (segment.kind === 'text') {
          if (segment.part.text.length === 0) return null;
          if (isUser) {
            return (
              <div key={index} className="max-w-[85%] whitespace-pre-wrap wrap-break-word rounded-surface rounded-br-hairline bg-secondary px-3 py-2 text-body-sm">
                {segment.part.text}
              </div>
            );
          }
          // The caret is an `::after` on the last rendered block rather than a
          // sibling element, so it sits at the end of the streaming line instead
          // of dropping below the paragraph react-markdown emits.
          return (
            <div
              key={index}
              className={cn(
                'w-full text-body-sm text-primary',
                isLastSegment && showCaret &&
                  "[&>*:last-child]:after:ml-0.5 [&>*:last-child]:after:text-brand [&>*:last-child]:after:content-['▍'] [&>*:last-child]:after:animate-chat-caret motion-reduce:[&>*:last-child]:after:animate-none",
              )}
            >
              <Markdown text={segment.part.text} />
            </div>
          );
        }
        if (segment.kind === 'error') {
          return (
            <div key={index} className="max-w-[85%] rounded-container bg-error-soft px-3 py-2 text-body-sm text-error">
              {segment.part.message}
            </div>
          );
        }
        return <ActivityGroup key={index} parts={segment.parts} />;
      })}
      {showTicker ? <ThinkingTicker /> : null}
    </div>
  );
}

// The live status ticker: while the active run's message has nothing new to
// narrate yet (no parts, or its last tool call already settled, or a text
// part is still empty), this is the only sign the model is working.
function ThinkingTicker() {
  return (
    <div className="animate-chat-enter motion-reduce:animate-none text-body-sm">
      <span className="animate-chat-shimmer bg-size-[200%_100%] bg-clip-text text-transparent bg-[linear-gradient(90deg,var(--text-color-tertiary),var(--text-color-primary),var(--text-color-tertiary))]">
        Thinking…
      </span>
    </div>
  );
}
