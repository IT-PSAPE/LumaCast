import { app, BrowserWindow, dialog, nativeImage, Notification, shell, type Tray } from 'electron';
import { mkdir } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import type { HostArch, HostPlatform } from '@lumacast/suite';
import { APP_IDENTITY } from './app-identity';
import { createMainWindow } from './window';
import { createRotatingLog, describeError, noopLog, type AppLog } from './app-log';
import { installApplicationMenu } from './application-menu';
import { registerIpc, type IpcServices } from './ipc';
import { MENU_COMMAND_CHANNEL } from './ipc-channels';
import { SelfUpdater } from './self-updater';
import { BackgroundUpdateMonitor } from './background-updates';
import { createWindowLifecycle } from './window-lifecycle';
import { createCloudTray } from './tray';
import { createPlatformAdapter } from './platform';
import { createNodePlatformDeps } from './platform/node-deps';
import type { PlatformEnv } from './platform/adapter';
import { createQuitGuard, describeBusyOperations } from './quit-guard';
import { sweepDownloads } from './suite/download-sweep';
import { CatalogService } from './suite/catalog-service';
import { InstallRecordStore } from './suite/install-records';
import { ReplaceJournalStore } from './suite/replace-journal';
import { SettingsStore } from './suite/settings-store';
import { SuiteManager } from './suite/suite-manager';
import { createReleaseTrust, createSelfUpdateTrust } from './suite/release-trust';
import { TRUSTED_MANIFEST_KEYS } from './trust-keys';

function narrowPlatform(value: NodeJS.Platform): HostPlatform {
  if (value === 'darwin' || value === 'win32' || value === 'linux') return value;
  dialog.showErrorBox('LumaCloud cannot run here', `Unsupported platform: ${value}`);
  app.exit(1);
  throw new Error(`Unsupported platform: ${value}`);
}

function narrowArch(value: string): HostArch {
  if (value === 'x64' || value === 'arm64') return value;
  dialog.showErrorBox('LumaCloud cannot run here', `Unsupported architecture: ${value}`);
  app.exit(1);
  throw new Error(`Unsupported architecture: ${value}`);
}

// Narrowed once, at the very top, before anything else runs — everything
// downstream (PlatformEnv, the adapter, the manager) is written against the
// three-platform/two-arch union and would otherwise have to re-guard itself.
const PLATFORM = narrowPlatform(process.platform);
const ARCH = narrowArch(process.arch);

/**
 * Cloud's own install location, derived from where this process binary
 * actually runs rather than tracked by the adapter (Cloud is never
 * discovered — it self-updates). Mirrors what each adapter's own `discover`
 * treats as `InstalledApp.location`: the mac .app bundle, the win install
 * directory, or the linux AppImage/binary path itself.
 */
function deriveSelfLocation(platform: HostPlatform, execPath: string): string {
  if (platform === 'darwin') {
    // .../LumaCloud.app/Contents/MacOS/LumaCloud -> .../LumaCloud.app
    return path.dirname(path.dirname(path.dirname(execPath)));
  }
  if (platform === 'win32') {
    return path.dirname(execPath);
  }
  return execPath;
}

app.setName(APP_IDENTITY.name);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let mainWindow: BrowserWindow | null = null;
  let manager: SuiteManager | undefined;
  let selfUpdater: SelfUpdater | undefined;
  let backgroundUpdates: BackgroundUpdateMonitor | undefined;
  let tray: Tray | null = null;
  // Rotating JSON-lines file in app.getPath('logs') (what "Open logs" shows);
  // a no-op until the app is ready and the folder is known.
  let log: AppLog = noopLog;
  // Monitor only: observing does not change Electron's crash behaviour.
  process.on('uncaughtExceptionMonitor', (error) => log.error('main.uncaught-exception', describeError(error)));

  function openMainWindow(): BrowserWindow {
    mainWindow = createMainWindow();
    mainWindow.on('closed', () => {
      mainWindow = null;
    });
    return mainWindow;
  }

  const windowLifecycle = createWindowLifecycle({
    getWindow: () => mainWindow,
    openWindow: () => openMainWindow(),
  });
  app.on('second-instance', windowLifecycle.onSecondInstance);

  app
    .whenReady()
    .then(async () => {
      if (PLATFORM === 'win32') {
        app.setAppUserModelId(APP_IDENTITY.id);
      } else if (PLATFORM === 'darwin' && !app.isPackaged) {
        app.dock?.setIcon(nativeImage.createFromPath(path.join(app.getAppPath(), 'resources', 'icon-mac.png')));
      }
      app.setAboutPanelOptions({
        applicationName: APP_IDENTITY.name,
        applicationVersion: app.getVersion(),
      });

      log = createRotatingLog({ directory: app.getPath('logs') });
      log.info('main.start', { version: app.getVersion(), platform: PLATFORM, arch: ARCH, packaged: app.isPackaged });

      // The window loads while main reads its files and looks for installed
      // apps, which can take a while (Spotlight, the Windows registry, dpkg).
      let startServices: (services: IpcServices) => void = () => {};
      registerIpc({
        services: new Promise((resolve) => { startServices = resolve; }),
        getWindow: () => mainWindow,
        log,
      });
      installApplicationMenu({
        onCheckForUpdates: () => {
          void selfUpdater?.check();
        },
        onRefresh: () => {
          void manager?.refresh();
          void selfUpdater?.check();
        },
        onOpenSettings: () => {
          windowLifecycle.showWindow();
          const contents = mainWindow?.webContents;
          if (!contents) return;
          // A window reopened from the tray is still loading; send once it can listen.
          const send = () => contents.send(MENU_COMMAND_CHANNEL, 'open-settings');
          if (contents.isLoading()) contents.once('did-finish-load', send);
          else send();
        },
      });
      tray = createCloudTray({
        onOpen: windowLifecycle.showWindow,
        onCheckForUpdates: () => {
          void backgroundUpdates?.checkNow();
          void selfUpdater?.check();
        },
        onQuit: () => app.quit(),
      });

      // Before the window: closing it while main still starts must not quit LumaCloud.
      app.on('activate', windowLifecycle.onActivate);
      app.on('window-all-closed', windowLifecycle.onAllWindowsClosed);
      openMainWindow();

      const userDataDir = app.getPath('userData');
      await mkdir(userDataDir, { recursive: true });
      const downloadsDir = path.join(userDataDir, 'downloads');
      const catalog = new CatalogService({
        cachePath: path.join(userDataDir, 'catalog-cache.json'),
        userAgent: `LumaCloud/${app.getVersion()}`,
        log,
      });
      // Nothing is in flight yet: clear interrupted downloads/extracts and
      // long-stale installers. Never blocks startup on failure.
      const sweep = sweepDownloads(downloadsDir).catch((error: unknown) => {
        console.error('[main] download sweep failed', error);
        log.error('main.download-sweep-failed', describeError(error));
      });
      const [settings, records, journal] = await Promise.all([
        SettingsStore.open(path.join(userDataDir, 'settings.json')),
        InstallRecordStore.open(path.join(userDataDir, 'installs.json')),
        ReplaceJournalStore.open(path.join(userDataDir, 'replace-journal.json')),
        catalog.load(),
        sweep,
      ]);

      const env: PlatformEnv = {
        platform: PLATFORM,
        arch: ARCH,
        homeDir: app.getPath('home'),
        userName: userInfo().username,
        appDataDir: app.getPath('appData'),
        downloadsDir,
        // The code signature lives on the .app bundle (macOS) or the exe
        // (Windows). Dev runs and Linux have none, so Cloud counts as unsigned.
        selfSignaturePath: !app.isPackaged
          ? undefined
          : PLATFORM === 'darwin'
            ? deriveSelfLocation(PLATFORM, process.execPath)
            : PLATFORM === 'win32'
              ? process.execPath
              : undefined,
      };
      const adapter = createPlatformAdapter({
        ...createNodePlatformDeps(env, (p) => shell.trashItem(p)),
        records,
        journal,
      });
      // Nothing is running yet: finish or undo any replacement that a crash or
      // power loss interrupted, before the first discovery scan reads the disk.
      for (const action of (await adapter.recover?.().catch((error: unknown) => {
        log.error('main.recovery-failed', describeError(error));
        return [];
      })) ?? []) {
        log.info('main.recovery', { app: action.app, path: action.path, outcome: action.outcome, detail: action.detail ?? null });
      }

      // The signed-manifest gate: inactive until a trusted key is
      // embedded in trust-keys.ts, then mandatory for every install, update and
      // Cloud's own update.
      const releaseTrust = createReleaseTrust({
        keys: TRUSTED_MANIFEST_KEYS,
        fetchAsset: (release, name, maxBytes, signal) => catalog.fetchReleaseAsset(release, name, maxBytes, signal),
      });
      selfUpdater = new SelfUpdater({
        beforeRestart: () => quitGuard.readyToRestart(),
        onRestartFailed: () => quitGuard.restartFailed(),
        trust: createSelfUpdateTrust({
          trust: releaseTrust,
          releaseFor: async (version) => {
            const find = () => catalog.releasesFor('cloud')?.find((release) => release.version === version);
            return find() ?? (await catalog.refresh().then(find));
          },
        }),
      });

      manager = new SuiteManager({
        settings,
        catalog,
        adapter,
        platform: PLATFORM,
        arch: ARCH,
        packaged: app.isPackaged,
        selfVersion: app.getVersion(),
        selfLocation: deriveSelfLocation(PLATFORM, process.execPath),
        selfUpdate: () => selfUpdater!.state(),
        downloadsDir,
        trust: releaseTrust,
        log,
      });
      const initialOverview = await manager.initialize();

      backgroundUpdates = new BackgroundUpdateMonitor({
        initialOverview,
        refresh: () => manager!.refresh(),
        checkSelfUpdate: () => selfUpdater!.check(),
        notify: ({ appName, version }) => {
          if (!Notification.isSupported()) return;
          const notification = new Notification({
            title: `${appName} update available`,
            body: `Version ${version} is available in LumaCloud.`,
          });
          notification.on('click', windowLifecycle.showWindow);
          notification.show();
        },
      });

      let backgroundChecking = false;
      const applyBackgroundSetting = (enabled: boolean): void => {
        backgroundUpdates?.setEnabled(enabled);
        if (enabled && !backgroundChecking) selfUpdater?.scheduleStartupCheck();
        backgroundChecking = enabled;
      };

      manager.on('overview-change', (overview) => {
        backgroundUpdates?.observeOverview(overview);
        applyBackgroundSetting(overview.settings.checkInBackground);
      });
      selfUpdater.on('change', (state) => backgroundUpdates?.observeSelfUpdate(state));
      let updateFailed = false;
      selfUpdater.on('change', (state) => {
        // Once per failure, and only its first line: electron-updater appends the whole HTTP response.
        if (state.status === 'error' && !updateFailed) log.error('self-update.failed', { version: state.availableVersion, message: state.error?.split('\n')[0] });
        updateFailed = state.status === 'error';
      });
      applyBackgroundSetting(settings.get().checkInBackground);

      startServices({ manager, selfUpdater });

      // Apps can be removed or installed outside LumaCloud while it is in the background.
      app.on('browser-window-focus', () => void manager?.recheckInstalls());

      if (settings.get().checkOnLaunch) {
        // Fire-and-forget: the window must not wait on a network round trip,
        // and the cached catalog already gave the UI something to render.
        void backgroundUpdates.checkNow();
      }
    })
    .catch((error: unknown) => {
      console.error('[main] app.whenReady failed', error);
      log.error('main.start-failed', describeError(error));
      app.exit(1);
    });

  // Quit is guarded: cancellable work (queued, downloading) is cancelled, but
  // an install/removal that is already changing files on disk is allowed to
  // finish — the user is asked, and "Quit after it finishes" waits for it.
  const quitGuard = createQuitGuard({
    operations: () => manager?.operations() ?? [],
    cancel: (id) => manager!.cancel(id, { keepDownload: true }),
    onOperationChange: (listener) => {
      const activeManager = manager;
      activeManager?.on('operation-change', listener);
      return () => {
        activeManager?.off('operation-change', listener);
      };
    },
    confirm: async (busy, purpose) => {
      const { message, detail, wait } = describeBusyOperations(busy, purpose);
      const options = {
        type: 'question' as const,
        buttons: [wait, 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        message,
        detail,
      };
      const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
      const { response } = window
        ? await dialog.showMessageBox(window, options)
        : await dialog.showMessageBox(options);
      return response === 0 ? 'wait' : 'cancel';
    },
    quit: () => app.quit(),
    pause: () => manager?.pauseOperations(),
    resume: () => manager?.resumeOperations(),
  });

  app.on('before-quit', (event) => {
    if (!manager) return;
    quitGuard.handleBeforeQuit(event);
  });
  app.on('will-quit', () => {
    backgroundUpdates?.stop();
    tray?.destroy();
    tray = null;
  });
}
