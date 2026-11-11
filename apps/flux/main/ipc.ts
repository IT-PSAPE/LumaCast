import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { z } from 'zod';
import { neutralRecipe } from '@lumacast/photo-model';
import { LatestPreview, type Commands } from '@lumacast/photo-library';
import type { AgentSettings } from '@lumacast/photo-model';
import { IPC_CHANNELS } from './ipc-channels';
import { previewUrl } from './lumaflux-protocol';
import type { PreviewStore } from './preview-store';

/** Largest edge a 1:1 preview may render; bounds main and renderer memory. */
export const MAX_PREVIEW_DIMENSION = 8192;

export interface IpcRegistry {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void;
  removeHandler(channel: string): void;
}

export interface FluxIpcDeps {
  ipc: IpcRegistry;
  getContents: () => WebContents | null;
  /** True only for this app's own renderer document (packaged file or loopback dev origin). */
  isTrustedUrl: (url: string) => boolean;
  commands: Pick<Commands, 'run' | 'preview'>;
  previews: PreviewStore;
  dialogs: {
    chooseImport(folder: boolean): Promise<string[]>;
    chooseDirectory(): Promise<string | null>;
    chooseRelink(): Promise<string | null>;
  };
  agent: {
    state(): AgentSettings;
    configure(roots: string[]): Promise<AgentSettings>;
  };
  /** One-shot: the restored-from-backup notice, or null. */
  recovery?: { take(): { damagedPath: string } | null };
  onPreviewFailure?: (id: string) => void;
}

/**
 * Every privileged channel is reachable only from this app's own window, its
 * main frame, and a frame that is currently showing the trusted renderer URL.
 * A devtools extension, an embedded frame, or a navigated-away page cannot
 * invoke them.
 */
export function isTrustedInvocation(
  event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
  contents: WebContents | null,
  isTrustedUrl: (url: string) => boolean,
): boolean {
  const frame = event.senderFrame;
  return (
    !!contents &&
    event.sender === contents &&
    !!frame &&
    frame === contents.mainFrame &&
    isTrustedUrl(frame.url)
  );
}

const neutralKey = JSON.stringify(neutralRecipe());

export function registerFluxIpc(deps: FluxIpcDeps): () => void {
  const channels: string[] = [];
  const handle = (name: string, fn: (...args: unknown[]) => unknown) => {
    channels.push(name);
    deps.ipc.handle(name, async (event, ...args) => {
      if (!isTrustedInvocation(event, deps.getContents(), deps.isTrustedUrl)) {
        throw new Error('Invalid IPC sender');
      }
      return fn(...args);
    });
  };

  handle(IPC_CHANNELS.command, (name, args) => deps.commands.run(z.string().parse(name), args));

  // Coalesce previews so dragging a slider renders the latest recipe only. The
  // rendered bytes stay in main; the renderer receives a short-lived URL.
  const previewQueue = new LatestPreview(
    async ({ id, recipe, maxDimension }: { id: string; recipe: unknown; maxDimension: number }) => {
      try {
        const bytes = await deps.commands.preview(id, recipe, maxDimension);
        // The unedited original (Compare) keeps a slot so slider churn cannot evict it.
        const slot = JSON.stringify(recipe) === neutralKey ? `original:${id}:${maxDimension}` : undefined;
        return previewUrl(deps.previews.put(bytes, slot));
      } catch (error) {
        deps.onPreviewFailure?.(id);
        throw error;
      }
    },
  );
  handle(IPC_CHANNELS.preview, (id, recipe, maxDimension) =>
    previewQueue.request({
      id: z.string().parse(id),
      recipe,
      maxDimension: Math.min(
        MAX_PREVIEW_DIMENSION,
        z.number().int().min(64).optional().parse(maxDimension) ?? 1600,
      ),
    }),
  );

  handle(IPC_CHANNELS.chooseImport, (folder = false) => deps.dialogs.chooseImport(z.boolean().parse(folder)));
  handle(IPC_CHANNELS.chooseDirectory, () => deps.dialogs.chooseDirectory());
  handle(IPC_CHANNELS.chooseRelink, () => deps.dialogs.chooseRelink());
  handle(IPC_CHANNELS.recoveryNotice, () => deps.recovery?.take() ?? null);
  handle(IPC_CHANNELS.agentSettings, () => deps.agent.state());
  handle(IPC_CHANNELS.updateAgentSettings, (enabled, roots) => {
    // The IPC signature is retained for older clients; access is always
    // enabled, so `enabled` is validated and otherwise ignored.
    z.boolean().parse(enabled);
    return deps.agent.configure(z.array(z.string()).max(50).parse(roots));
  });

  return () => {
    for (const channel of channels) deps.ipc.removeHandler(channel);
  };
}
