// App mounts one chat popup. This module owns its overlay shell and header.
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Button, useOverlayContainer, useOverlayStackEntry, List, Plus, X } from '@lumacast/ui';
import { RenameField, type RenameFieldHandle } from '@renderer/components/form/rename-field';
import { useAgentChat, type AgentChatView } from './agent-chat-context';
import { Composer } from './agent-chat-composer';
import { HeaderMenu } from './agent-chat-thread-menu';
import { ThreadList } from './agent-chat-thread-list';
import { Transcript } from './agent-chat-transcript';
import { isPlainAgentKey } from '../agent-keyboard';

// ─── Root ─────────────────────────────────────────────────
// A bespoke floating overlay rather than an anchored Popover: it must stay
// open while the user works elsewhere in the app (no outside-press dismiss),
// only Escape, its close button and the top-bar trigger close it. Still follows the three
// overlay conventions directly: portal into #overlay-root,
// data-popover-content, and workbench overlay-stack registration.

function Root() {
  const { state, actions } = useAgentChat();
  const container = useOverlayContainer();
  const { isTopmost, zIndex } = useOverlayStackEntry(state.open);

  useEffect(() => {
    if (!state.open) return undefined;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.key !== 'Escape' || !isPlainAgentKey(event) || !isTopmost) return;
      event.preventDefault();
      if (!event.repeat) actions.close();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [state.open, isTopmost, actions]);

  if (!state.open || !container) return null;

  return createPortal(
    <div
      data-popover-content="true"
      data-shortcuts-scope="ignore"
      style={{ zIndex }}
      className="pointer-events-auto fixed right-3 top-chrome-title mt-1.5 flex h-width-xl max-h-[calc(100vh-4.5rem)] w-width-lg min-w-width-md max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-surface border border-primary bg-primary shadow-2xl"
    >
      <Header />
      {state.actionError ? (
        <div role="alert" className="mx-3 mt-3 rounded-control bg-error-soft px-3 py-2 text-body-sm text-error">{state.actionError}</div>
      ) : null}
      {state.view === 'threads' ? (
        <ThreadList />
      ) : state.threadId && !state.activeThread ? (
        <div className="m-3 flex items-center justify-between gap-2 text-body-sm">
          {state.threadLoadError ? <>
            <span role="alert" title={state.threadLoadError.message} className="text-error">Couldn’t load conversation.</span>
            <Button variant="default" onClick={() => void actions.selectThread(state.threadId!)}>Retry</Button>
          </> : <span className="text-tertiary">Loading conversation…</span>}
        </div>
      ) : (
        <>
          <Transcript />
          <Composer />
        </>
      )}
    </div>,
    container,
  );
}

// ─── Header ───────────────────────────────────────────────

function Header() {
  const { state, actions } = useAgentChat();
  const renameRef = useRef<RenameFieldHandle>(null);
  const activeThread = state.activeThread;
  const showThreadChrome = state.view === 'transcript' && activeThread != null;

  return (
    <div className="flex shrink-0 items-center gap-0.5 border-b border-primary px-2 py-2">
      {showThreadChrome ? (
        <RenameField
          ref={renameRef}
          value={activeThread.title}
          onValueChange={(next) => void actions.renameThread(activeThread.id, next)}
          className="min-w-0 flex-1 px-1 text-label-sm text-primary"
        />
      ) : (
        <span className="min-w-0 flex-1 truncate px-1 text-label-sm text-primary">
          {state.view === 'threads' ? 'Threads' : 'Assistant'}
        </span>
      )}
      <Button.Icon
        label={state.view === 'threads' ? 'Back to conversation' : 'Threads'}
        variant="ghost"
        pressed={state.view === 'threads'}
        onClick={() => actions.setView(state.view === 'threads' ? ('transcript' satisfies AgentChatView) : ('threads' satisfies AgentChatView))}
      >
        <List />
      </Button.Icon>
      <Button.Icon label="New thread" variant="ghost" onClick={() => void actions.createThread()}>
        <Plus />
      </Button.Icon>
      {showThreadChrome ? (
        <HeaderMenu threadId={activeThread.id} title={activeThread.title} onRequestRename={() => renameRef.current?.startEditing()} />
      ) : null}
      <Button.Icon label="Close" variant="ghost" onClick={actions.close}>
        <X />
      </Button.Icon>
    </div>
  );
}

// ─── Public export ────────────────────────────────────────

export const AgentChatPopup = { Root, Header, Transcript, Composer, ThreadList };
