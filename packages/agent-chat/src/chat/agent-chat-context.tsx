// The in-app agent chat: every call to main the pop-up (`agent-chat-popup.tsx`)
// and its button (`agent-chat-trigger.tsx`) need, and the streamed run feed.
// What is remembered between calls, and how events change it, is in
// `agent-chat-state.ts`.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Id } from '@lumacast/kernel';
import { createId, nowIso } from '@lumacast/kernel';
import { agentProviderBaseUrl } from '@lumacast/agent-model';
import type {
  AgentAttachFilesInput,
  AgentAttachFilesResult,
  AgentAttachment,
  AgentConfig,
  AgentCredentialStatus,
  AgentMessage,
  AgentModelValidation,
  AgentThread,
  AgentThreadSummary,
} from '@lumacast/agent-model';
import { useAgentApp } from '../app';
import { waitingThreadId } from '../permission-queue';
import { askForPart, type SettingsPart } from '../settings/settings-part';
import { keepPicture } from './agent-chat-picture';
import {
  agentChatReducer, EMPTY_DRAFT, initialState, isEmptyMessage, joinMessages, writeStoredThreadId,
  type AgentChatAction, type AgentChatView, type ModelChoice, type OutgoingMessage, type SendFailure,
} from './agent-chat-state';
import { useModelValidation } from './use-model-validation';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ─── Context ─────────────────────────────────────────────────────

export interface AgentChatContextValue {
  state: {
    open: boolean;
    view: AgentChatView;
    threadId: Id | null;
    threads: AgentThreadSummary[];
    activeThread: AgentThread | null;
    threadsLoading: boolean;
    threadsError: string | null;
    configLoading: boolean;
    configError: string | null;
    threadLoadError: { id: Id; message: string } | null;
    actionError: string | null;
    sendFailure: SendFailure | null;
    sending: boolean;
    refreshing: boolean;
    refreshError: string | null;
    draft: OutgoingMessage;
    /** Files for the draft are still being read. */
    attaching: boolean;
    /** Typed while a reply runs; goes out when it finishes. */
    queued: OutgoingMessage | null;
    deleted: { id: Id; title: string } | null;
    /** The chat whose reply finished while the pop-up was closed. */
    doneThreadId: Id | null;
    stoppedMessageIds: readonly Id[];
    config: AgentConfig | null;
    credentialStatuses: AgentCredentialStatus[];
    /** The model this chat runs on: its own choice, or the default. */
    model: ModelChoice & { isDefault: boolean };
    modelValidation: AgentModelValidation | null;
    hasActiveRun: boolean;
    /** The assistant message the active run is streaming into, for the transcript's live ticker; null when the active thread has no run. */
    activeRunMessageId: Id | null;
  };
  actions: {
    open: () => void;
    close: () => void;
    /** Opens or closes the pop-up, going to the chat that needs an answer or has just finished. */
    toggle: () => void;
    setView: (view: AgentChatView) => void;
    newChat: () => void;
    selectThread: (id: Id) => Promise<void>;
    renameThread: (id: Id, title: string) => Promise<void>;
    deleteThread: (id: Id) => Promise<void>;
    undoDelete: () => Promise<void>;
    setModel: (choice: ModelChoice) => Promise<void>;
    /** Sends what is in the text field, or keeps it until the running reply finishes. */
    send: () => Promise<void>;
    retry: () => Promise<void>;
    stop: () => Promise<void>;
    reloadThreads: () => Promise<void>;
    refreshThread: (id: Id) => Promise<void>;
    reloadConfig: () => void;
    dismissSendFailure: (id: Id) => void;
    restoreSendFailure: (failure: SendFailure) => void;
    setDraft: (text: string) => void;
    /** Reads files, or things open in the app, into the message being written; given neither, asks for files. Returns the ones that couldn't be read. */
    attachFiles: (what?: AgentAttachFilesInput) => Promise<AgentAttachFilesResult['failed']>;
    removeAttachment: (id: AgentAttachment['id']) => void;
  };
  isRunning: (threadId: Id) => boolean;
}

type AgentChatActions = AgentChatContextValue['actions'];

/** The chat's whole state, kept outside React's contexts. */
interface AgentChatStore {
  current: AgentChatContextValue;
  listeners: Set<() => void>;
  subscribe: (listener: () => void) => () => void;
}

// The context holds the store, which never changes, and not the state, which
// does with every streamed word and every key pressed. A Konva stage reads
// every context around it, so a changing one would render each slide in the
// app again while the assistant works, and take frames from what is on air.
const AgentChatContext = createContext<AgentChatStore | null>(null);
// What the app around the chat needs has contexts of its own.
const AgentChatActionsContext = createContext<AgentChatActions | null>(null);
const AgentChatOpenContext = createContext(false);

export function useAgentChat(): AgentChatContextValue {
  const store = useContext(AgentChatContext);
  if (!store) throw new Error('useAgentChat must be used within AgentChatProvider');
  return useSyncExternalStore(store.subscribe, () => store.current);
}

/** Hands the latest state to everything that reads it, before the screen is painted. */
function useStore(value: AgentChatContextValue): AgentChatStore {
  const [store] = useState((): AgentChatStore => {
    const listeners = new Set<() => void>();
    return { current: value, listeners, subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } };
  });
  useLayoutEffect(() => {
    store.current = value;
    for (const listener of store.listeners) listener();
  });
  return store;
}

/** The actions alone. They keep their identity, so using them never renders anything again. */
export function useAgentChatActions(): AgentChatActions {
  const actions = useContext(AgentChatActionsContext);
  if (!actions) throw new Error('useAgentChatActions must be used within AgentChatProvider');
  return actions;
}

/** Whether the chat is open, without the rest of its state. */
export function useAgentChatOpen(): boolean {
  return useContext(AgentChatOpenContext);
}

/** The same functions for as long as the component lives, each doing what the latest render's would. */
function useStable(actions: AgentChatActions): AgentChatActions {
  const latest = useRef(actions);
  latest.current = actions;
  const [stable] = useState(() => Object.fromEntries(Object.keys(actions).map((name) => [
    name, (...args: unknown[]) => (latest.current[name as keyof AgentChatActions] as (...given: unknown[]) => unknown)(...args),
  ])) as unknown as AgentChatActions);
  return stable;
}

/** Leaves the chat for the assistant's settings, at one of its parts if that is given. */
export function useOpenAssistantSettings(part?: SettingsPart): () => void {
  const actions = useAgentChatActions();
  const openSettings = useAgentApp().useOpenSettings();
  return () => {
    actions.close();
    askForPart(part ?? null);
    openSettings(part);
  };
}

/** How long streamed text is collected before it is shown. Each time, the whole reply is parsed again. */
const TEXT_EVERY_MS = 100;

/**
 * The chat's state. A reply's first words show at once and the rest about ten
 * times a second. Anything else that happens shows the collected text first,
 * so the order stays and nothing is missing once a reply ends.
 */
function useChatState(storageKey: string) {
  const [state, apply] = useReducer(agentChatReducer, storageKey, initialState);
  const held = useRef<Extract<AgentChatAction, { type: 'text-delta' }> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { clearTimeout(timer.current); timer.current = undefined; }, []);

  const dispatch = useCallback((action: AgentChatAction) => {
    const show = () => {
      if (!held.current) return false;
      apply(held.current);
      held.current = null;
      return true;
    };
    const wait = () => {
      timer.current = setTimeout(() => {
        timer.current = undefined;
        if (show()) wait();
      }, TEXT_EVERY_MS);
    };
    if (action.type !== 'text-delta') {
      show();
      apply(action);
      return;
    }
    if (held.current?.messageId === action.messageId) {
      held.current = { ...held.current, text: held.current.text + action.text };
      return;
    }
    show();
    held.current = action;
    if (timer.current === undefined) {
      show();
      wait();
    }
  }, []);
  return [state, dispatch] as const;
}

export function AgentChatProvider({ children }: { children: ReactNode }) {
  const { bridge, storageKey } = useAgentApp();
  const [state, dispatch] = useChatState(storageKey);
  const [configAttempt, setConfigAttempt] = useState(0);
  const requests = useRef({ list: 0, listPending: false, thread: 0 });
  const sendingThreads = useRef(new Set<Id | null>());
  const refreshingThreads = useRef(new Set<Id>());

  const reloadThreads = useCallback(async () => {
    const request = ++requests.current.list;
    requests.current.listPending = true;
    dispatch({ type: 'threads-loading' });
    try {
      const threads = await bridge.agentListThreads();
      if (request === requests.current.list) dispatch({ type: 'threads-loaded', threads });
    } catch (error) {
      if (request === requests.current.list) dispatch({ type: 'threads-failed', message: errorMessage(error) });
    } finally {
      if (request === requests.current.list) requests.current.listPending = false;
    }
  }, [bridge, dispatch]);

  const refreshPendingThreads = useCallback(() => {
    // A list started before a successful mutation may contain an older
    // snapshot. Replace that request before it can overwrite the mutation.
    if (requests.current.listPending) void reloadThreads();
  }, [reloadThreads]);

  const loadThread = useCallback(async (id: Id) => {
    const request = ++requests.current.thread;
    try {
      const thread = await bridge.agentGetThread({ id });
      if (request !== requests.current.thread) return;
      if (thread) dispatch({ type: 'thread-loaded', thread });
      else dispatch({ type: 'thread-missing', id });
    } catch (error) {
      if (request === requests.current.thread) dispatch({ type: 'thread-load-failed', id, message: errorMessage(error) });
    }
  }, [bridge, dispatch]);

  useEffect(() => { writeStoredThreadId(storageKey, state.threadId); }, [storageKey, state.threadId]);

  // The thread id restored from storage, captured once so the mount effect
  // below depends on a stable value rather than the live `state.threadId`.
  const [restoredThreadId] = useState(() => state.threadId);

  // Mount-once: the thread list (for the threads view and the trigger's
  // running indicator, which needs no popup open) and the restored thread's
  // messages, if any.
  useEffect(() => {
    const pendingRequests = requests.current;
    void reloadThreads();
    if (restoredThreadId) void loadThread(restoredThreadId);
    return () => {
      ++pendingRequests.list;
      ++pendingRequests.thread;
    };
  }, [restoredThreadId, reloadThreads, loadThread]);

  // Subscribe once to the streamed run feed; unsubscribe on unmount.
  useEffect(() => {
    const unsubscribe = bridge.onAgentThreadEvent((event) => {
      switch (event.type) {
        case 'run_started':
          dispatch({ type: 'run-started', threadId: event.threadId, runId: event.runId, assistantMessageId: event.assistantMessageId });
          break;
        case 'text_delta':
          dispatch({ type: 'text-delta', threadId: event.threadId, messageId: event.messageId, text: event.text });
          break;
        case 'tool_call_updated':
          dispatch({ type: 'tool-call-updated', threadId: event.threadId, messageId: event.messageId, part: event.part });
          break;
        case 'message_completed':
          dispatch({ type: 'message-completed', threadId: event.threadId, message: event.message });
          break;
        case 'run_error':
          dispatch({ type: 'run-error', threadId: event.threadId, code: event.code, message: event.message });
          break;
        case 'run_finished':
          dispatch({ type: 'run-finished', threadId: event.threadId, reason: event.reason });
          // A refused key or a signed-out app changes what the chat should offer.
          if (event.reason === 'error') setConfigAttempt((attempt) => attempt + 1);
          // Refreshes title (first-message derivation), message count, and
          // ordering — all decided on the main side, not replayed here.
          void reloadThreads();
          break;
        default:
          break;
      }
    });
    return unsubscribe;
  }, [bridge, reloadThreads, dispatch]);

  // Config/credentials are refreshed each time the popup opens, so a change
  // made in Settings while it was closed is reflected immediately.
  useEffect(() => {
    if (!state.open) return;
    let cancelled = false;
    dispatch({ type: 'config-loading' });
    void Promise.all([bridge.agentGetConfig(), bridge.agentGetCredentialStatus()]).then(([config, statuses]) => {
      if (cancelled) return;
      dispatch({ type: 'config-loaded', config });
      dispatch({ type: 'credentials-loaded', statuses });
    }).catch((error: unknown) => {
      if (!cancelled) dispatch({ type: 'config-failed', message: errorMessage(error) });
    });
    return () => { cancelled = true; };
  }, [bridge, state.open, configAttempt, dispatch]);

  const activeThread = state.threadId ? state.threadsById[state.threadId] ?? null : null;

  // A chat with no thread yet keeps its choice here until the first message creates one.
  const choice = activeThread ?? state.newChatModel;
  const isDefault = choice.provider === null && choice.model === null;
  const provider = choice.provider ?? state.config?.provider ?? null;
  const model = choice.model ?? state.config?.model ?? null;
  const isRunning = (threadId: Id) => state.runs[threadId] !== undefined;
  const modelValidation = useModelValidation(state.open, provider, model,
    state.config && provider ? agentProviderBaseUrl(state.config, provider) : null, state.threadId !== null && isRunning(state.threadId));

  const draftKey = state.threadId ?? '';
  /** The drafts files are being read for, once for each time. */
  const [attaching, setAttaching] = useState<readonly string[]>([]);
  const draft = state.drafts[draftKey] ?? EMPTY_DRAFT;

  async function deliver(from: Id | null, outgoing: OutgoingMessage) {
    let threadId = from;
    if (sendingThreads.current.has(threadId) || (threadId && refreshingThreads.current.has(threadId))) return;
    const id = createId();
    sendingThreads.current.add(threadId);
    dispatch({ type: 'send-started', id, threadId });
    let optimisticId: Id | undefined;
    try {
      if (!threadId) {
        const { provider: chosenProvider, model: chosenModel } = state.newChatModel;
        const thread = await bridge.agentCreateThread({ provider: chosenProvider, model: chosenModel });
        dispatch({ type: 'thread-created', thread, selectFrom: null });
        refreshPendingThreads();
        sendingThreads.current.delete(null);
        threadId = thread.id;
        sendingThreads.current.add(threadId);
        dispatch({ type: 'send-target', id, threadId });
      }
      optimisticId = createId();
      const { text, attachments } = outgoing;
      const message: AgentMessage = {
        id: optimisticId, role: 'user', createdAt: nowIso(), usage: null,
        // The files' text stays in main; the transcript only names them.
        parts: [
          ...attachments.map(({ id: attachmentId, name, picture }) => {
            if (!picture) return { type: 'attachment' as const, name, text: '', truncated: false };
            keepPicture(attachmentId, picture);
            return { type: 'picture' as const, name, picture: { id: attachmentId, mimeType: 'image/jpeg' as const } };
          }),
          ...(text ? [{ type: 'text' as const, text }] : []),
        ],
      };
      dispatch({ type: 'message-appended', threadId, message });
      await bridge.agentSendMessage({
        threadId, text, ...(attachments.length > 0 ? { attachmentIds: attachments.map((attachment) => attachment.id) } : {}),
      });
      void reloadThreads();
    } catch (error) {
      dispatch({
        type: 'send-failed', optimisticId,
        failure: { id, threadId, operation: optimisticId ? 'send' : 'create', outgoing, message: errorMessage(error) },
      });
    } finally {
      sendingThreads.current.delete(threadId);
      dispatch({ type: 'send-ended', id });
    }
  }

  // A message typed during a reply goes out once that reply has finished.
  const deliverRef = useRef(deliver);
  deliverRef.current = deliver;
  useEffect(() => {
    for (const [threadId, waiting] of Object.entries(state.queued)) {
      if (!waiting?.ready || sendingThreads.current.has(threadId) || refreshingThreads.current.has(threadId)) continue;
      dispatch({ type: 'queue-taken', threadId });
      void deliverRef.current(threadId, { text: waiting.text, attachments: waiting.attachments });
    }
  }, [state.queued, state.pendingSends, state.refreshingThreads, dispatch]);

  const actions = useStable({
    open: () => dispatch({ type: 'set-open', open: true }),
    close: () => dispatch({ type: 'set-open', open: false }),
    toggle() {
      const waiting = waitingThreadId();
      const waitingOutOfSight = waiting !== null && !(state.open && state.view === 'transcript' && state.threadId === waiting);
      const target = waitingOutOfSight ? waiting : state.open ? null : state.doneThreadId;
      if (target) void actions.selectThread(target);
      dispatch({ type: 'set-open', open: target !== null || !state.open });
    },
    setView: (view) => dispatch({ type: 'set-view', view }),
    newChat() {
      ++requests.current.thread;
      dispatch({ type: 'new-chat' });
    },
    async selectThread(id) {
      dispatch({ type: 'select-thread', threadId: id });
      if (state.threadsById[id]) {
        ++requests.current.thread;
        return;
      }
      await loadThread(id);
    },
    async refreshThread(id) {
      const baseline = state.threadsById[id];
      if (!baseline || refreshingThreads.current.has(id) || sendingThreads.current.has(id)) return;
      refreshingThreads.current.add(id);
      dispatch({ type: 'thread-refresh-started', id });
      try {
        const thread = await bridge.agentGetThread({ id });
        if (!thread) throw new Error('Conversation no longer exists.');
        dispatch({ type: 'thread-refreshed', thread, baseline, liveId: state.assistantMessageIdByThread[id] });
        refreshPendingThreads();
      } catch (error) {
        dispatch({ type: 'thread-refresh-failed', id, message: errorMessage(error) });
      } finally {
        refreshingThreads.current.delete(id);
        dispatch({ type: 'thread-refresh-ended', id });
      }
    },
    async renameThread(id, title) {
      dispatch({ type: 'clear-action-error' });
      try {
        const summary = await bridge.agentRenameThread({ id, title });
        dispatch({ type: 'thread-summary-updated', summary });
        refreshPendingThreads();
      } catch (error) {
        dispatch({ type: 'action-failed', threadId: id, message: `Couldn’t rename this chat. ${errorMessage(error)}` });
      }
    },
    async deleteThread(id) {
      dispatch({ type: 'clear-action-error' });
      try {
        await bridge.agentDeleteThread({ id });
        dispatch({ type: 'thread-deleted', id });
        refreshPendingThreads();
      } catch (error) {
        dispatch({ type: 'action-failed', threadId: state.threadId, message: `Couldn’t delete this chat. ${errorMessage(error)}` });
      }
    },
    async undoDelete() {
      if (!state.deleted) return;
      dispatch({ type: 'clear-action-error' });
      try {
        dispatch({ type: 'thread-restored', summary: await bridge.agentRestoreThread({ id: state.deleted.id }) });
        refreshPendingThreads();
      } catch (error) {
        dispatch({ type: 'action-failed', threadId: state.threadId, message: `Couldn’t restore this chat. ${errorMessage(error)}` });
      }
    },
    async setModel(next) {
      const id = state.threadId;
      if (!id) {
        dispatch({ type: 'new-chat-model', choice: next });
        return;
      }
      dispatch({ type: 'clear-action-error' });
      try {
        const summary = await bridge.agentSetThreadModel({ id, ...next });
        dispatch({ type: 'thread-summary-updated', summary });
        refreshPendingThreads();
      } catch (error) {
        dispatch({ type: 'action-failed', threadId: id, message: `Couldn’t change model. ${errorMessage(error)}` });
      }
    },
    async send() {
      const outgoing = { text: draft.text.trim(), attachments: draft.attachments };
      if (isEmptyMessage(outgoing) || state.refreshingThreads[draftKey] || attaching.includes(draftKey)) return;
      const sending = sendingThreads.current.has(state.threadId);
      if (sending && !state.threadId) return;
      dispatch({ type: 'draft-changed', key: draftKey, change: () => EMPTY_DRAFT });
      if (state.threadId && (sending || isRunning(state.threadId))) {
        dispatch({ type: 'message-queued', threadId: state.threadId, outgoing });
        return;
      }
      await deliver(state.threadId, outgoing);
    },
    async retry() {
      const { threadId } = state;
      if (!threadId || isRunning(threadId) || sendingThreads.current.has(threadId)) return;
      const id = createId();
      const messages = activeThread?.messages ?? [];
      const asked = messages.map((message) => message.role).lastIndexOf('user');
      sendingThreads.current.add(threadId);
      dispatch({ type: 'clear-action-error' });
      dispatch({ type: 'send-started', id, threadId });
      try {
        await bridge.agentRetryMessage({ id: threadId });
        // By id: the new reply may already be streaming.
        dispatch({ type: 'retry-accepted', threadId, replaced: messages.slice(asked + 1).map((message) => message.id) });
      } catch (error) {
        dispatch({ type: 'action-failed', threadId, message: errorMessage(error) });
      } finally {
        sendingThreads.current.delete(threadId);
        dispatch({ type: 'send-ended', id });
      }
    },
    async stop() {
      if (!state.threadId) return;
      const threadId = state.threadId;
      try {
        await bridge.agentStopGeneration({ id: threadId });
      } catch (error) {
        dispatch({ type: 'action-failed', threadId, message: `Couldn’t stop reply. ${errorMessage(error)}` });
      }
    },
    reloadThreads,
    reloadConfig: () => setConfigAttempt((attempt) => attempt + 1),
    dismissSendFailure: (id) => dispatch({ type: 'dismiss-send-failure', id }),
    restoreSendFailure(failure) {
      dispatch({ type: 'draft-changed', key: draftKey, change: (current) => joinMessages(failure.outgoing, current) });
      dispatch({ type: 'dismiss-send-failure', id: failure.id });
    },
    setDraft: (text) => dispatch({ type: 'draft-changed', key: draftKey, change: (current) => ({ ...current, text }) }),
    async attachFiles(what = {}) {
      dispatch({ type: 'clear-action-error' });
      setAttaching((keys) => [...keys, draftKey]);
      try {
        const { attachments, failed } = await bridge.agentAttachFiles(what);
        if (attachments.length > 0) {
          dispatch({ type: 'draft-changed', key: draftKey, change: (current) => ({ ...current, attachments: [...current.attachments, ...attachments] }) });
        }
        return failed;
      } catch (error) {
        dispatch({ type: 'action-failed', threadId: state.threadId, message: `Couldn’t attach files. ${errorMessage(error)}` });
        return [];
      } finally {
        setAttaching((keys) => keys.filter((_key, index) => index !== keys.indexOf(draftKey)));
      }
    },
    removeAttachment: (id) => dispatch({
      type: 'draft-changed', key: draftKey,
      change: (current) => ({ ...current, attachments: current.attachments.filter((attachment) => attachment.id !== id) }),
    }),
  });

  const value: AgentChatContextValue = {
    state: {
      open: state.open,
      view: state.view,
      threadId: state.threadId,
      threads: state.threads,
      activeThread,
      threadsLoading: state.threadsLoading,
      threadsError: state.threadsError,
      configLoading: state.configLoading,
      configError: state.configError,
      threadLoadError: state.threadLoadError?.id === state.threadId ? state.threadLoadError : null,
      actionError: state.actionError?.threadId === state.threadId ? state.actionError.message : null,
      sendFailure: state.sendFailures.find((failure) => failure.threadId === state.threadId)
        ?? state.sendFailures.find((failure) => failure.threadId === null) ?? null,
      sending: state.pendingSends.some((pending) => pending.threadId === state.threadId),
      refreshing: state.threadId ? state.refreshingThreads[state.threadId] === true : false,
      refreshError: state.threadId ? state.refreshErrors[state.threadId] ?? null : null,
      draft,
      attaching: attaching.includes(draftKey),
      queued: state.threadId ? state.queued[state.threadId] ?? null : null,
      deleted: state.deleted,
      doneThreadId: state.doneThreadId,
      stoppedMessageIds: state.stoppedMessageIds,
      config: state.config,
      credentialStatuses: state.credentialStatuses,
      model: { provider, model, isDefault },
      modelValidation,
      hasActiveRun: Object.keys(state.runs).length > 0,
      activeRunMessageId: activeThread ? state.assistantMessageIdByThread[activeThread.id] ?? null : null,
    },
    actions,
    isRunning,
  };
  const store = useStore(value);

  return (
    <AgentChatActionsContext.Provider value={actions}>
      <AgentChatOpenContext.Provider value={state.open}>
        <AgentChatContext.Provider value={store}>{children}</AgentChatContext.Provider>
      </AgentChatOpenContext.Provider>
    </AgentChatActionsContext.Provider>
  );
}
