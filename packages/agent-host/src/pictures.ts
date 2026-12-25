import type { AgentMessage, AgentPicture, AgentProviderId } from '@lumacast/agent-model';
import { plainText, type Id } from '@lumacast/kernel';
import type { ProviderConnections } from './provider-connections';
import type { ProviderMessage, ProviderPicture } from './providers';
import { refusesPictures } from './providers/sdk-shared';
import type { AgentThreadStore } from './thread-store';

// Pictures in a chat: which of them a model is sent, which models take none,
// and their files beside the thread.

/** The most pictures one request carries. Older ones have been looked at, and each costs as much as a page of text. */
const MAX_PICTURES = 20;

export const NO_PICTURES = 'This model can’t look at pictures. Choose another model.';
export const NOT_SEEN = '[The user was shown a picture here. You can’t look at pictures, so say so if it matters.]';
const LEFT_OUT = '[A picture that was here is no longer included.]';

/** A picture as a run holds it: still in its file, or one a tool showed just now. */
type HeldPicture = AgentPicture | ProviderPicture;
export type HeldMessage = ProviderMessage<HeldPicture>;
export type PictureReader = (picture: HeldPicture) => ProviderPicture | null;

type Model = { provider: AgentProviderId; model: string };

/** A file's name as part of a prompt: one line, and never more than a name. */
export function promptName(name: string): string {
  return plainText(name, 200).replace(/"/g, '\'');
}

/** Which picture is which, since the pictures themselves carry no names. */
export function pictureList(message: AgentMessage): string[] {
  const names = message.parts.flatMap((part) => (part.type === 'picture' ? [`"${promptName(part.name)}"${part.item ? ` (id ${part.item})` : ''}`] : []));
  return names.length > 0 ? [`Attached pictures, in order: ${names.join(', ')}`] : [];
}

export function hasPictures(messages: readonly HeldMessage[]): boolean {
  return messages.some((message) => message.role === 'user' ? message.pictures?.length : message.role === 'tool_results' && message.results.some((result) => result.pictures?.length));
}

/** Reads the latest `max` pictures, those alone, and says where one is missing. */
export function picturesToSend(messages: readonly HeldMessage[], max: number, read: PictureReader): ProviderMessage[] {
  const note = max === 0 ? NOT_SEEN : LEFT_OUT;
  let left = max;
  const sent = <T extends { content: string }>({ pictures, ...rest }: T & { pictures?: HeldPicture[] }) => {
    if (!pictures?.length) return rest;
    const kept = left > 0 ? pictures.slice(-left) : [];
    left -= kept.length;
    const found = kept.flatMap((picture) => read(picture) ?? []);
    return { ...rest, content: found.length < pictures.length ? `${rest.content}\n${note}` : rest.content, ...(found.length > 0 && { pictures: found }) };
  };
  return [...messages].reverse().map((message): ProviderMessage => {
    if (message.role === 'user') return sent(message);
    if (message.role === 'tool_results') return { ...message, results: [...message.results].reverse().map((result) => sent(result)).reverse() };
    return message;
  }).reverse();
}

export class ChatPictures {
  /** Models that refused a picture since launch, so the next one is not sent for nothing. */
  private readonly without = new Set<string>();

  constructor(
    private readonly store: Pick<AgentThreadStore, 'savePicture' | 'readPicture' | 'removePicture'>,
    private readonly connections: Pick<ProviderConnections, 'takesPictures'>,
  ) {}

  /** `true` when nothing says otherwise: most models can, and one that can't says so when it is asked. */
  async takenBy({ provider, model }: Model): Promise<boolean> {
    if (this.without.has(`${provider}/${model}`)) return false;
    return (await this.connections.takesPictures(provider, model)) !== false;
  }

  /** Whether an error means that the model takes no pictures. It is remembered. */
  refusedBy({ provider, model }: Model, message: string): boolean {
    if (!refusesPictures(message)) return false;
    this.without.add(`${provider}/${model}`);
    return true;
  }

  /** The conversation as this model can take it: its latest pictures, or a note where one was. */
  async toSend(model: Model, messages: readonly HeldMessage[], read: PictureReader): Promise<ProviderMessage[]> {
    return picturesToSend(messages, hasPictures(messages) && (await this.takenBy(model)) ? MAX_PICTURES : 0, read);
  }

  /** Reads a thread's pictures, each once however many turns a reply takes. */
  reader(threadId: Id): PictureReader {
    const seen = new Map<string, ProviderPicture | null>();
    return (picture) => {
      if ('data' in picture) return picture;
      const known = seen.get(picture.id);
      if (known !== undefined) return known;
      const found = this.store.readPicture(threadId, picture);
      seen.set(picture.id, found);
      return found;
    };
  }

  /** Puts pictures beside the thread, all of them or none. */
  save(threadId: Id, pictures: readonly ProviderPicture[]): AgentPicture[] {
    const saved: AgentPicture[] = [];
    try {
      for (const picture of pictures) saved.push(this.store.savePicture(threadId, picture));
    } catch (error) {
      this.remove(threadId, saved);
      throw error;
    }
    return saved;
  }

  remove(threadId: Id, pictures: readonly AgentPicture[]): void {
    for (const picture of pictures) this.store.removePicture(threadId, picture);
  }
}
