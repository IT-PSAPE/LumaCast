import { ChatCircleDots, MagnifyingGlass } from '@phosphor-icons/react';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { AgentThreadSummary } from '@lumacast/protocol';
import { Button, EmptyState, ListRow, TextField } from '@lumacast/ui';
import { RenameField, type RenameFieldHandle } from '@renderer/components/form/rename-field';
import { useAgentChat } from './agent-chat-context';
import { formatCount, formatThreadTime, groupThreadsByDay } from './agent-chat-format';
import { Notice } from './agent-chat-notices';
import { ThreadMenu } from './agent-chat-thread-menu';

export function ThreadList() {
  const { state, actions } = useAgentChat();
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const matches = state.threads.filter((thread) => thread.title.toLowerCase().includes(needle));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {state.threads.length > 0 ? (
        <div className="px-3 pt-3 pb-2">
          <TextField type="search" aria-label="Search chats" placeholder="Search chats" value={query} onValueChange={setQuery}>
            <span className="order-first flex shrink-0 items-center text-tertiary"><MagnifyingGlass className="size-icon-md" /></span>
          </TextField>
        </div>
      ) : null}
      {state.threadsError ? (
        <div className="p-3">
          <Notice tone="error" title="Couldn’t load your chats." detail={state.threadsError}>
            <Button size="md" onClick={() => void actions.reloadThreads()}>Retry</Button>
          </Notice>
        </div>
      ) : null}
      {state.threads.length > 0 ? (
        <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3">
          {needle ? (
            <>
              <div role="status" className="px-3 pt-1 pb-1 text-body-sm text-tertiary">
                {matches.length === 0 ? 'No chats match' : matches.length === 1 ? '1 chat matches' : `${matches.length} chats match`} “{query.trim()}”.
              </div>
              {matches.map((thread) => <ThreadRow key={thread.id} thread={thread} withDay />)}
            </>
          ) : groupThreadsByDay(matches).map(({ day, threads }) => (
            <div key={day} role="group" aria-label={day} className="flex flex-col gap-0.5">
              <div className="px-3 pt-3 pb-1 text-caption text-tertiary">{day}</div>
              {threads.map((thread) => <ThreadRow key={thread.id} thread={thread} />)}
            </div>
          ))}
        </div>
      ) : state.threadsLoading ? (
        <div className="flex-1 p-3 text-body-sm text-tertiary">Loading chats…</div>
      ) : state.threadsError ? <div className="flex-1" /> : (
        <EmptyState.Root>
          <EmptyState.Icon><ChatCircleDots className="size-icon-lg" /></EmptyState.Icon>
          <EmptyState.Title>No chats yet</EmptyState.Title>
        </EmptyState.Root>
      )}
      {state.deleted ? (
        <div role="status" className="mx-3 mb-3 flex items-center gap-2 rounded-container border border-primary bg-primary px-3 py-2">
          <span className="min-w-0 flex-1 truncate text-body-md text-primary">Deleted “{state.deleted.title}”.</span>
          <Button size="md" onClick={() => void actions.undoDelete()}>Undo</Button>
        </div>
      ) : null}
    </div>
  );
}

/** Long enough to tell a click on a name from the first half of a double-click. */
const DOUBLE_CLICK_MS = 250;

function ThreadRow({ thread, withDay = false }: { thread: AgentThreadSummary; withDay?: boolean }) {
  const { state, actions } = useAgentChat();
  const renameRef = useRef<RenameFieldHandle>(null);
  const opening = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(opening.current), []);

  function handleClick(event: MouseEvent<HTMLElement>) {
    clearTimeout(opening.current);
    // The second click of a pair renames.
    if (event.detail > 1) return;
    const open = () => void actions.selectThread(thread.id);
    const onName = event.detail === 1 && event.target instanceof Element && event.target.closest('[data-rename-field]') !== null;
    if (onName) opening.current = setTimeout(open, DOUBLE_CLICK_MS);
    else open();
  }

  return (
    <ListRow selected={state.threadId === thread.id} onClick={handleClick} surfaceProps={{ className: 'py-2 pl-3' }}>
      <ListRow.Content>
        <RenameField inProject={false}
          ref={renameRef}
          value={thread.title}
          onValueChange={(title) => void actions.renameThread(thread.id, title)}
          className="text-label-md text-primary"
        />
        <span className="truncate text-body-sm text-tertiary">{formatThreadTime(thread.updatedAt, { withDay })} · {formatCount(thread.messageCount, 'message')}</span>
      </ListRow.Content>
      <ListRow.Actions className="has-data-popup-open:opacity-100">
        <ThreadMenu threadId={thread.id} title={thread.title} size="md" onRequestRename={() => renameRef.current?.startEditing()} />
      </ListRow.Actions>
    </ListRow>
  );
}
