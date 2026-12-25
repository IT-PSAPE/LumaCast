// Everything the chat remembers, and how streamed run events change it. Pure:
// `agent-chat-context.tsx` owns the calls to main and dispatches into this.
//
// A run always emits `message_completed` (the authoritative final message)
// before `run_finished`, even on failure — see `agent-runtime.ts`. Text
// deltas and tool-call updates before that are a streaming preview applied
// against a synthesized in-progress assistant message; `message_completed`
// replaces it outright, so a dropped or reordered delta never leaves the
// transcript stuck mid-stream.
import type { Id } from '@lumacast/kernel';
import { createId, nowIso } from '@lumacast/kernel';
import type {
  AgentAttachment,
  AgentConfig,
  AgentCredentialStatus,
  AgentMessage,
  AgentMessagePart,
  AgentProviderId,
  AgentRunErrorCode,
  AgentRunFinishReason,
  AgentThread,
  AgentThreadSummary,
} from '@lumacast/agent-model';
import type { ToolCallPart } from './sentence';

/** What the pop-up shows: one chat, or the list of them. */
export type AgentChatView = 'transcript' | 'threads';

/** The chat to return to. Whether the pop-up was open is not kept: it never opens by itself. */
function readStoredThreadId(storageKey: string): Id | null {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(storageKey) ?? 'null') as { threadId?: unknown } | null;
    return typeof parsed?.threadId === 'string' ? (parsed.threadId as Id) : null;
  } catch {
    return null;
  }
}

export function writeStoredThreadId(storageKey: string, threadId: Id | null): void {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify({ threadId }));
  } catch {
    // Best-effort persistence only — a full or blocked store must not break the chat.
  }
}

// ─── State ───────────────────────────────────────────────────────

/** A message on its way: typed text and the files that go with it. */
export interface OutgoingMessage {
  text: string;
  attachments: AgentAttachment[];
}

export interface ModelChoice {
  provider: AgentProviderId | null;
  model: string | null;
}

/** Text and files not sent yet, by chat. The new chat, which has no thread until its first message, is `''`. */
export type Drafts = Record<string, OutgoingMessage>;

export interface AgentChatState {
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
  drafts: Drafts;
  /** Sent while a reply was running. `ready` once that reply has finished and it can go out. */
  queued: Partial<Record<Id, OutgoingMessage & { ready?: true }>>;
  /** The model picked for a chat that has no thread yet. */
  newChatModel: ModelChoice;
  /** The chat whose reply finished while the pop-up was closed. */
  doneThreadId: Id | null;
  /** The last deleted chat, while it can still be undone. */
  deleted: { id: Id; title: string } | null;
  /** Replies the user stopped. The saved message doesn't say so when no step was cut short. */
  stoppedMessageIds: readonly Id[];
  refreshingThreads: Partial<Record<Id, boolean>>;
  refreshErrors: Partial<Record<Id, string>>;
  runs: Partial<Record<Id, string>>;
  assistantMessageIdByThread: Partial<Record<Id, Id>>;
  config: AgentConfig | null;
  credentialStatuses: AgentCredentialStatus[];
}

export interface SendFailure {
  id: Id;
  threadId: Id | null;
  operation: 'create' | 'send';
  outgoing: OutgoingMessage;
  message: string;
}

export function initialState(storageKey: string): AgentChatState {
  return {
    open: false,
    view: 'transcript',
    threadId: readStoredThreadId(storageKey),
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
    queued: {},
    newChatModel: { provider: null, model: null },
    doneThreadId: null,
    deleted: null,
    stoppedMessageIds: [],
    refreshingThreads: {},
    refreshErrors: {},
    runs: {},
    assistantMessageIdByThread: {},
    config: null,
    credentialStatuses: [],
  };
}

export type AgentChatAction =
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
  | { type: 'thread-created'; thread: AgentThread; selectFrom: Id | null }
  | { type: 'thread-summary-updated'; summary: AgentThreadSummary }
  | { type: 'thread-deleted'; id: Id }
  | { type: 'thread-restored'; summary: AgentThreadSummary }
  | { type: 'select-thread'; threadId: Id }
  | { type: 'new-chat' }
  | { type: 'new-chat-model'; choice: ModelChoice }
  | { type: 'message-appended'; threadId: Id; message: AgentMessage }
  | { type: 'send-failed'; failure: SendFailure; optimisticId?: Id }
  | { type: 'send-started'; id: Id; threadId: Id | null }
  | { type: 'send-target'; id: Id; threadId: Id }
  | { type: 'send-ended'; id: Id }
  | { type: 'dismiss-send-failure'; id: Id }
  | { type: 'draft-changed'; key: string; change: (draft: OutgoingMessage) => OutgoingMessage }
  | { type: 'message-queued'; threadId: Id; outgoing: OutgoingMessage }
  | { type: 'queue-taken'; threadId: Id }
  | { type: 'retry-accepted'; threadId: Id; replaced: readonly Id[] }
  | { type: 'action-failed'; threadId: Id | null; message: string }
  | { type: 'clear-action-error' }
  | { type: 'run-started'; threadId: Id; runId: string; assistantMessageId: Id }
  | { type: 'text-delta'; threadId: Id; messageId: Id; text: string }
  | { type: 'tool-call-updated'; threadId: Id; messageId: Id; part: ToolCallPart }
  | { type: 'message-completed'; threadId: Id; message: AgentMessage }
  | { type: 'run-error'; threadId: Id; code: AgentRunErrorCode; message: string }
  | { type: 'run-finished'; threadId: Id; reason: AgentRunFinishReason }
  | { type: 'config-loaded'; config: AgentConfig }
  | { type: 'config-loading' }
  | { type: 'config-failed'; message: string }
  | { type: 'credentials-loaded'; statuses: AgentCredentialStatus[] };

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

function appendErrorPart(thread: AgentThread, targetMessageId: Id | undefined, code: AgentRunErrorCode, message: string): AgentThread {
  const errorPart: AgentMessagePart = { type: 'error', code, message };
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

/** The reply ran to its end, as opposed to being stopped or failing. */
function isFinished(reason: AgentRunFinishReason): boolean {
  return reason === 'completed' || reason === 'max_iterations';
}

export const EMPTY_DRAFT: OutgoingMessage = { text: '', attachments: [] };

export function isEmptyMessage({ text, attachments }: OutgoingMessage): boolean {
  return text.trim().length === 0 && attachments.length === 0;
}

/** Puts one unsent message in front of another, so nothing typed since is lost. */
export function joinMessages(first: OutgoingMessage | undefined, second: OutgoingMessage | undefined): OutgoingMessage {
  return {
    text: [first?.text, second?.text].filter(Boolean).join('\n\n'),
    attachments: [...(first?.attachments ?? []), ...(second?.attachments ?? [])],
  };
}

/** A message that never went out goes back to where it was typed. */
function returnQueued(state: AgentChatState, threadId: Id): AgentChatState {
  const waiting = state.queued[threadId];
  if (!waiting) return state;
  const queued = { ...state.queued };
  delete queued[threadId];
  return { ...state, queued, drafts: { ...state.drafts, [threadId]: joinMessages(waiting, state.drafts[threadId]) } };
}

export function agentChatReducer(state: AgentChatState, action: AgentChatAction): AgentChatState {
  switch (action.type) {
    case 'set-open':
      return { ...state, open: action.open, ...(action.open ? { doneThreadId: null } : { deleted: null }) };
    case 'set-view':
      return { ...state, view: action.view, deleted: null };
    case 'threads-loading':
      return { ...state, threadsLoading: true, threadsError: null };
    case 'threads-loaded': {
      // A chat is named after its first message, which main decides.
      const threadsById = { ...state.threadsById };
      for (const { id, title } of action.threads) {
        const existing = threadsById[id];
        if (existing && existing.title !== title) threadsById[id] = { ...existing, title };
      }
      return { ...state, threads: sortThreadsByRecency(action.threads), threadsById, threadsLoading: false, threadsError: null };
    }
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
      // Anything typed in the new chat while its thread was being created.
      if (action.selectFrom === null && drafts['']) {
        drafts[action.thread.id] = drafts[''];
        delete drafts[''];
      }
      return {
        ...state,
        drafts,
        newChatModel: action.selectFrom === null ? { provider: null, model: null } : state.newChatModel,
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
      const deleted = state.threads.find((thread) => thread.id === action.id);
      const wasActive = state.threadId === action.id;
      return {
        ...state,
        threads: state.threads.filter((t) => t.id !== action.id),
        threadsById,
        runs,
        assistantMessageIdByThread,
        deleted: deleted ? { id: deleted.id, title: deleted.title } : null,
        doneThreadId: state.doneThreadId === action.id ? null : state.doneThreadId,
        sendFailures: state.sendFailures.map((failure) => failure.threadId === action.id ? { ...failure, threadId: null } : failure),
        threadId: wasActive ? null : state.threadId,
        view: wasActive ? 'threads' : state.view,
      };
    }
    case 'thread-restored':
      return {
        ...state,
        deleted: null,
        threads: sortThreadsByRecency([action.summary, ...state.threads.filter((thread) => thread.id !== action.summary.id)]),
      };
    case 'select-thread':
      return { ...state, threadId: action.threadId, view: 'transcript', deleted: null, threadLoadError: null, actionError: null };
    case 'new-chat':
      return { ...state, threadId: null, view: 'transcript', deleted: null, threadLoadError: null, actionError: null };
    case 'new-chat-model':
      return { ...state, newChatModel: action.choice };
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
      const settled = action.failure.threadId ? returnQueued(next, action.failure.threadId) : next;
      const failure = action.failure.threadId && !next.threadsById[action.failure.threadId]
        ? { ...action.failure, threadId: null }
        : action.failure;
      return { ...settled, sendFailures: [...settled.sendFailures, failure] };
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
      return { ...state, drafts: { ...state.drafts, [action.key]: action.change(state.drafts[action.key] ?? EMPTY_DRAFT) } };
    case 'message-queued':
      return { ...state, queued: { ...state.queued, [action.threadId]: joinMessages(state.queued[action.threadId], action.outgoing) } };
    case 'queue-taken': {
      const queued = { ...state.queued };
      delete queued[action.threadId];
      return { ...state, queued };
    }
    case 'retry-accepted':
      return updateThread(state, action.threadId, (thread) => {
        const messages = thread.messages.filter((message) => !action.replaced.includes(message.id));
        return { ...thread, messages, messageCount: messages.length };
      });
    case 'action-failed':
      return state.threadId === action.threadId ? { ...state, actionError: { threadId: action.threadId, message: action.message } } : state;
    case 'clear-action-error':
      return { ...state, actionError: null };
    case 'run-started': {
      const withRun = {
        ...state,
        runs: { ...state.runs, [action.threadId]: action.runId },
        assistantMessageIdByThread: { ...state.assistantMessageIdByThread, [action.threadId]: action.assistantMessageId },
        doneThreadId: state.doneThreadId === action.threadId ? null : state.doneThreadId,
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
        appendErrorPart(thread, state.assistantMessageIdByThread[action.threadId], action.code, action.message));
    case 'run-finished': {
      const runs = { ...state.runs };
      delete runs[action.threadId];
      const assistantMessageIdByThread = { ...state.assistantMessageIdByThread };
      const messageId = assistantMessageIdByThread[action.threadId];
      delete assistantMessageIdByThread[action.threadId];
      const ended = { ...state, runs, assistantMessageIdByThread };
      if (isFinished(action.reason)) {
        const waiting = state.queued[action.threadId];
        if (waiting) return { ...ended, queued: { ...state.queued, [action.threadId]: { ...waiting, ready: true } } };
        return state.open ? ended : { ...ended, doneThreadId: action.threadId };
      }
      return returnQueued({
        ...ended,
        stoppedMessageIds: action.reason === 'stopped' && messageId ? [...state.stoppedMessageIds, messageId] : state.stoppedMessageIds,
      }, action.threadId);
    }
    case 'config-loaded':
      return { ...state, config: action.config, configLoading: false, configError: null };
    case 'config-loading':
      return { ...state, configLoading: true, configError: null };
    case 'config-failed':
      return { ...state, configLoading: false, configError: action.message };
    case 'credentials-loaded':
      return { ...state, credentialStatuses: action.statuses };
    default:
      return state;
  }
}
