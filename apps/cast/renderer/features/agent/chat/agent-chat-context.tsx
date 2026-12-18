// The in-app agent chat: thread list, active thread, and the streamed
// run state applied from `onAgentThreadEvent`. This context owns
// every mutation the popup (`agent-chat-popup.tsx`) and its trigger
// (`agent-chat-trigger.tsx`) need, so neither has to touch `castApi`
// directly or reconcile streamed events itself.
//
// A run always emits `message_completed` (the authoritative final message)
// before `run_finished`, even on failure — see `agent-runtime.ts`. Text
// deltas and tool-call updates before that are a streaming preview applied
// against a synthesized in-progress assistant message; `message_completed`
// replaces it outright, so a dropped or reordered delta never leaves the
// transcript stuck mid-stream.
import { createContext, useCallback, useContext, useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import type { Id } from '@lumacast/kernel';
import { createId, nowIso } from '@lumacast/kernel';
import { agentProviderBaseUrl } from '@lumacast/protocol';
import type {
  AgentConfig,
  AgentCredentialStatus,
  AgentMessage,
  AgentMessagePart,
  AgentModelValidation,
  AgentProviderId,
  AgentThread,
  AgentThreadSummary,
} from '@lumacast/protocol';
import { castApi } from '@renderer/runtime/cast-gateway';

export type ToolCallPart = Extract<AgentMessagePart, { type: 'tool_call' }>;

export type AgentChatView = 'transcript' | 'threads';

const STORAGE_KEY = 'lumacast.agent-chat.v1';

interface StoredState {
  open: boolean;
  threadId: Id | null;
}

function readStoredState(): StoredState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { open: false, threadId: null };
    const parsed = JSON.parse(raw) as Partial<StoredState> | null;
    if (!parsed || typeof parsed !== 'object') return { open: false, threadId: null };
    return {
      open: typeof parsed.open === 'boolean' ? parsed.open : false,
      threadId: typeof parsed.threadId === 'string' ? (parsed.threadId as Id) : null,
    };
  } catch {
    return { open: false, threadId: null };
  }
}

function writeStoredState(next: StoredState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Best-effort persistence only — a full or blocked store must not break the chat.
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ─── State ───────────────────────────────────────────────────────

interface AgentChatState {
  open: boolean;
  view: AgentChatView;
  threadId: Id | null;
  threads: AgentThreadSummary[];
  threadsById: Partial<Record<Id, AgentThread>>;
  threadsLoading: boolean;
  threadsError: string | null;
  configLoading: boolean;
  configError: string | null;
  threadLoadError: { id: Id; message: string } | null;
  actionError: { threadId: Id | null; message: string } | null;
  sendFailures: SendFailure[];
  pendingSends: { id: Id; threadId: Id | null }[];
  drafts: Record<string, string>;
  refreshingThreads: Partial<Record<Id, boolean>>;
  refreshErrors: Partial<Record<Id, string>>;
  runs: Partial<Record<Id, string>>;
  assistantMessageIdByThread: Partial<Record<Id, Id>>;
  config: AgentConfig | null;
  credentialStatuses: AgentCredentialStatus[];
  modelValidationByThread: Partial<Record<Id, AgentModelValidation>>;
}

interface SendFailure {
  id: Id;
  threadId: Id | null;
  operation: 'create' | 'send';
  text: string;
  message: string;
}

function initialState(): AgentChatState {
  const restored = readStoredState();
  return {
    open: restored.open,
    view: 'transcript',
    threadId: restored.threadId,
    threads: [],
    threadsById: {},
    threadsLoading: true,
    threadsError: null,
    configLoading: false,
    configError: null,
    threadLoadError: null,
    actionError: null,
    sendFailures: [],
    pendingSends: [],
    drafts: {},
    refreshingThreads: {},
    refreshErrors: {},
    runs: {},
    assistantMessageIdByThread: {},
    config: null,
    credentialStatuses: [],
    modelValidationByThread: {},
  };
}

type AgentChatAction =
  | { type: 'set-open'; open: boolean }
  | { type: 'set-view'; view: AgentChatView }
  | { type: 'threads-loading' }
  | { type: 'threads-loaded'; threads: AgentThreadSummary[] }
  | { type: 'threads-failed'; message: string }
  | { type: 'thread-loaded'; thread: AgentThread }
  | { type: 'thread-load-failed'; id: Id; message: string }
  | { type: 'thread-refresh-started'; id: Id }
  | { type: 'thread-refreshed'; thread: AgentThread; baseline: AgentThread; liveId: Id | undefined }
  | { type: 'thread-refresh-failed'; id: Id; message: string }
  | { type: 'thread-refresh-ended'; id: Id }
  | { type: 'thread-missing'; id: Id }
  | { type: 'thread-created'; thread: AgentThread; selectFrom: Id | null; transferDraft?: boolean }
  | { type: 'thread-summary-updated'; summary: AgentThreadSummary }
  | { type: 'thread-deleted'; id: Id }
  | { type: 'select-thread'; threadId: Id }
  | { type: 'message-appended'; threadId: Id; message: AgentMessage }
  | { type: 'send-failed'; failure: SendFailure; optimisticId?: Id }
  | { type: 'send-started'; id: Id; threadId: Id | null }
  | { type: 'send-target'; id: Id; threadId: Id }
  | { type: 'send-ended'; id: Id }
  | { type: 'dismiss-send-failure'; id: Id }
  | { type: 'draft-changed'; threadId: Id | null; text: string }
  | { type: 'restore-unassigned-draft' }
  | { type: 'discard-unassigned-draft' }
  | { type: 'action-failed'; threadId: Id | null; message: string }
  | { type: 'clear-action-error' }
  | { type: 'run-started'; threadId: Id; runId: string; assistantMessageId: Id }
  | { type: 'text-delta'; threadId: Id; messageId: Id; text: string }
  | { type: 'tool-call-updated'; threadId: Id; messageId: Id; part: ToolCallPart }
  | { type: 'message-completed'; threadId: Id; message: AgentMessage }
  | { type: 'run-error'; threadId: Id; message: string }
  | { type: 'run-finished'; threadId: Id }
  | { type: 'config-loaded'; config: AgentConfig }
  | { type: 'config-loading' }
  | { type: 'config-failed'; message: string }
  | { type: 'credentials-loaded'; statuses: AgentCredentialStatus[] }
  | { type: 'model-validated'; threadId: Id; validation: AgentModelValidation };

function toSummary(thread: AgentThread): AgentThreadSummary {
  return {
    id: thread.id,
    title: thread.title,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    messageCount: thread.messageCount,
    provider: thread.provider,
    model: thread.model,
  };
}

function sortThreadsByRecency(threads: AgentThreadSummary[]): AgentThreadSummary[] {
  return [...threads].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function updateThread(state: AgentChatState, threadId: Id, updater: (thread: AgentThread) => AgentThread): AgentChatState {
  const thread = state.threadsById[threadId];
  if (!thread) return state;
  return { ...state, threadsById: { ...state.threadsById, [threadId]: updater(thread) } };
}

/** Keep streamed changes received during a refresh, including an active preview
 * that may be newer than the persisted snapshot. */
function reconcileRefreshedThread(
  current: AgentThread,
  baseline: AgentThread,
  remote: AgentThread,
  liveIds: (Id | undefined)[],
): AgentThread {
  const before = new Map(baseline.messages.map((message) => [message.id, message]));
  const live = current.messages.filter((message) => liveIds.includes(message.id) || before.get(message.id) !== message);
  const liveById = new Map(live.map((message) => [message.id, message]));
  const remoteIds = new Set(remote.messages.map((message) => message.id));
  const messages = [
    ...remote.messages.map((message) => liveById.get(message.id) ?? message),
    ...live.filter((message) => !remoteIds.has(message.id)),
  ];
  return {
    ...remote,
    title: current.title !== baseline.title ? current.title : remote.title,
    provider: current.provider !== baseline.provider ? current.provider : remote.provider,
    model: current.model !== baseline.model ? current.model : remote.model,
    updatedAt: current.updatedAt !== baseline.updatedAt ? current.updatedAt : remote.updatedAt,
    messages,
    messageCount: messages.length,
  };
}

function emptyAssistantMessage(id: Id): AgentMessage {
  return { id, role: 'assistant', parts: [], createdAt: nowIso(), usage: null };
}

function appendTextDelta(thread: AgentThread, messageId: Id, text: string): AgentThread {
  const index = thread.messages.findIndex((message) => message.id === messageId);
  if (index === -1) {
    const message: AgentMessage = { id: messageId, role: 'assistant', parts: [{ type: 'text', text }], createdAt: nowIso(), usage: null };
    return { ...thread, messages: [...thread.messages, message] };
  }
  const message = thread.messages[index];
  const parts = [...message.parts];
  const lastPart = parts[parts.length - 1];
  if (lastPart && lastPart.type === 'text') {
    parts[parts.length - 1] = { type: 'text', text: lastPart.text + text };
  } else {
    parts.push({ type: 'text', text });
  }
  const messages = [...thread.messages];
  messages[index] = { ...message, parts };
  return { ...thread, messages };
}

function upsertToolCallPart(thread: AgentThread, messageId: Id, part: ToolCallPart): AgentThread {
  const index = thread.messages.findIndex((message) => message.id === messageId);
  if (index === -1) {
    const message: AgentMessage = { id: messageId, role: 'assistant', parts: [part], createdAt: nowIso(), usage: null };
    return { ...thread, messages: [...thread.messages, message] };
  }
  const message = thread.messages[index];
  const partIndex = message.parts.findIndex((existing) => existing.type === 'tool_call' && existing.callId === part.callId);
  const parts = partIndex === -1 ? [...message.parts, part] : message.parts.map((existing, i) => (i === partIndex ? part : existing));
  const messages = [...thread.messages];
  messages[index] = { ...message, parts };
  return { ...thread, messages };
}

function upsertMessage(thread: AgentThread, message: AgentMessage): AgentThread {
  const index = thread.messages.findIndex((existing) => existing.id === message.id);
  const messages = index === -1 ? [...thread.messages, message] : thread.messages.map((existing, i) => (i === index ? message : existing));
  return { ...thread, messages, messageCount: messages.length };
}

function appendErrorPart(thread: AgentThread, targetMessageId: Id | undefined, message: string): AgentThread {
  const errorPart: AgentMessagePart = { type: 'error', code: 'run_error', message };
  if (targetMessageId) {
    const index = thread.messages.findIndex((existing) => existing.id === targetMessageId);
    if (index !== -1) {
      const existing = thread.messages[index];
      const messages = [...thread.messages];
      messages[index] = { ...existing, parts: [...existing.parts, errorPart] };
      return { ...thread, messages };
    }
  }
  return { ...thread, messages: [...thread.messages, { id: createId(), role: 'assistant', parts: [errorPart], createdAt: nowIso(), usage: null }] };
}

function agentChatReducer(state: AgentChatState, action: AgentChatAction): AgentChatState {
  switch (action.type) {
    case 'set-open':
      return { ...state, open: action.open };
    case 'set-view':
      return { ...state, view: action.view };
    case 'threads-loading':
      return { ...state, threadsLoading: true, threadsError: null };
    case 'threads-loaded':
      return { ...state, threads: sortThreadsByRecency(action.threads), threadsLoading: false, threadsError: null };
    case 'threads-failed':
      return { ...state, threadsLoading: false, threadsError: action.message };
    case 'thread-loaded':
      return { ...state, threadsById: { ...state.threadsById, [action.thread.id]: action.thread }, threadLoadError: state.threadLoadError?.id === action.thread.id ? null : state.threadLoadError };
    case 'thread-load-failed':
      return state.threadId === action.id ? { ...state, threadLoadError: { id: action.id, message: action.message } } : state;
    case 'thread-refresh-started': {
      const refreshErrors = { ...state.refreshErrors };
      delete refreshErrors[action.id];
      return { ...state, refreshingThreads: { ...state.refreshingThreads, [action.id]: true }, refreshErrors };
    }
    case 'thread-refreshed': {
      const current = state.threadsById[action.thread.id];
      if (!current) return state;
      const thread = reconcileRefreshedThread(current, action.baseline, action.thread, [
        action.liveId, state.assistantMessageIdByThread[action.thread.id],
      ]);
      return {
        ...state,
        threadsById: { ...state.threadsById, [thread.id]: thread },
        threads: sortThreadsByRecency(state.threads.map((summary) => summary.id === thread.id ? toSummary(thread) : summary)),
      };
    }
    case 'thread-refresh-failed':
      return { ...state, refreshErrors: { ...state.refreshErrors, [action.id]: action.message } };
    case 'thread-refresh-ended': {
      const refreshingThreads = { ...state.refreshingThreads };
      delete refreshingThreads[action.id];
      return { ...state, refreshingThreads };
    }
    case 'thread-missing':
      return { ...state, threadId: state.threadId === action.id ? null : state.threadId, threadLoadError: state.threadLoadError?.id === action.id ? null : state.threadLoadError };
    case 'thread-created': {
      const select = state.threadId === action.selectFrom;
      const drafts = { ...state.drafts };
      if (select && action.transferDraft && drafts['']) {
        drafts[action.thread.id] = drafts[''];
        delete drafts[''];
      }
      return {
        ...state,
        drafts,
        threadId: select ? action.thread.id : state.threadId,
        view: select ? 'transcript' : state.view,
        threads: sortThreadsByRecency([toSummary(action.thread), ...state.threads.filter((thread) => thread.id !== action.thread.id)]),
        threadsById: { ...state.threadsById, [action.thread.id]: action.thread },
      };
    }
    case 'thread-summary-updated': {
      const existing = state.threadsById[action.summary.id];
      return {
        ...state,
        threads: sortThreadsByRecency(state.threads.map((t) => (t.id === action.summary.id ? action.summary : t))),
        threadsById: existing
          ? {
              ...state.threadsById,
              [action.summary.id]: {
                ...existing,
                title: action.summary.title,
                provider: action.summary.provider,
                model: action.summary.model,
                updatedAt: action.summary.updatedAt,
                messageCount: action.summary.messageCount,
              },
            }
          : state.threadsById,
      };
    }
    case 'thread-deleted': {
      const threadsById = { ...state.threadsById };
      delete threadsById[action.id];
      const runs = { ...state.runs };
      delete runs[action.id];
      const assistantMessageIdByThread = { ...state.assistantMessageIdByThread };
      delete assistantMessageIdByThread[action.id];
      const modelValidationByThread = { ...state.modelValidationByThread };
      delete modelValidationByThread[action.id];
      const drafts = { ...state.drafts };
      delete drafts[action.id];
      const wasActive = state.threadId === action.id;
      return {
        ...state,
        threads: state.threads.filter((t) => t.id !== action.id),
        threadsById,
        runs,
        assistantMessageIdByThread,
        modelValidationByThread,
        drafts,
        sendFailures: state.sendFailures.map((failure) => failure.threadId === action.id ? { ...failure, threadId: null } : failure),
        threadId: wasActive ? null : state.threadId,
        view: wasActive ? 'threads' : state.view,
      };
    }
    case 'select-thread':
      return { ...state, threadId: action.threadId, view: 'transcript', threadLoadError: null, actionError: null };
    case 'message-appended':
      return updateThread(state, action.threadId, (thread) => ({
        ...thread,
        messages: [...thread.messages, action.message],
        messageCount: thread.messages.length + 1,
      }));
    case 'send-failed': {
      const next = action.failure.threadId && action.optimisticId
        ? updateThread(state, action.failure.threadId, (thread) => {
            const messages = thread.messages.filter((message) => message.id !== action.optimisticId);
            return { ...thread, messages, messageCount: messages.length };
          })
        : state;
      const failure = action.failure.threadId && !next.threadsById[action.failure.threadId]
        ? { ...action.failure, threadId: null }
        : action.failure;
      return { ...next, sendFailures: [...next.sendFailures, failure] };
    }
    case 'send-started':
      return { ...state, pendingSends: [...state.pendingSends, { id: action.id, threadId: action.threadId }] };
    case 'send-target':
      return { ...state, pendingSends: state.pendingSends.map((pending) => pending.id === action.id ? { ...pending, threadId: action.threadId } : pending) };
    case 'send-ended':
      return { ...state, pendingSends: state.pendingSends.filter((pending) => pending.id !== action.id) };
    case 'dismiss-send-failure':
      return { ...state, sendFailures: state.sendFailures.filter((failure) => failure.id !== action.id) };
    case 'draft-changed':
      return { ...state, drafts: { ...state.drafts, [action.threadId ?? '']: action.text } };
    case 'restore-unassigned-draft': {
      if (!state.threadId || state.drafts[state.threadId] || !state.drafts['']) return state;
      const drafts = { ...state.drafts, [state.threadId]: state.drafts[''] };
      delete drafts[''];
      return { ...state, drafts };
    }
    case 'discard-unassigned-draft': {
      const drafts = { ...state.drafts };
      delete drafts[''];
      return { ...state, drafts };
    }
    case 'action-failed':
      return state.threadId === action.threadId ? { ...state, actionError: { threadId: action.threadId, message: action.message } } : state;
    case 'clear-action-error':
      return { ...state, actionError: null };
    case 'run-started': {
      const withRun = {
        ...state,
        runs: { ...state.runs, [action.threadId]: action.runId },
        assistantMessageIdByThread: { ...state.assistantMessageIdByThread, [action.threadId]: action.assistantMessageId },
      };
      return updateThread(withRun, action.threadId, (thread) =>
        thread.messages.some((message) => message.id === action.assistantMessageId)
          ? thread
          : { ...thread, messages: [...thread.messages, emptyAssistantMessage(action.assistantMessageId)] },
      );
    }
    case 'text-delta':
      return updateThread(state, action.threadId, (thread) => appendTextDelta(thread, action.messageId, action.text));
    case 'tool-call-updated':
      return updateThread(state, action.threadId, (thread) => upsertToolCallPart(thread, action.messageId, action.part));
    case 'message-completed':
      return updateThread(state, action.threadId, (thread) => upsertMessage(thread, action.message));
    case 'run-error':
      return updateThread(state, action.threadId, (thread) =>
        appendErrorPart(thread, state.assistantMessageIdByThread[action.threadId], action.message));
    case 'run-finished': {
      const runs = { ...state.runs };
      delete runs[action.threadId];
      const assistantMessageIdByThread = { ...state.assistantMessageIdByThread };
      delete assistantMessageIdByThread[action.threadId];
      return { ...state, runs, assistantMessageIdByThread };
    }
    case 'config-loaded':
      return { ...state, config: action.config, configLoading: false, configError: null };
    case 'config-loading':
      return { ...state, configLoading: true, configError: null };
    case 'config-failed':
      return { ...state, configLoading: false, configError: action.message };
    case 'credentials-loaded':
      return { ...state, credentialStatuses: action.statuses };
    case 'model-validated':
      return { ...state, modelValidationByThread: { ...state.modelValidationByThread, [action.threadId]: action.validation } };
    default:
      return state;
  }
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
    draft: string;
    unassignedDraft: string;
    config: AgentConfig | null;
    credentialStatuses: AgentCredentialStatus[];
    modelValidation: AgentModelValidation | null;
    hasActiveRun: boolean;
    /** The assistant message the active run is streaming into, for the transcript's live ticker; null when the active thread has no run. */
    activeRunMessageId: Id | null;
  };
  actions: {
    open: () => void;
    close: () => void;
    toggle: () => void;
    setView: (view: AgentChatView) => void;
    createThread: () => Promise<void>;
    selectThread: (id: Id) => Promise<void>;
    renameThread: (id: Id, title: string) => Promise<void>;
    deleteThread: (id: Id) => Promise<void>;
    setThreadModel: (id: Id, provider: AgentProviderId | null, model: string | null) => Promise<void>;
    send: (text: string) => Promise<void>;
    stop: () => Promise<void>;
    reloadThreads: () => Promise<void>;
    refreshThread: (id: Id) => Promise<void>;
    reloadConfig: () => void;
    dismissSendFailure: (id: Id) => void;
    setDraft: (text: string) => void;
    restoreUnassignedDraft: () => void;
    discardUnassignedDraft: () => void;
  };
  isRunning: (threadId: Id) => boolean;
}

const AgentChatContext = createContext<AgentChatContextValue | null>(null);

export function useAgentChat(): AgentChatContextValue {
  const ctx = useContext(AgentChatContext);
  if (!ctx) throw new Error('useAgentChat must be used within AgentChatProvider');
  return ctx;
}

export function AgentChatProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(agentChatReducer, undefined, initialState);
  const [configAttempt, setConfigAttempt] = useState(0);
  const requests = useRef({ list: 0, listPending: false, thread: 0 });
  const sendingThreads = useRef(new Set<Id | null>());
  const refreshingThreads = useRef(new Set<Id>());

  const reloadThreads = useCallback(async () => {
    const request = ++requests.current.list;
    requests.current.listPending = true;
    dispatch({ type: 'threads-loading' });
    try {
      const threads = await castApi.agentListThreads();
      if (request === requests.current.list) dispatch({ type: 'threads-loaded', threads });
    } catch (error) {
      if (request === requests.current.list) dispatch({ type: 'threads-failed', message: errorMessage(error) });
    } finally {
      if (request === requests.current.list) requests.current.listPending = false;
    }
  }, []);

  const refreshPendingThreads = useCallback(() => {
    // A list started before a successful mutation may contain an older
    // snapshot. Replace that request before it can overwrite the mutation.
    if (requests.current.listPending) void reloadThreads();
  }, [reloadThreads]);

  const loadThread = useCallback(async (id: Id) => {
    const request = ++requests.current.thread;
    try {
      const thread = await castApi.agentGetThread({ id });
      if (request !== requests.current.thread) return;
      if (thread) dispatch({ type: 'thread-loaded', thread });
      else dispatch({ type: 'thread-missing', id });
    } catch (error) {
      if (request === requests.current.thread) dispatch({ type: 'thread-load-failed', id, message: errorMessage(error) });
    }
  }, []);

  // Persist open/threadId on every change (wrapped in try/catch above).
  useEffect(() => {
    writeStoredState({ open: state.open, threadId: state.threadId });
  }, [state.open, state.threadId]);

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
    const unsubscribe = castApi.onAgentThreadEvent((event) => {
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
          dispatch({ type: 'run-error', threadId: event.threadId, message: event.message });
          break;
        case 'run_finished':
          dispatch({ type: 'run-finished', threadId: event.threadId });
          // Refreshes title (first-message derivation), message count, and
          // ordering — all decided on the main side, not replayed here.
          void reloadThreads();
          break;
        default:
          break;
      }
    });
    return unsubscribe;
  }, [reloadThreads]);

  // Config/credentials are refreshed each time the popup opens, so a change
  // made in Settings while it was closed is reflected immediately.
  useEffect(() => {
    if (!state.open) return;
    let cancelled = false;
    dispatch({ type: 'config-loading' });
    void Promise.all([castApi.agentGetConfig(), castApi.agentGetCredentialStatus()]).then(([config, statuses]) => {
      if (cancelled) return;
      dispatch({ type: 'config-loaded', config });
      dispatch({ type: 'credentials-loaded', statuses });
    }).catch((error: unknown) => {
      if (!cancelled) dispatch({ type: 'config-failed', message: errorMessage(error) });
    });
    return () => { cancelled = true; };
  }, [state.open, configAttempt]);

  const activeThread = state.threadId ? state.threadsById[state.threadId] ?? null : null;

  // Revalidate the active thread's effective model whenever the popup opens,
  // the selected thread (or its override) changes, or the config default does.
  const configRef = useRef(state.config);
  useEffect(() => {
    configRef.current = state.config;
  }, [state.config]);
  const activeThreadId = activeThread?.id;
  const activeThreadProvider = activeThread?.provider;
  const activeThreadModel = activeThread?.model;
  const configProvider = state.config?.provider;
  const configModel = state.config?.model;
  const configBaseUrl = state.config?.baseUrl;
  const configProviderBaseUrls = state.config?.providerBaseUrls;
  useEffect(() => {
    // Config is read through a ref so only the fields below retrigger validation.
    const config = configRef.current;
    if (!state.open || !activeThreadId || !config) return;
    const provider = activeThreadProvider ?? config.provider;
    const model = activeThreadModel ?? config.model;
    dispatch({ type: 'model-validated', threadId: activeThreadId, validation: 'unknown' });
    if (!provider || !model) return;
    let cancelled = false;
    void castApi.agentValidateModel({ provider, model, baseUrl: agentProviderBaseUrl(config, provider) }).then((validation) => {
      if (!cancelled) dispatch({ type: 'model-validated', threadId: activeThreadId, validation });
    }).catch(() => {
      if (!cancelled) dispatch({ type: 'model-validated', threadId: activeThreadId, validation: 'unknown' });
    });
    return () => {
      cancelled = true;
    };
  }, [state.open, activeThreadId, activeThreadProvider, activeThreadModel, configProvider, configModel, configBaseUrl, configProviderBaseUrls]);

  const isRunning = (threadId: Id) => state.runs[threadId] !== undefined;

  const actions: AgentChatContextValue['actions'] = {
    open: () => dispatch({ type: 'set-open', open: true }),
    close: () => dispatch({ type: 'set-open', open: false }),
    toggle: () => dispatch({ type: 'set-open', open: !state.open }),
    setView: (view) => dispatch({ type: 'set-view', view }),
    async createThread() {
      const selectFrom = state.threadId;
      dispatch({ type: 'clear-action-error' });
      try {
        const thread = await castApi.agentCreateThread({ provider: null, model: null });
        dispatch({ type: 'thread-created', thread, selectFrom, transferDraft: true });
        refreshPendingThreads();
      } catch (error) {
        dispatch({ type: 'action-failed', threadId: selectFrom, message: `Couldn’t create conversation. ${errorMessage(error)}` });
      }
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
        const thread = await castApi.agentGetThread({ id });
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
        const summary = await castApi.agentRenameThread({ id, title });
        dispatch({ type: 'thread-summary-updated', summary });
        refreshPendingThreads();
      } catch (error) {
        dispatch({ type: 'action-failed', threadId: id, message: `Couldn’t rename conversation. ${errorMessage(error)}` });
      }
    },
    async deleteThread(id) {
      dispatch({ type: 'clear-action-error' });
      try {
        await castApi.agentDeleteThread({ id });
        dispatch({ type: 'thread-deleted', id });
        refreshPendingThreads();
      } catch (error) {
        dispatch({ type: 'action-failed', threadId: state.threadId, message: `Couldn’t delete conversation. ${errorMessage(error)}` });
      }
    },
    async setThreadModel(id, provider, model) {
      dispatch({ type: 'clear-action-error' });
      try {
        const summary = await castApi.agentSetThreadModel({ id, provider, model });
        dispatch({ type: 'thread-summary-updated', summary });
        refreshPendingThreads();
      } catch (error) {
        dispatch({ type: 'action-failed', threadId: id, message: `Couldn’t change model. ${errorMessage(error)}` });
      }
    },
    async send(text) {
      let threadId = state.threadId;
      if (sendingThreads.current.has(threadId) || (threadId && refreshingThreads.current.has(threadId))) return;
      const id = createId();
      sendingThreads.current.add(threadId);
      dispatch({ type: 'send-started', id, threadId });
      let optimisticId: Id | undefined;
      try {
        if (!threadId) {
          const thread = await castApi.agentCreateThread({ provider: null, model: null });
          dispatch({ type: 'thread-created', thread, selectFrom: null });
          refreshPendingThreads();
          sendingThreads.current.delete(null);
          threadId = thread.id;
          sendingThreads.current.add(threadId);
          dispatch({ type: 'send-target', id, threadId });
        }
        optimisticId = createId();
        const message: AgentMessage = { id: optimisticId, role: 'user', parts: [{ type: 'text', text }], createdAt: nowIso(), usage: null };
        dispatch({ type: 'message-appended', threadId, message });
        await castApi.agentSendMessage({ threadId, text });
        refreshPendingThreads();
      } catch (error) {
        dispatch({
          type: 'send-failed', optimisticId,
          failure: { id, threadId, operation: optimisticId ? 'send' : 'create', text, message: errorMessage(error) },
        });
      } finally {
        sendingThreads.current.delete(threadId);
        dispatch({ type: 'send-ended', id });
      }
    },
    async stop() {
      if (!state.threadId) return;
      const threadId = state.threadId;
      try {
        await castApi.agentStopGeneration({ id: threadId });
      } catch (error) {
        dispatch({ type: 'action-failed', threadId, message: `Couldn’t stop reply. ${errorMessage(error)}` });
      }
    },
    reloadThreads,
    reloadConfig: () => setConfigAttempt((attempt) => attempt + 1),
    dismissSendFailure: (id) => dispatch({ type: 'dismiss-send-failure', id }),
    setDraft: (text) => dispatch({ type: 'draft-changed', threadId: state.threadId, text }),
    restoreUnassignedDraft: () => dispatch({ type: 'restore-unassigned-draft' }),
    discardUnassignedDraft: () => dispatch({ type: 'discard-unassigned-draft' }),
  };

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
      draft: state.drafts[state.threadId ?? ''] ?? '',
      unassignedDraft: state.threadId ? state.drafts[''] ?? '' : '',
      config: state.config,
      credentialStatuses: state.credentialStatuses,
      modelValidation: activeThread ? state.modelValidationByThread[activeThread.id] ?? null : null,
      hasActiveRun: Object.keys(state.runs).length > 0,
      activeRunMessageId: activeThread ? state.assistantMessageIdByThread[activeThread.id] ?? null : null,
    },
    actions,
    isRunning,
  };

  return <AgentChatContext.Provider value={value}>{children}</AgentChatContext.Provider>;
}
