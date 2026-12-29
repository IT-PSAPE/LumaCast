// The suite-manager IPC surface. `createIpcHandlers` is a pure function
// (manager, self-updater, and shell effects are all injected) so its
// argument validation and delegation can be unit-tested without Electron;
// `registerIpc` is the thin binding that wires it to real `ipcMain`, real
// `shell` effects, and this window's push channels — mirroring
// apps/flux/main/index.ts's sender-validated `ipcMain.handle` wrapper.
import { app, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { createSystemFiguresReader, popupApplicationMenu } from '@lumacast/desktop';
import { z } from 'zod';
import { isSuiteAppId, type AppRelease, type SuiteAppId } from '@lumacast/suite';
import type {
  CloudSettings,
  CloudSettingsPatch,
  OperationSnapshot,
  SelfUpdateState,
  SuiteOverview,
  SystemFigures,
  UninstallOptions,
} from '../shared/desktop-api';
import {
  IPC_CHANNELS,
  INVOKED_CHANNELS,
  OPERATION_CHANGE_CHANNEL,
  OVERVIEW_CHANGE_CHANNEL,
  type IpcChannel,
} from './ipc-channels';
import { describeError, type AppLog } from './app-log';
import { isApprovedExternalUrl } from './navigation-policy';

// Handlers depend only on the methods they call.
export interface IpcSuiteManager {
  overview(): SuiteOverview;
  refresh(): Promise<SuiteOverview>;
  releases(app: SuiteAppId): AppRelease[];
  grant(app: SuiteAppId): Promise<CloudSettings>;
  revoke(app: SuiteAppId): Promise<CloudSettings>;
  updateSettings(patch: CloudSettingsPatch): Promise<CloudSettings>;
  install(app: SuiteAppId, version?: string): Promise<OperationSnapshot>;
  uninstall(app: SuiteAppId, options?: UninstallOptions): Promise<OperationSnapshot>;
  cancel(operationId: string): Promise<void>;
  operations(): OperationSnapshot[];
  open(app: SuiteAppId): Promise<void>;
  reveal(app: SuiteAppId): string;
  releaseNotesUrl(app: SuiteAppId, version: string): string;
  on(event: 'overview-change', listener: (overview: SuiteOverview) => void): unknown;
  on(event: 'operation-change', listener: (operation: OperationSnapshot) => void): unknown;
}

export interface IpcSelfUpdater {
  state(): SelfUpdateState;
  check(): Promise<SelfUpdateState>;
  download(): Promise<void>;
  installAndRestart(): Promise<void>;
  on(event: 'change', listener: (state: SelfUpdateState) => void): unknown;
}

export interface IpcEffects {
  showItemInFolder: (path: string) => void;
  openExternal: (url: string) => Promise<void>;
  openLogs: () => Promise<void>;
  readSystemFigures: () => Promise<SystemFigures>;
  /** Pops up the application menu at a point given in CSS pixels. */
  showApplicationMenu: (x: number, y: number) => Promise<void>;
}

export type IpcHandlerMap = Record<IpcChannel, (...args: unknown[]) => unknown>;

function parseAppId(value: unknown): SuiteAppId {
  const candidate = z.string().parse(value);
  if (!isSuiteAppId(candidate)) {
    throw new Error(`Unknown suite app id: ${candidate}`);
  }
  return candidate;
}

// electron-builder release tags and version strings are short; 64 is a
// generous bound that still rejects an absurd or malicious payload.
const versionStringSchema = z.string().min(1).max(64);
const operationIdSchema = z.string().min(1).max(128);
const menuCoordinateSchema = z.number().finite().min(0).max(100_000);

const settingsPatchSchema = z.object({
  installScope: z.enum(['user', 'system']).optional(),
  checkOnLaunch: z.boolean().optional(),
  checkInBackground: z.boolean().optional(),
});

const uninstallOptionsSchema = z.object({
  removeUserData: z.boolean().optional(),
});

function parseOptionalVersion(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return versionStringSchema.parse(value);
}

function parseUninstallOptions(value: unknown): UninstallOptions | undefined {
  if (value === undefined) return undefined;
  return uninstallOptionsSchema.parse(value);
}

type EffectChannel = typeof IPC_CHANNELS.openLogs | typeof IPC_CHANNELS.systemFigures | typeof IPC_CHANNELS.showApplicationMenu;

/** The channels that need neither the manager nor the self-updater, so they work while those start. */
function createEffectHandlers(effects: IpcEffects): Record<EffectChannel, (...args: unknown[]) => unknown> {
  return {
    [IPC_CHANNELS.openLogs]: async () => effects.openLogs(),

    [IPC_CHANNELS.systemFigures]: async () => effects.readSystemFigures(),

    [IPC_CHANNELS.showApplicationMenu]: async (xArg: unknown, yArg: unknown) =>
      effects.showApplicationMenu(menuCoordinateSchema.parse(xArg), menuCoordinateSchema.parse(yArg)),
  };
}

export function createIpcHandlers(
  manager: IpcSuiteManager,
  selfUpdater: IpcSelfUpdater,
  effects: IpcEffects,
): IpcHandlerMap {
  return {
    ...createEffectHandlers(effects),

    [IPC_CHANNELS.overview]: async () => manager.overview(),

    [IPC_CHANNELS.refresh]: async () => {
      void selfUpdater.check();
      return manager.refresh();
    },

    [IPC_CHANNELS.releases]: async (appArg: unknown) => manager.releases(parseAppId(appArg)),

    [IPC_CHANNELS.grant]: async (appArg: unknown) => manager.grant(parseAppId(appArg)),

    [IPC_CHANNELS.revoke]: async (appArg: unknown) => manager.revoke(parseAppId(appArg)),

    [IPC_CHANNELS.updateSettings]: async (patchArg: unknown) =>
      manager.updateSettings(settingsPatchSchema.parse(patchArg ?? {})),

    [IPC_CHANNELS.install]: async (appArg: unknown, versionArg?: unknown) =>
      manager.install(parseAppId(appArg), parseOptionalVersion(versionArg)),

    [IPC_CHANNELS.uninstall]: async (appArg: unknown, optionsArg?: unknown) =>
      manager.uninstall(parseAppId(appArg), parseUninstallOptions(optionsArg)),

    [IPC_CHANNELS.cancel]: async (idArg: unknown) => manager.cancel(operationIdSchema.parse(idArg)),

    [IPC_CHANNELS.operations]: async () => manager.operations(),

    [IPC_CHANNELS.open]: async (appArg: unknown) => manager.open(parseAppId(appArg)),

    [IPC_CHANNELS.reveal]: async (appArg: unknown) => {
      effects.showItemInFolder(manager.reveal(parseAppId(appArg)));
    },

    [IPC_CHANNELS.openReleaseNotes]: async (appArg: unknown, versionArg: unknown) => {
      const url = manager.releaseNotesUrl(parseAppId(appArg), versionStringSchema.parse(versionArg));
      // Defense in depth: manager.releaseNotesUrl already restricts itself to
      // https://github.com/..., but shell.openExternal only ever runs behind
      // this app-wide allow-list check, same as window-open in main/window.ts.
      if (!isApprovedExternalUrl(url)) {
        throw new Error(`Refusing to open an unapproved external URL: ${url}`);
      }
      await effects.openExternal(url);
    },

    [IPC_CHANNELS.checkForSelfUpdate]: async () => selfUpdater.check(),

    [IPC_CHANNELS.downloadSelfUpdate]: async () => selfUpdater.download(),

    [IPC_CHANNELS.installSelfUpdate]: async () => {
      await selfUpdater.installAndRestart();
    },
  };
}

export interface IpcServices {
  manager: IpcSuiteManager;
  selfUpdater: IpcSelfUpdater;
}

export interface RegisterIpcOptions {
  /**
   * The window opens while these still start: a call made before then waits
   * for them, and the window shows that it is loading.
   */
  services: Promise<IpcServices>;
  getWindow: () => BrowserWindow | null;
  /** Every refused or failed call is written here, since the window offers "Open Logs" for it. */
  log: AppLog;
}

export function registerIpc(options: RegisterIpcOptions): void {
  const { services, getWindow, log } = options;
  const readFigures = createSystemFiguresReader({ app });
  const effects: IpcEffects = {
    showItemInFolder: (path) => {
      shell.showItemInFolder(path);
    },
    openExternal: (url) => shell.openExternal(url),
    openLogs: async () => {
      const failure = await shell.openPath(app.getPath('logs'));
      if (failure) throw new Error(`Could not open the log folder: ${failure}`);
    },
    readSystemFigures: async () => {
      const { cpuPercent, memoryBytes } = await readFigures();
      return { cpuPercent, memoryBytes };
    },
    showApplicationMenu: async (x, y) => {
      const window = getWindow();
      if (window) await popupApplicationMenu(window, x, y);
    },
  };
  const early: Partial<IpcHandlerMap> = createEffectHandlers(effects);
  const handlers = services.then(({ manager, selfUpdater }) => createIpcHandlers(manager, selfUpdater, effects));
  // Main reports a failed start itself, and quits.
  handlers.catch(() => {});

  for (const channel of INVOKED_CHANNELS) {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      const window = getWindow();
      if (event.sender !== window?.webContents || event.senderFrame !== window?.webContents.mainFrame) {
        throw new Error('Invalid IPC sender');
      }
      try {
        return await (early[channel] ?? (await handlers)[channel])(...args);
      } catch (error) {
        const failure = describeError(error);
        // The first line only: a self-update failure carries the whole HTTP response.
        log.error('call.failed', { channel, ...failure, message: String(failure.message).split('\n')[0] });
        throw error;
      }
    });
  }

  const pushOverview = (overview: SuiteOverview): void => {
    const window = getWindow();
    if (window && !window.isDestroyed()) window.webContents.send(OVERVIEW_CHANGE_CHANNEL, overview);
  };
  const pushOperation = (operation: OperationSnapshot): void => {
    const window = getWindow();
    if (window && !window.isDestroyed()) window.webContents.send(OPERATION_CHANGE_CHANNEL, operation);
  };

  services.then(({ manager, selfUpdater }) => {
    manager.on('overview-change', pushOverview);
    manager.on('operation-change', pushOperation);
    // The self-updater isn't a manager event, but its state is embedded in
    // every overview (`SuiteOverview.selfUpdate`); without this the renderer's
    // self-update section would only ever refresh on the next manual refresh.
    selfUpdater.on('change', () => pushOverview(manager.overview()));
  }).catch(() => {});
}
