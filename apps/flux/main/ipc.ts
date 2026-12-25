import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { z } from 'zod';
import type { AgentSettings } from '@lumacast/photo-model';
import type { Commands } from '@lumacast/photo-library';
import { IPC_CHANNELS } from './ipc-channels';

const menuCoordinateSchema = z.number().finite().min(0).max(100_000);

export interface IpcRegistry {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void;
  removeHandler(channel: string): void;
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
  agent: {
    state(): AgentSettings;
    update(enabled: boolean, roots: string[]): Promise<AgentSettings>;
  };
  /** Pops up the application menu at a point given in CSS pixels. */
  showApplicationMenu(x: number, y: number): Promise<void>;
  /** The restored-from-backup notice, once, or null. */
  takeRecoveryNotice(): { damagedPath: string } | null;
}

/**
 * Every channel is reachable only from this app's own window, its main frame,
 * and while that shows the trusted page. A devtools extension, an embedded
 * frame, or a navigated-away page cannot invoke them.
 */
export function isTrustedInvocation(
  event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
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
    [IPC_CHANNELS.agentSettings]: () => deps.agent.state(),
    [IPC_CHANNELS.updateAgentSettings]: (enabled, roots) =>
      deps.agent.update(z.boolean().parse(enabled), z.array(z.string()).max(50).parse(roots)),
    [IPC_CHANNELS.recoveryNotice]: () => deps.takeRecoveryNotice(),
    [IPC_CHANNELS.showApplicationMenu]: (x, y) => deps.showApplicationMenu(menuCoordinateSchema.parse(x), menuCoordinateSchema.parse(y)),
  };
  for (const [channel, run] of Object.entries(handlers))
    deps.ipc.handle(channel, async (event, ...args) => {
      if (!isTrustedInvocation(event, deps.getContents(), deps.isTrustedUrl)) throw new Error('Invalid IPC sender');
      return run(...args);
    });
  return () => {
    for (const channel of Object.keys(handlers)) deps.ipc.removeHandler(channel);
  };
}
