// App mounts one chat pop-up. This module owns its overlay shell, header and
// file drops.
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import { Button, cn, Panel, useOverlayContainer, useOverlayStackEntry, ClockCounterClockwise, Plus, X } from '@lumacast/ui';
import { RenameField, type RenameFieldHandle } from '@renderer/components/form/rename-field';
import { castApi } from '@renderer/runtime/cast-gateway';
import { isPlainAgentKey } from '../agent-keyboard';
import { DropOverlay } from './agent-chat-attachments';
import { Composer, useAttachFiles, useNotSetUp } from './agent-chat-composer';
import { useAgentChat } from './agent-chat-context';
import { ThreadMenu } from './agent-chat-thread-menu';
import { ThreadList } from './agent-chat-thread-list';
import { Transcript } from './agent-chat-transcript';

// ─── Root ─────────────────────────────────────────────────
// A bespoke floating overlay rather than an anchored Popover: it must stay
// open while the user works elsewhere in the app (no outside-press dismiss),
// only Escape, its close button and the status-bar button close it. Still follows the three
// overlay conventions directly: portal into #overlay-root,
// data-popover-content, and workbench overlay-stack registration.

function Root() {
  const { state, actions, isRunning } = useAgentChat();
  const container = useOverlayContainer();
  const { isTopmost, zIndex } = useOverlayStackEntry(true);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [previousFocus] = useState(() => document.activeElement);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const { attach, failures } = useAttachFiles();
  const running = state.threadId !== null && isRunning(state.threadId);
  const loadingThread = state.threadId !== null && state.activeThread === null;
  const inTranscript = state.view === 'transcript' && !loadingThread;
  const notSetUp = useNotSetUp();
  const drop = useFileDrop(inTranscript && state.config !== null && !notSetUp, (paths) => void attach(paths));

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.key !== 'Escape' || !isPlainAgentKey(event) || !isTopmost) return;
      event.preventDefault();
      if (event.repeat) return;
      const focused = document.activeElement;
      // Escape pressed for something else in the window must not end a reply.
      const inChat = !focused || focused === document.body || surfaceRef.current?.contains(focused);
      if (inChat && running && state.view === 'transcript') void actions.stop();
      else actions.close();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isTopmost, actions, running, state.view]);

  // Give focus back to whatever had it; the status-bar button takes it if that is gone.
  useEffect(() => () => {
    if (document.activeElement && document.activeElement !== document.body) return;
    if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
  }, [previousFocus]);

  if (!container) return null;

  return createPortal(
    <div
      ref={surfaceRef}
      role="dialog"
      aria-label="Assistant"
      data-agent-chat=""
      data-popover-content="true"
      data-shortcuts-scope="ignore"
      style={{ zIndex }}
      {...drop.handlers}
      className={cn(
        'pointer-events-auto fixed right-3 bottom-[calc(var(--spacing-chrome-status)+var(--spacing)*2)] flex h-width-xl max-h-[calc(100vh-var(--spacing-chrome-title)-var(--spacing-chrome-status)-var(--spacing)*4)] w-width-lg max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-surface border bg-primary shadow-popover animate-chat-enter motion-reduce:animate-none',
        drop.over ? 'border-brand' : 'border-primary',
      )}
    >
      <Header />
      {state.actionError ? (
        <div role="alert" className="px-3 pt-3 text-body-sm text-error wrap-anywhere">{state.actionError}</div>
      ) : null}
      {state.view === 'threads' ? (
        <ThreadList />
      ) : loadingThread ? (
        <div className="m-3 flex items-center justify-between gap-2 text-body-sm">
          {state.threadLoadError ? <>
            <span role="alert" title={state.threadLoadError.message} className="text-error">Couldn’t load this chat.</span>
            <Button size="md" onClick={() => void actions.selectThread(state.threadId!)}>Retry</Button>
          </> : <span className="text-tertiary">Loading conversation…</span>}
        </div>
      ) : (
        <>
          <Transcript key={state.threadId ?? 'new'} onChooseModel={() => setModelPickerOpen(true)} />
          <Composer
            attachFailures={failures}
            onAttach={() => void attach()}
            modelPickerOpen={modelPickerOpen}
            onModelPickerOpenChange={setModelPickerOpen}
          />
        </>
      )}
      {drop.over ? <DropOverlay /> : null}
    </div>,
    container,
  );
}

const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');

/** Files dropped on the pop-up are for the chat. None of these events may reach the window, which imports what is dropped on it. */
function useFileDrop(enabled: boolean, onDrop: (paths: string[]) => void) {
  const [over, setOver] = useState(false);

  function handleDragOver(event: DragEvent) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = enabled ? 'copy' : 'none';
    if (over !== enabled) setOver(enabled);
  }

  function handleDragLeave(event: DragEvent) {
    // Moving between two things inside the pop-up also "leaves".
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setOver(false);
  }

  function handleDrop(event: DragEvent) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    setOver(false);
    if (!enabled) return;
    const paths = [...event.dataTransfer.files].map((file) => castApi.getPathForFile(file)).filter(Boolean);
    if (paths.length > 0) onDrop(paths);
  }

  return { over, handlers: { onDragEnter: handleDragOver, onDragOver: handleDragOver, onDragLeave: handleDragLeave, onDrop: handleDrop } };
}

// ─── Header ───────────────────────────────────────────────

function Header() {
  const { state, actions } = useAgentChat();
  const renameRef = useRef<RenameFieldHandle>(null);
  const notSetUp = useNotSetUp();
  const inHistory = state.view === 'threads';
  const thread = inHistory ? null : state.activeThread;
  const title = inHistory ? 'Chats' : notSetUp ? 'Assistant' : state.threadId ? '' : 'New chat';

  return (
    <Panel.Header className="gap-1 border-primary">
      {thread ? (
        <RenameField inProject={false}
          ref={renameRef}
          value={thread.title}
          onValueChange={(next) => void actions.renameThread(thread.id, next)}
          className="flex-1 text-label-md text-primary"
        />
      ) : <span className="min-w-0 flex-1 truncate text-label-md text-primary">{title}</span>}
      <Panel.HeaderActions>
        <Button.Icon
          label="History"
          variant="ghost"
          pressed={inHistory}
          className={cn(inHistory && 'bg-brand-soft text-brand hover:bg-brand-soft-hover hover:text-brand')}
          onClick={() => actions.setView(inHistory ? 'transcript' : 'threads')}
        >
          <ClockCounterClockwise />
        </Button.Icon>
        <Button.Icon label="New chat" onClick={actions.newChat}><Plus /></Button.Icon>
        {thread ? <ThreadMenu threadId={thread.id} title={thread.title} onRequestRename={() => renameRef.current?.startEditing()} /> : null}
        <Button.Icon label="Close" variant="ghost" onClick={actions.close}><X /></Button.Icon>
      </Panel.HeaderActions>
    </Panel.Header>
  );
}

// ─── Public export ────────────────────────────────────────

export const AgentChatPopup = { Root };
