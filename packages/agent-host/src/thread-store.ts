import fs from 'node:fs';
import path from 'node:path';
import { CodecError, createId, nowIso, type CodecContext, type Id } from '@lumacast/kernel';
import type {
  AgentMessage,
  AgentMessagePatch,
  AgentPicture,
  AgentPictureType,
  AgentProviderId,
  AgentThread,
  AgentThreadCreateInput,
  AgentThreadSummary,
} from '@lumacast/agent-model';
import { decodeAgentThread, deriveThreadTitle } from '@lumacast/agent-model';
import type { ProviderPicture } from './providers';

const THREADS_DIR = path.join('agent', 'threads');
const DEFAULT_TITLE = 'New chat';
const DELETED_SUFFIX = '.json.deleted';
const PICTURES_SUFFIX = '.pictures';
const PICTURE_EXTENSIONS: Readonly<Record<AgentPictureType, string>> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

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

function picturesOf(thread: AgentThread): AgentPicture[] {
  return thread.messages.flatMap((message) => message.parts.flatMap((part) =>
    part.type === 'picture' ? [part.picture] : part.type === 'tool_call' ? part.pictures ?? [] : []));
}

function pictureFile({ id, mimeType }: AgentPicture): string {
  return `${id}${PICTURE_EXTENSIONS[mimeType]}`;
}

interface CacheEntry {
  /** `${mtimeMs}:${size}` of the file this summary was read from — invalidated when either changes. */
  key: string;
  summary: AgentThreadSummary;
}

/**
 * Persists agent chat threads at `<userData>/agent/threads/<threadId>.json`,
 * one JSON file per thread holding the full `AgentThread` (metadata plus
 * messages). Writes are atomic (tmp file + rename), like `AgentConfigStore`'s.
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
 *
 * Pictures are files of their own in `<id>.pictures/`, so a thread stays small
 * to read. The folder stays put while a deleted thread can come back, and goes
 * with it at the next launch.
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
      const attachment = fullMessage.parts.find((part) => part.type === 'attachment' || part.type === 'picture');
      if (textPart?.type === 'text') thread.title = deriveThreadTitle(textPart.text);
      else if (attachment?.type === 'attachment' || attachment?.type === 'picture') thread.title = deriveThreadTitle(attachment.name);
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
    this.removeUnusedPictures(thread);
  }

  /** Writes a picture beside the thread, for a part to refer to. */
  savePicture(threadId: Id, { mimeType, data }: ProviderPicture): AgentPicture {
    const picture: AgentPicture = { id: createId(), mimeType };
    const directory = this.picturesPath(threadId);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    try {
      fs.writeFileSync(path.join(directory, pictureFile(picture)), Buffer.from(data, 'base64'), { flag: 'wx', mode: 0o600 });
    } catch (error) {
      this.removePicture(threadId, picture);
      throw error;
    }
    return picture;
  }

  /** Removes a picture no part refers to. */
  removePicture(threadId: Id, picture: AgentPicture): void {
    if (!isThreadId(picture.id)) return;
    try {
      fs.rmSync(path.join(this.picturesPath(threadId), pictureFile(picture)), { force: true });
    } catch (error) {
      console.warn('[AgentThreadStore] Could not remove a picture:', error);
    }
  }

  /** A picture's bytes, or `null` when its file is gone. */
  readPicture(threadId: Id, picture: AgentPicture): ProviderPicture | null {
    if (!isThreadId(picture.id)) return null;
    try {
      return { mimeType: picture.mimeType, data: fs.readFileSync(path.join(this.picturesPath(threadId), pictureFile(picture))).toString('base64') };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[AgentThreadStore] Could not read a picture:', error);
      return null;
    }
  }

  /** The same, for a picture named only by its id. */
  findPicture(threadId: Id, pictureId: string): ProviderPicture | null {
    const thread = this.get(threadId);
    const picture = thread && picturesOf(thread).find((candidate) => candidate.id === pictureId);
    return picture ? this.readPicture(threadId, picture) : null;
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

  private removeUnusedPictures(thread: AgentThread): void {
    const used = new Set(picturesOf(thread).map(pictureFile));
    try {
      const directory = this.picturesPath(thread.id);
      for (const entry of fs.readdirSync(directory)) {
        if (!used.has(entry)) fs.unlinkSync(path.join(directory, entry));
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[AgentThreadStore] Could not remove unused pictures:', error);
    }
  }

  private removeDeletedLeftovers(): void {
    try {
      for (const entry of fs.readdirSync(this.rootPath)) {
        if (!entry.endsWith(DELETED_SUFFIX)) continue;
        fs.unlinkSync(path.join(this.rootPath, entry));
        const id = entry.slice(0, -DELETED_SUFFIX.length);
        if (isThreadId(id)) fs.rmSync(this.picturesPath(id), { recursive: true, force: true });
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

  private picturesPath(id: Id): string {
    return this.filePath(id).replace(/\.json$/, PICTURES_SUFFIX);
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
