import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron';
import { z } from 'zod';
import type { AgentHandlers } from '@lumacast/agent-host';
import { AGENT_CHANNELS, type AgentApi } from '@lumacast/agent-model';
import type { Commands } from '@lumacast/photo-library';
import type { Assistant } from './assistant';
import { ASSISTANT_CHANNELS, IPC_CHANNELS } from './ipc-channels';

const answerSchema = z.enum(['allow-once', 'always-allow', 'deny']);
const onScreenSchema = z.object({ view: z.enum(['library', 'edit']), shoot: z.string().nullable(), photo: z.string().nullable(), selected: z.array(z.string()).max(100_000) });
const menuCoordinateSchema = z.number().finite().min(0).max(100_000);

export interface IpcRegistry {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void;
  removeHandler(channel: string): void;
  on(channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void): void;
  removeAllListeners(channel: string): void;
}

export interface FluxIpcDeps {
  ipc: IpcRegistry;
  getContents: () => WebContents | null;
  /** True only for this app's own renderer document (packaged file or loopback dev origin). */
  isTrustedUrl: (url: string) => boolean;
  commands: Pick<Commands, 'run'>;
  dialogs: {
    chooseImport(folder: boolean): Promise<string[]>;
    chooseDirectory(): Promise<string | null>;
  };
  revealExport(jobId: string): void;
  assistant: Pick<Assistant, 'handlers' | 'answer' | 'setOnScreen' | 'dropped'>;
  /** Pops up the application menu at a point given in CSS pixels. */
  showApplicationMenu(x: number, y: number): Promise<void>;
  /** Whether the library came from a backup at this start. True once. */
  takeRecoveryNotice(): boolean;
  revealDamagedLibrary(): void;
}

/**
 * Every channel is reachable only from this app's own window, its main frame,
 * and while that shows the trusted page. A devtools extension, an embedded
 * frame, or a navigated-away page cannot invoke them.
 */
export function isTrustedInvocation(
  event: Pick<IpcMainInvokeEvent | IpcMainEvent, 'sender' | 'senderFrame'>,
  contents: WebContents | null,
  isTrustedUrl: (url: string) => boolean,
): boolean {
  const frame = event.senderFrame;
  return !!contents && event.sender === contents && !!frame && frame === contents.mainFrame && isTrustedUrl(frame.url);
}

export function registerFluxIpc(deps: FluxIpcDeps): () => void {
  const handlers: Record<string, (...args: unknown[]) => unknown> = {
    [IPC_CHANNELS.command]: (name, args) => deps.commands.run(z.string().parse(name), args),
    [IPC_CHANNELS.chooseImport]: (folder = false) => deps.dialogs.chooseImport(z.boolean().parse(folder)),
    [IPC_CHANNELS.chooseDirectory]: () => deps.dialogs.chooseDirectory(),
    [IPC_CHANNELS.revealExport]: (jobId) => deps.revealExport(z.string().parse(jobId)),
    [ASSISTANT_CHANNELS.answer]: (requestId, answer) => deps.assistant.answer(z.string().parse(requestId), answerSchema.parse(answer)),
    [ASSISTANT_CHANNELS.onScreen]: (onScreen) => deps.assistant.setOnScreen(onScreenSchema.parse(onScreen)),
    [IPC_CHANNELS.recoveryNotice]: () => deps.takeRecoveryNotice(),
    [IPC_CHANNELS.revealDamagedLibrary]: () => deps.revealDamagedLibrary(),
    [IPC_CHANNELS.showApplicationMenu]: (x, y) => deps.showApplicationMenu(menuCoordinateSchema.parse(x), menuCoordinateSchema.parse(y)),
  };
  const trusted = (event: IpcMainInvokeEvent | IpcMainEvent) => isTrustedInvocation(event, deps.getContents(), deps.isTrustedUrl);
  const handle = (channel: string, run: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) =>
    deps.ipc.handle(channel, async (event, ...args) => {
      if (!trusted(event)) throw new Error('Invalid IPC sender');
      return run(event, ...args);
    });
  for (const [channel, run] of Object.entries(handlers)) handle(channel, (_event, ...args) => run(...args));
  // The chat's own calls check their arguments themselves.
  for (const [method, run] of Object.entries(deps.assistant.handlers) as [keyof AgentApi, AgentHandlers[keyof AgentApi]][])
    handle(AGENT_CHANNELS[method], run as (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown);
  deps.ipc.on(ASSISTANT_CHANNELS.dropped, (event, path) => { if (trusted(event) && typeof path === 'string') deps.assistant.dropped(path); });
  return () => {
    for (const channel of [...Object.keys(handlers), ...Object.values(AGENT_CHANNELS)]) deps.ipc.removeHandler(channel);
    deps.ipc.removeAllListeners(ASSISTANT_CHANNELS.dropped);
  };
}
