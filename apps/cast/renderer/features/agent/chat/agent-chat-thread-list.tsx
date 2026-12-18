import { ChatText, Trash } from '@phosphor-icons/react';
import type { AgentThreadSummary } from '@lumacast/protocol';
import { Button, EmptyState, useConfirm } from '@lumacast/ui';
import { useAgentChat } from './agent-chat-context';
import { formatRelativeTime } from './agent-chat-format';

export function ThreadList() {
  const { state, actions } = useAgentChat();
  const confirm = useConfirm();

  async function handleDelete(thread: AgentThreadSummary, event: React.MouseEvent) {
    event.stopPropagation();
    const confirmed = await confirm({ title: `Delete "${thread.title}"?`, confirmLabel: 'Delete', tone: 'danger' });
    if (!confirmed) return;
    await actions.deleteThread(thread.id);
  }

  const errorNotice = state.threadsError ? (
      <div className="m-3 flex items-center justify-between gap-2 text-body-sm">
        <span role="alert" title={state.threadsError} className="text-error">Couldn’t load conversations.</span>
        <Button variant="default" onClick={() => void actions.reloadThreads()}>Retry</Button>
      </div>
  ) : null;
  if (state.threadsError && state.threads.length === 0) return errorNotice;
  if (state.threadsLoading && state.threads.length === 0) {
    return <div className="m-3 text-body-sm text-tertiary">Loading conversations…</div>;
  }

  if (state.threads.length === 0) {
    return (
      <EmptyState.Root className="flex-1">
        <EmptyState.Icon><ChatText className="size-icon-lg" /></EmptyState.Icon>
        <EmptyState.Title>No conversations yet</EmptyState.Title>
      </EmptyState.Root>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {errorNotice}
      {state.threads.map((thread) => (
        // A `<div role="button">`, not a `<button>`: it hosts the per-row
        // delete button as a real child control, and a button cannot nest
        // another interactive control.
        <div
          key={thread.id}
          role="button"
          tabIndex={0}
          onClick={() => void actions.selectThread(thread.id)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            void actions.selectThread(thread.id);
          }}
          className="flex w-full items-center gap-2 border-b border-secondary px-3 py-2 text-left text-body-sm last:border-b-0 hover:bg-surface-hover cursor-pointer"
        >
          <div className="min-w-0 flex-1">
            <div className="truncate text-primary">{thread.title}</div>
            <div className="text-body-sm text-tertiary">{formatRelativeTime(thread.updatedAt)} · {thread.messageCount} messages</div>
          </div>
          <Button.Icon label="Delete thread" variant="ghost" onClick={(event) => void handleDelete(thread, event)}>
            <Trash className="size-icon-md" />
          </Button.Icon>
        </div>
      ))}
    </div>
  );
}
