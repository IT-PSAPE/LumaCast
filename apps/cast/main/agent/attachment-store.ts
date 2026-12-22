import path from 'node:path';
import { createId } from '@lumacast/kernel';
import type { AgentAttachFilesResult, AgentMessagePart } from '@lumacast/protocol';
import { DocumentExtractionError, extractDocumentText } from './document-extraction';

type AttachmentPart = Extract<AgentMessagePart, { type: 'attachment' }>;

/** Files read but not sent yet. The oldest go first: nothing tells main when a draft is abandoned. */
const MAX_HELD = 20;
const MAX_AT_ONCE = 10;

const UNSUPPORTED = 'LumaCast can’t read this type of file. Use PDF, Word, text, Markdown, CSV or JSON.';

function failureMessage(error: unknown): string {
  if (!(error instanceof DocumentExtractionError)) return 'LumaCast couldn’t read this file.';
  switch (error.code) {
    case 'unsupported':
      return UNSUPPORTED;
    case 'too-large':
      return 'This file is larger than 50 MB.';
    case 'unreadable':
      return 'LumaCast couldn’t open this file. Check that it still exists and that you can open it.';
    case 'parse-failed':
      return 'LumaCast couldn’t read this file. It may be damaged or protected with a password.';
  }
}

/**
 * The text of files a person has attached to a message they have not sent.
 * The renderer holds only an id and a name, so a long document crosses into
 * it once at most: as part of the saved message.
 */
export class AgentAttachmentStore {
  private readonly held = new Map<string, AttachmentPart>();

  /** Reads files the person chose. One that can't be read never stops the others. */
  async attach(filePaths: readonly string[]): Promise<AgentAttachFilesResult> {
    const result: AgentAttachFilesResult = { attachments: [], failed: [] };
    for (const [index, filePath] of filePaths.entries()) {
      const name = path.basename(filePath);
      if (index >= MAX_AT_ONCE) {
        result.failed.push({ name, message: `Attach up to ${MAX_AT_ONCE} files at a time.` });
        continue;
      }
      try {
        const { text, truncated } = await extractDocumentText(filePath);
        if (text.trim().length === 0) {
          result.failed.push({ name, message: 'There’s no text in this file. Scanned pages can’t be read.' });
          continue;
        }
        const id = createId();
        this.held.set(id, { type: 'attachment', name, text, truncated });
        result.attachments.push({ id, name });
      } catch (error) {
        result.failed.push({ name, message: failureMessage(error) });
      }
    }
    for (const id of this.held.keys()) {
      if (this.held.size <= MAX_HELD) break;
      this.held.delete(id);
    }
    return result;
  }

  /** The parts for these ids, still held. Throws if any is gone, so a message is never sent without its file. */
  get(ids: readonly string[]): AttachmentPart[] {
    return ids.map((id) => {
      const part = this.held.get(id);
      if (!part) throw new Error('An attached file is no longer available. Remove it and attach it again.');
      return part;
    });
  }

  discard(ids: readonly string[]): void {
    for (const id of ids) this.held.delete(id);
  }
}
