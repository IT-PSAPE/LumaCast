import fs from 'node:fs';
import path from 'node:path';
import type { Id } from '@lumacast/kernel';
import { createId, nowIso } from '@lumacast/kernel';
import type {
  AgentMessage,
  AgentMessagePatch,
  AgentProviderId,
  AgentThread,
  AgentThreadCreateInput,
  AgentThreadSummary,
} from '@lumacast/protocol';
import { CodecError, decodeAgentThread, deriveThreadTitle, type CodecContext } from '@lumacast/protocol';

const THREADS_DIR = path.join('agent', 'threads');
const DEFAULT_TITLE = 'New chat';
const DELETED_SUFFIX = '.json.deleted';

// IDs are both renderer inputs and on-disk names. Keep each one a single
// portable filename component, including when scanning older conversations.
function isThreadId(id: string): boolean {
  return /^[a-zA-Z0-9_-]+$/.test(id);
}

function threadContext(operation: string): CodecContext {
  return { boundary: 'agent-thread', operation, path: '' };
}

function summaryOf(thread: AgentThread): AgentThreadSummary {
  const { id, title, createdAt, updatedAt, messageCount, provider, model } = thread;
  return { id, title, createdAt, updatedAt, messageCount, provider, model };
}

interface CacheEntry {
  /** `${mtimeMs}:${size}` of the file this summary was read from — invalidated when either changes. */
  key: string;
  summary: AgentThreadSummary;
}

/**
 * Persists agent chat threads at `<userData>/agent/threads/<threadId>.json`,
 * one JSON file per thread holding the full `AgentThread` (metadata plus
 * messages). Lives in `apps/cast/main` (not `@lumacast/protocol` or another
 * headless package) for the same reason `AgentConfigStore`
 * (`apps/cast/main/agent/agent-config-store.ts`) does: it touches Node's `fs`
 * directly. Writes are atomic (tmp file + rename), matching that store's
 * idiom.
 *
 * `list()` is expected to be called far more often than any single thread
 * changes, so thread summaries are cached in memory keyed by each file's
 * `mtimeMs:size`; a repeat `list()` call re-reads only the files that
 * changed since the last scan (including changes made outside this store).
 * A thread file that fails to parse or decode is skipped rather than thrown
 * from `list()` — it is warned about and renamed to `<id>.json.corrupt` so
 * it stays diagnosable without blocking every other thread, mirroring
 * `AgentConfigStore`'s `.bak` handling of a bad file.
 *
 * The store is synchronous, like `AgentConfigStore` — thread files are
 * small, and every operation re-reads the affected thread from disk before
 * mutating it, so there is no in-memory state to keep consistent across
 * calls beyond the `list()` summary cache.
 *
 * A deleted thread is set aside as `<id>.json.deleted` so Undo can bring it
 * back. The next launch removes what is left.
 */
export class AgentThreadStore {
  private readonly rootPath: string;
  private readonly cache = new Map<Id, CacheEntry>();

  constructor(userDataPath: string) {
    this.rootPath = path.join(userDataPath, THREADS_DIR);
    this.removeDeletedLeftovers();
  }

  list(): AgentThreadSummary[] {
    let entries: string[];
    try {
      entries = fs.readdirSync(this.rootPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new Error('Could not read the conversation list.', { cause: error });
    }

    const seenIds = new Set<string>();
    const summaries: AgentThreadSummary[] = [];

    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue;
      const id = entry.slice(0, -'.json'.length);
      if (!isThreadId(id)) continue;
      const stat = this.threadStat(id);
      if (!stat) continue;
      seenIds.add(id);
      const key = `${stat.mtimeMs}:${stat.size}`;

      const cached = this.cache.get(id);
      if (cached && cached.key === key) {
        summaries.push(cached.summary);
        continue;
      }

      const thread = this.readThreadFile(id, stat);
      if (!thread) continue;
      const summary = summaryOf(thread);
      this.cache.set(id, { key, summary });
      summaries.push(summary);
    }

    for (const cachedId of this.cache.keys()) {
      if (!seenIds.has(cachedId)) this.cache.delete(cachedId);
    }

    return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  get(id: Id): AgentThread | null {
    return this.readThreadFile(id);
  }

  create(input: AgentThreadCreateInput): AgentThread {
    const now = nowIso();
    const thread: AgentThread = {
      id: createId(),
      title: input.title?.trim() || DEFAULT_TITLE,
      createdAt: now,
      updatedAt: now,
      messageCount: 0,
      provider: input.provider,
      model: input.model,
      messages: [],
    };
    this.writeThreadFile(thread);
    return thread;
  }

  appendMessage(
    threadId: Id,
    message: Omit<AgentMessage, 'id' | 'createdAt'> & Partial<Pick<AgentMessage, 'id' | 'createdAt'>>,
  ): AgentMessage {
    const thread = this.requireThread(threadId);

    const fullMessage: AgentMessage = {
      id: message.id ?? createId(),
      role: message.role,
      parts: message.parts,
      createdAt: message.createdAt ?? nowIso(),
      usage: message.usage,
    };

    thread.messages.push(fullMessage);
    thread.messageCount = thread.messages.length;
    thread.updatedAt = nowIso();

    if (thread.title === DEFAULT_TITLE && fullMessage.role === 'user') {
      const textPart = fullMessage.parts.find((part) => part.type === 'text');
      const attachment = fullMessage.parts.find((part) => part.type === 'attachment');
      if (textPart?.type === 'text') thread.title = deriveThreadTitle(textPart.text);
      else if (attachment?.type === 'attachment') thread.title = deriveThreadTitle(attachment.name);
    }

    this.writeThreadFile(thread);
    return fullMessage;
  }

  updateMessage(threadId: Id, messageId: Id, patch: AgentMessagePatch): AgentMessage {
    const thread = this.requireThread(threadId);
    const message = thread.messages.find((candidate) => candidate.id === messageId);
    if (!message) throw new Error('Message not found');

    if (patch.parts !== undefined) message.parts = patch.parts;
    if (patch.usage !== undefined) message.usage = patch.usage;
    thread.updatedAt = nowIso();

    this.writeThreadFile(thread);
    return message;
  }

  /** Drops everything that came after one message, so its reply can be written again. */
  removeMessagesAfter(threadId: Id, messageId: Id): void {
    const thread = this.requireThread(threadId);
    const index = thread.messages.findIndex((candidate) => candidate.id === messageId);
    if (index < 0) throw new Error('Message not found');
    if (index === thread.messages.length - 1) return;
    thread.messages.length = index + 1;
    thread.messageCount = thread.messages.length;
    thread.updatedAt = nowIso();
    this.writeThreadFile(thread);
  }

  rename(threadId: Id, title: string): AgentThreadSummary {
    const thread = this.requireThread(threadId);
    thread.title = title;
    thread.updatedAt = nowIso();
    this.writeThreadFile(thread);
    return summaryOf(thread);
  }

  setThreadModel(threadId: Id, provider: AgentProviderId | null, model: string | null): AgentThreadSummary {
    const thread = this.requireThread(threadId);
    thread.provider = provider;
    thread.model = model;
    thread.updatedAt = nowIso();
    this.writeThreadFile(thread);
    return summaryOf(thread);
  }

  delete(threadId: Id): void {
    this.cache.delete(threadId);
    // On a case-insensitive volume a different ID can resolve to the same
    // file. Apply the same identity check as reads and updates before moving it.
    if (!this.readThreadFile(threadId)) return;
    try {
      fs.renameSync(this.filePath(threadId), this.deletedPath(threadId));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  /** Puts a thread deleted since launch back. */
  restore(threadId: Id): AgentThreadSummary {
    if (!this.threadStat(threadId)) {
      try {
        fs.renameSync(this.deletedPath(threadId), this.filePath(threadId));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    return summaryOf(this.requireThread(threadId));
  }

  private removeDeletedLeftovers(): void {
    try {
      for (const entry of fs.readdirSync(this.rootPath)) {
        if (entry.endsWith(DELETED_SUFFIX)) fs.unlinkSync(path.join(this.rootPath, entry));
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[AgentThreadStore] Could not remove deleted conversations:', error);
      }
    }
  }

  private requireThread(threadId: Id): AgentThread {
    const thread = this.readThreadFile(threadId);
    if (!thread) throw new Error('Thread not found');
    return thread;
  }

  private filePath(id: Id): string {
    if (!isThreadId(id)) throw new Error('Invalid thread id.');
    return path.join(this.rootPath, `${id}.json`);
  }

  private deletedPath(id: Id): string {
    return this.filePath(id).replace(/\.json$/, DELETED_SUFFIX);
  }

  private threadStat(id: Id): fs.Stats | null {
    const filePath = this.filePath(id);
    try {
      const stat = fs.lstatSync(filePath);
      return stat.isFile() ? stat : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new Error('Could not inspect the conversation.', { cause: error });
    }
  }

  /** Missing or invalid conversations return null. Storage failures can be retried. */
  private readThreadFile(id: Id, stat = this.threadStat(id)): AgentThread | null {
    if (!stat) return null;
    const filePath = this.filePath(id);
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, 'utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new Error('Could not read the conversation.', { cause: error });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch (error) {
      console.warn(`[AgentThreadStore] Thread file ${id}.json is not valid JSON, skipping:`, error);
      this.quarantine(id);
      return null;
    }

    try {
      const thread = decodeAgentThread(parsed, threadContext('load'));
      if (thread.id !== id) {
        console.warn(`[AgentThreadStore] Mismatched thread id in ${id}.json, skipping.`);
        return null;
      }
      return thread;
    } catch (error) {
      if (error instanceof CodecError) {
        console.warn(`[AgentThreadStore] Invalid thread file ${id}.json, skipping:`, error.message);
      } else {
        console.warn(`[AgentThreadStore] Invalid thread file ${id}.json, skipping:`, error);
      }
      this.quarantine(id);
      return null;
    }
  }

  /** Best-effort: preserves a bad file at `<id>.json.corrupt` so it stays inspectable after being discarded, and drops it from the summary cache. */
  private quarantine(id: Id): void {
    this.cache.delete(id);
    try {
      fs.renameSync(this.filePath(id), `${this.filePath(id)}.corrupt`);
    } catch (error) {
      console.warn(`[AgentThreadStore] Failed to quarantine corrupt thread file ${id}.json:`, error);
    }
  }

  private writeThreadFile(thread: AgentThread): void {
    fs.mkdirSync(this.rootPath, { recursive: true });
    const filePath = this.filePath(thread.id);
    const tempPath = `${filePath}.${createId()}.tmp`;
    try {
      fs.writeFileSync(tempPath, JSON.stringify(thread, null, 2), { flag: 'wx', mode: 0o600 });
      fs.renameSync(tempPath, filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        try { fs.unlinkSync(tempPath); } catch { /* Preserve the original failure. */ }
      }
      throw error;
    }
    // Force the next list() to re-stat and re-read rather than trust a cache
    // entry keyed by the pre-write mtime/size.
    this.cache.delete(thread.id);
  }
}
