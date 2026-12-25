import path from 'node:path';
import { createId } from '@lumacast/kernel';
import type { AgentAttachFilesResult, AgentAttachment, AgentMessagePart } from '@lumacast/agent-model';
import { DocumentExtractionError, extractDocumentText } from './document-extraction';
import type { ProviderPicture } from './providers';
import { pictureUrl } from './providers/sdk-shared';

type AttachmentPart = Extract<AgentMessagePart, { type: 'attachment' }>;

/** Whatever a message can carry besides text; a picture still with its bytes, until there is a thread to put them in. */
export type HeldAttachment = AttachmentPart | { type: 'picture'; name: string; item?: string; data: ProviderPicture };

/** How an app reads pictures. It makes them small enough to send. */
export interface AgentPictureSource {
  /** What a picture's file name can end with, without the dot. */
  extensions: readonly string[];
  readFile(path: string): Promise<ProviderPicture>;
  /** Something open in the app, by the app's own id. */
  readItem(id: string): Promise<{ name: string; data: ProviderPicture }>;
}

/** Files read but not sent yet. The oldest go first: nothing tells main when a draft is abandoned. */
const MAX_HELD = 20;
const MAX_AT_ONCE = 10;

/** Providers refuse larger ones. What an app hands over is far smaller; this is a guard, not a size to aim for. */
const MAX_PICTURE_CHARS = 5_000_000;

/**
 * The text of files a person has attached to a message they have not sent.
 * The renderer holds only an id and a name, so a long document crosses into
 * it once at most: as part of the saved message.
 */
export class AgentAttachmentStore {
  private readonly held = new Map<string, HeldAttachment>();

  constructor(private readonly appName: string, private readonly pictures?: AgentPictureSource) {}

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
        if (this.pictures && this.isPicture(filePath)) {
          result.attachments.push(this.hold({ type: 'picture', name, data: checked(await this.pictures.readFile(filePath)) }));
          continue;
        }
        const { text, truncated } = await extractDocumentText(filePath);
        if (text.trim().length === 0) {
          result.failed.push({ name, message: 'There’s no text in this file. Scanned pages can’t be read.' });
          continue;
        }
        result.attachments.push(this.hold({ type: 'attachment', name, text, truncated }));
      } catch (error) {
        result.failed.push({ name, message: this.failureMessage(error) });
      }
    }
    return result;
  }

  /** Attaches pictures of things open in the app. */
  async attachItems(ids: readonly string[]): Promise<AgentAttachFilesResult> {
    const { pictures } = this;
    if (!pictures) throw new Error('This app has no pictures to attach.');
    const result: AgentAttachFilesResult = { attachments: [], failed: [] };
    for (const [index, item] of ids.entries()) {
      if (index >= MAX_AT_ONCE) {
        result.failed.push({ name: `${ids.length - index} more`, message: `Attach up to ${MAX_AT_ONCE} pictures at a time.` });
        break;
      }
      try {
        const { name, data } = await pictures.readItem(item);
        result.attachments.push(this.hold({ type: 'picture', name, item, data: checked(data) }));
      } catch (error) {
        result.failed.push({ name: 'Picture', message: this.failureMessage(error) });
      }
    }
    return result;
  }

  /** The parts for these ids, still held. Throws if any is gone, so a message is never sent without its file. */
  get(ids: readonly string[]): HeldAttachment[] {
    return ids.map((id) => {
      const part = this.held.get(id);
      if (!part) throw new Error('An attached file is no longer available. Remove it and attach it again.');
      return part;
    });
  }

  discard(ids: readonly string[]): void {
    for (const id of ids) this.held.delete(id);
  }

  private hold(attachment: HeldAttachment): AgentAttachment {
    const id = createId();
    this.held.set(id, attachment);
    for (const oldest of this.held.keys()) {
      if (this.held.size <= MAX_HELD) break;
      this.held.delete(oldest);
    }
    return { id, name: attachment.name, ...(attachment.type === 'picture' ? { picture: pictureUrl(attachment.data) } : {}) };
  }

  private isPicture(filePath: string): boolean {
    return this.pictures?.extensions.includes(path.extname(filePath).slice(1).toLowerCase()) ?? false;
  }

  private failureMessage(error: unknown): string {
    if (!(error instanceof DocumentExtractionError)) return `${this.appName} couldn’t read this file.`;
    switch (error.code) {
      case 'unsupported':
        return `${this.appName} can’t read this type of file. Use ${this.pictures ? 'a picture, ' : ''}PDF, Word, text, Markdown, CSV or JSON.`;
      case 'too-large':
        return 'This file is larger than 50 MB.';
      case 'unreadable':
        return `${this.appName} couldn’t open this file. Check that it still exists and that you can open it.`;
      case 'parse-failed':
        return `${this.appName} couldn’t read this file. It may be damaged or protected with a password.`;
    }
  }
}

function checked(picture: ProviderPicture): ProviderPicture {
  if (picture.data.length > MAX_PICTURE_CHARS) throw new Error('The picture is too large to send.');
  return picture;
}
