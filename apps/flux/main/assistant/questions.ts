import type { AgentPermissionAnswer, AgentPermissionPrompt } from '@lumacast/agent-model';
import { createId } from '@lumacast/kernel';
import type { WebContents } from 'electron';
import { ASSISTANT_CHANNELS } from '../ipc-channels';

type Answer = AgentPermissionAnswer | 'cancelled' | 'no-window';

/** Questions the chat's tools put to the person in the window. */
export class Questions {
  private readonly waiting = new Map<string, (answer: Answer) => void>();
  private readonly watched = new WeakSet<WebContents>();

  constructor(private readonly contents: () => WebContents | null) {}

  ask(prompt: Omit<AgentPermissionPrompt, 'requestId'>, signal: AbortSignal): Promise<Answer> {
    const contents = this.contents();
    if (signal.aborted) return Promise.resolve('cancelled');
    if (!contents) return Promise.resolve('no-window');
    this.watch(contents);
    const requestId = createId();
    return new Promise((resolve) => {
      const settle = (answer: Answer) => {
        if (!this.waiting.delete(requestId)) return;
        signal.removeEventListener('abort', cancel);
        resolve(answer);
      };
      const cancel = () => {
        settle('cancelled');
        if (!contents.isDestroyed()) contents.send(ASSISTANT_CHANNELS.askCancelled, requestId);
      };
      this.waiting.set(requestId, settle);
      signal.addEventListener('abort', cancel, { once: true });
      contents.send(ASSISTANT_CHANNELS.ask, { ...prompt, requestId } satisfies AgentPermissionPrompt);
    });
  }

  answer(requestId: string, answer: AgentPermissionAnswer): void {
    this.waiting.get(requestId)?.(answer);
  }

  /** A page that reloads or goes away takes its questions with it. */
  private watch(contents: WebContents) {
    if (this.watched.has(contents)) return;
    this.watched.add(contents);
    const drop = () => { for (const settle of [...this.waiting.values()]) settle('no-window'); };
    contents.on('did-navigate', drop);
    contents.on('render-process-gone', drop);
    contents.once('destroyed', drop);
  }
}
