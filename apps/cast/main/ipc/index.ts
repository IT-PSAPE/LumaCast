import { maskManagedMediaResult } from '../media-capability';
import { MediaDerivativeService } from '../media-derivatives';
import { MediaLibraryService } from '../media-library';
import { type PersistenceServiceLike } from '../persistence/persistence-service-proxy';
import { assertTrustedIpcSender } from '../security';
import { createAgentHandlers } from './agent';
import { type IpcContext, type IpcOptions } from './context';
import { createAutomationHandlers } from './automation';
import { createContentHandlers } from './content';
import { createMediaHandlers } from './media';
import { createNdiHandlers, registerNdiChannels } from './ndi';
import { createProjectHandlers } from './project';
import { createShellHandlers } from './shell';
import { registerRendererBridgeChannels } from './renderer-bridge';
import { workbenchReloadHandlers } from '../stream/workbench-reload';
import { createPathGrantRegistry } from '../path-grants';
import { createRecoveryStateStore } from '../recovery-state';
import { type RpcHandlerMap, registerRpcHandlers } from './rpc';
import { type NdiServiceLike } from '@lumacast/engine';
import { type AppSnapshot, MEDIA_DERIVATIVE_EVENTS, MEDIA_LIBRARY_EVENTS, PERSISTENCE_CHANNELS, PERSISTENCE_EVENTS, type PersistenceProgress } from '@lumacast/protocol';
import { BrowserWindow, type IpcMainInvokeEvent, app, dialog, ipcMain } from 'electron';

export { getAgentActionBroker, getAgentMcpService, getAgentRuntime, setAgentMcpService } from './agent-state';

const SNAPSHOT_HEARTBEAT_INTERVAL_MS = 5_000;

let disposeAgent: (() => Promise<void>) | null = null;

/**
 * Stops producers of new writes (agent runs, MCP host). Called from the
 * `before-quit` path before persistence is drained and destroyed.
 */
export async function disposeIpcHandlers(): Promise<void> {
  const dispose = disposeAgent;
  disposeAgent = null;
  await dispose?.();
}

export const registerIpcHandlers = (
  repository: PersistenceServiceLike,
  ndiService: NdiServiceLike,
  getMainWindow: () => BrowserWindow | null,
  options: IpcOptions = {},
): void => {
  const mediaLibrary = new MediaLibraryService(app.getPath('userData'));
  const repo = mediaLibrary.coordinateRepository(repository);
  const mediaDerivatives = new MediaDerivativeService(repo, app.getPath('userData'));

  function reportPersistenceProgress(progress: PersistenceProgress): void {
    try {
      options.onPersistenceProgress?.(progress);
    } catch {
      // Progress is observational and cannot alter validation or restore.
    }
  }

  async function getSnapshotWithHeartbeat(): Promise<AppSnapshot> {
    const heartbeat: PersistenceProgress = {
      operation: 'getSnapshot',
      phase: 'running',
      completed: 0,
      total: 1,
    };
    reportPersistenceProgress(heartbeat);
    const interval = setInterval(() => {
      reportPersistenceProgress(heartbeat);
    }, SNAPSHOT_HEARTBEAT_INTERVAL_MS);
    try {
      const snapshot = await repo.getSnapshot();
      reportPersistenceProgress({
        operation: 'getSnapshot',
        phase: 'complete',
        completed: 1,
        total: 1,
      });
      return snapshot;
    } finally {
      clearInterval(interval);
    }
  }

  function getDialogWindow(event: IpcMainInvokeEvent): BrowserWindow | null {
    return BrowserWindow.fromWebContents(event.sender) ?? getMainWindow();
  }

  /** Strips filesystem-unsafe characters from a user/content-supplied name for use as a save-dialog default path. */
  function sanitizeSuggestedFileBaseName(name: string, fallback: string): string {
    const sanitized = name.replace(/[<>:"/\\|?*\u0000-\u001F]+/g, ' ').replace(/\s+/g, ' ').trim();
    return sanitized || fallback;
  }

  function sanitizeSuggestedBundleName(name: string): string {
    return sanitizeSuggestedFileBaseName(name, 'cast-deck');
  }

  function ensureFileExtension(filePath: string, extension: string): string {
    const suffix = `.${extension}`;
    return filePath.toLowerCase().endsWith(suffix.toLowerCase()) ? filePath : `${filePath}${suffix}`;
  }

  function ensureBundleExtension(filePath: string): string {
    return ensureFileExtension(filePath, 'cst');
  }

  function showSaveDialogForEvent(event: IpcMainInvokeEvent, options: Electron.SaveDialogOptions) {
    const browserWindow = getDialogWindow(event);
    return browserWindow ? dialog.showSaveDialog(browserWindow, options) : dialog.showSaveDialog(options);
  }

  function showOpenDialogForEvent(event: IpcMainInvokeEvent, options: Electron.OpenDialogOptions) {
    const browserWindow = getDialogWindow(event);
    return browserWindow ? dialog.showOpenDialog(browserWindow, options) : dialog.showOpenDialog(options);
  }

  const pathGrants = options.pathGrants ?? createPathGrantRegistry();
  const ctx: IpcContext = {
    repo, ndiService, mediaLibrary, mediaDerivatives, options, getMainWindow, pathGrants,
    reportPersistenceProgress, getSnapshotWithHeartbeat, getDialogWindow,
    sanitizeSuggestedFileBaseName, sanitizeSuggestedBundleName, ensureFileExtension, ensureBundleExtension,
    showSaveDialogForEvent, showOpenDialogForEvent,
  };
  registerNdiChannels(ctx);
  registerRendererBridgeChannels({
    pathGrants,
    recoveryState: options.recoveryState ?? createRecoveryStateStore(),
    reloadRenderer: () => {
      const window = getMainWindow();
      if (window && !window.isDestroyed()) return workbenchReloadHandlers.get(window)?.();
    },
  });

  mediaDerivatives.onProgress((progress) => {
    const window = getMainWindow();
    if (!window || window.isDestroyed()) return;
    window.webContents.send(
      MEDIA_DERIVATIVE_EVENTS.progress,
      maskManagedMediaResult(mediaDerivatives.attachToResult(progress)),
    );
  });
  // `registerIpcHandlers` is never handed a process-wide "is the app
  // quitting" flag (apps/cast/main/index.ts's `isShuttingDown` is local to that
  // module) — the main window being gone is an equally good signal that the
  // background adoption pass below should stop: there is no renderer left to
  // report progress to, and no reason to keep copying bytes past that point.
  function isMainWindowGone(): boolean {
    const window = getMainWindow();
    return !window || window.isDestroyed();
  }

  let mediaLibraryAdoptionStarted = false;

  ipcMain.on(PERSISTENCE_CHANNELS.subscribe, (event) => {
    try {
      assertTrustedIpcSender(event);
      const latest = options.getLatestPersistenceProgress?.();
      if (latest && !event.sender.isDestroyed()) {
        event.sender.send(PERSISTENCE_EVENTS.progress, latest);
      }

      // Triggered from here, not at registration: this channel fires when
      // the renderer mounts its subscription, which is exactly when a window
      // exists to send patches to and a snapshot is being kept in sync to
      // receive them. Guarded to run at most once per process — a second
      // window subscribing (or a second subscribe call) must not restart it.
      if (!mediaLibraryAdoptionStarted) {
        mediaLibraryAdoptionStarted = true;
        void (async () => {
          try {
            await mediaLibrary.adoptExistingAssets(repo, {
              onProgress: (progress) => {
                const window = getMainWindow();
                if (!window || window.isDestroyed()) return;
                window.webContents.send(MEDIA_LIBRARY_EVENTS.progress, maskManagedMediaResult(progress));
              },
              isCancelled: isMainWindowGone,
            });
          } catch (error) {
            // A failed adoption pass must never take down the app; the assets
            // it would have adopted simply stay on their original paths.
            console.error('[MediaLibrary] Background adoption pass failed', error);
          }

          // Legacy projects and cleared caches have no derivative manifest.
          // Queue every current asset after adoption so any repointed source
          // is fingerprinted at its final managed-library location. The
          // derivative service deduplicates work and admits at most three
          // background jobs at a time.
          if (isMainWindowGone()) return;
          try {
            const snapshot = await repo.getSnapshot();
            mediaDerivatives.scheduleBatch(snapshot.mediaAssets.map((asset) => asset.id));
          } catch (error) {
            console.error('[MediaDerivatives] Background startup backfill failed', error);
          }
        })();
      }
    } catch (error) {
      console.error(`[IPC ${PERSISTENCE_CHANNELS.subscribe}]`, error);
    }
  });

  // Every non-frame operation is authored here, once, as a single object
  // literal typed against `RpcHandlerMap` (see the type above `safeHandle`).
  // That assignment is where the compile-time completeness guarantee lives:
  // remove an entry, misspell one, or add one that isn't in the canonical

  const agent = createAgentHandlers(ctx);
  disposeAgent = agent.dispose;
  // Every operation is authored in exactly one domain module. Assigning the
  // merged object to `RpcHandlerMap` is where the compile-time completeness
  // guarantee lives: a missing, misspelled or unknown operation fails `tsc`.
  const rpcHandlers: RpcHandlerMap = {
    ...createShellHandlers(ctx),
    ...createProjectHandlers(ctx),
    ...createAutomationHandlers(ctx),
    ...createContentHandlers(ctx),
    ...createMediaHandlers(ctx),
    ...createNdiHandlers(ctx),
    ...agent.handlers,
  };
  registerRpcHandlers(rpcHandlers, pathGrants, (result) => mediaDerivatives.attachToResult(result));
};
