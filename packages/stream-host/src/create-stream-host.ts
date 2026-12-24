import { app, BrowserWindow, dialog, ipcMain, nativeImage, protocol, shell, type BrowserWindowConstructorOptions, type CustomScheme, type WebContents, type WindowOpenHandlerResponse } from 'electron';
import { IPC_CHANNELS, PROJECTOR_WINDOW_NAMES, projectorTitleForFrameName, toStreamPlatform, type StreamPlatform, type StreamShortcutProfile } from '@lumacast/stream-model';
import { createSecureWebPreferences } from '@lumacast/desktop';
import { ApplicationAudioCapture } from './application-audio-capture';
import { allowsSpeakerSelection } from './audio-output-permissions';
import { AudioSettingsStore } from './audio-settings-store';
import { BrowserSourceManager } from './browser-sources';
import { CollectionBundleStore } from './collection-bundles';
import { DesktopCaptureController } from './desktop-capture';
import { GlobalHotkeyManager } from './global-hotkeys';
import { registerStreamIpc } from './ipc';
import { confirmLiveQuit, isLive, type LiveActivity, type ShowMessageBox } from './live-quit-policy';
import { MEDIA_SCHEME, MEDIA_SCHEME_PRIVILEGES, MediaAssetStore } from './media-assets';
import { configureMediaEngine, type MediaEngineLocation } from './media-engine-path';
import { registerNdiIpc, type NdiIpcRegistration } from './ndi-bridge';
import { hardenPopupWebContents } from './popup-policy';
import { PresentationImporter } from './presentation-import';
import { ProjectStore } from './project-store';
import { killActiveRecordingFinalizers } from './recording-finalizer';
import { RecordingPreferencesStore } from './recording-preferences-store';
import { RecordingRemuxer } from './recording-remuxer';
import { RecordingStore } from './recording-store';
import { StreamOutput } from './stream-output';
import { StreamSettingsStore } from './stream-settings-store';
import { WorkspaceShutdown } from './workspace-shutdown';
import { YouTubeLiveService } from './youtube-live';
import { YouTubeThumbnailStore } from './youtube-thumbnails';
import { ZoomLiveService } from './zoom-live';
import { ZoomSdkStreaming, type ZoomSdkPaths } from './zoom-sdk-streaming';

/** Custom schemes the host needs. An app calls `protocol.registerSchemesAsPrivileged` once with its own schemes plus these. */
export const STREAM_HOST_SCHEMES: readonly CustomScheme[] = [{ scheme: MEDIA_SCHEME, privileges: { ...MEDIA_SCHEME_PRIVILEGES } }];

/** Channels an embedding app answers itself: quitting and the native application menu. */
export const EMBEDDED_EXCLUDED_CHANNELS: readonly string[] = [IPC_CHANNELS.quit, IPC_CHANNELS.setApplicationMenu];

/** Every path the host reads, supplied by the app. The host never derives one from the app directory. */
export interface StreamHostResources {
  mediaEngine: MediaEngineLocation;
  /** The application-audio helper executable. */
  audioHelper: string;
  zoomSdk: ZoomSdkPaths;
  /** Presentation fonts to render with; omit to use the renderer's own. */
  presentationFonts?: string;
  /** The presentation worker bundle. */
  presentationWorker: string;
  /** The NDI utility-process bundle. */
  ndiHost: string;
  /** The renderer's `index.html`: the capture controller trusts frames from it (and the dev server). */
  rendererEntry: string;
}

/** Public client IDs and runtime-only provider credentials, keyed by the names LumaStream documents. */
export type StreamHostEnvironment = Readonly<Record<string, string | undefined>>;

export interface StreamHostOptions {
  /** Where the host keeps its project, settings, credentials and media. */
  dataDirectory: string;
  resources: StreamHostResources;
  /** The window that hosts the studio renderer, or null. */
  getWindow: () => BrowserWindow | null;
  isTrustedUrl: (url: string) => boolean;
  env: StreamHostEnvironment;
  /** Trusted build-time destination for a packaged app's Google token grants. */
  youtubeTokenEndpoint?: string;
  /** Opens a link in the OS browser. Defaults to `shell.openExternal`. */
  onOpenExternal?: (url: string) => void | Promise<void>;
  /**
   * `standalone` (default) is LumaStream: it owns quit and the native menu. `embedded` is an app that hosts the studio
   * in its own window and keeps its own quit, menu, name, userData and instance lock: those channels are not registered.
   */
  mode?: 'standalone' | 'embedded';
  /** Icon for projector windows. */
  windowIcon?: string;
  /** App SVG for the local browser sign-in result. */
  signInIcon?: string;
  /** The name of the app hosting the studio. Prefixes the default recording filename and projector window titles. Default `LumaStream`. */
  appName?: string;
  /** Test seams. */
  overrides?: StreamHostOverrides;
}

/** The object graph `start()` builds. */
export interface StreamHostServices {
  projectStore: ProjectStore;
  audioSettings: AudioSettingsStore;
  recordingPreferences: RecordingPreferencesStore;
  streamSettings: StreamSettingsStore;
  capture: DesktopCaptureController;
  mediaAssets: MediaAssetStore;
  presentations: PresentationImporter;
  recordings: RecordingStore;
  recordingRemuxer: RecordingRemuxer;
  streamOutput: StreamOutput;
  youtubeLive: YouTubeLiveService;
  youtubeThumbnails: YouTubeThumbnailStore;
  zoomLive: ZoomLiveService;
  zoomStreaming: ZoomSdkStreaming;
  browserSources: BrowserSourceManager;
  globalHotkeys: GlobalHotkeyManager;
  applicationAudio: ApplicationAudioCapture;
  collectionBundles: CollectionBundleStore;
}

export interface StreamHostServiceContext {
  options: StreamHostOptions;
  platform: StreamPlatform;
  openExternal: (url: string) => Promise<void>;
  /** Registers a window a service created, so the app can tell it from its own. */
  trackWindow: (window: BrowserWindow) => BrowserWindow;
  shortcutServices?: { projectStore: ProjectStore; globalHotkeys: GlobalHotkeyManager };
}

export interface StreamHostOverrides {
  createServices?: (context: StreamHostServiceContext) => StreamHostServices;
  registerIpc?: typeof registerStreamIpc;
  registerNdi?: typeof registerNdiIpc;
  showMessageBox?: ShowMessageBox;
}

interface PermissionRequestDetails {
  requestingUrl: string;
  isMainFrame: boolean;
  mediaTypes?: readonly string[];
}

interface PermissionCheckDetails {
  requestingUrl?: string;
  isMainFrame: boolean;
  mediaType?: string;
}

export interface StreamHostPermissions {
  /** True when the runtime is started and the request comes from the workbench window's trusted main frame. */
  request(webContents: WebContents, permission: string, details: PermissionRequestDetails): boolean;
  check(webContents: WebContents, permission: string, details: PermissionCheckDetails): boolean;
}

export interface StreamHost {
  /** Builds the stores and registers the IPC handlers. Idempotent. Costs nothing until called. */
  start(): void;
  /** Loads and registers shortcuts without starting capture, output, or Studio services. */
  prepareStreamShortcuts(next?: StreamShortcutProfile): Promise<StreamShortcutProfile>;
  /** Suspends this host's global shortcuts while a shortcut recorder is active. */
  setShortcutCapture(active: boolean): void;
  readonly started: boolean;
  /**
   * Serves `lumastream:` media. Call it once the app is ready and before the first window loads: a page can only reach
   * the schemes that were handled when it loaded. It does not start the host; until `start()` every request is a 404.
   */
  registerMediaProtocol(): void;
  /** Allowed permissions for the workbench window. Everything else is denied. Denies everything before `start()`. */
  readonly permissions: StreamHostPermissions;
  /** For `session.setDisplayMediaRequestHandler`. Grants nothing before `start()`. */
  readonly displayMediaHandler: (request: Electron.DisplayMediaRequestHandlerHandlerRequest, callback: (streams: Electron.Streams) => void) => void;
  /** For `webContents.setWindowOpenHandler`: allows only the blank projector and multiview windows, once started. */
  windowOpenPolicy(details: { url: string; frameName: string }): WindowOpenHandlerResponse;
  /** Hardens the popups a window opens, and ends the outputs its page was drawing when that page reloads or crashes. */
  attachWindow(window: BrowserWindow): void;
  /** True for a window the host opened or owns (projectors, multiview, browser sources). */
  isHelperWindow(window: BrowserWindow): boolean;
  liveActivity(): LiveActivity;
  /** Asks the operator to confirm stopping what is live. Resolves true when nothing is live or the operator confirms. */
  confirmQuit(activity?: LiveActivity): Promise<boolean>;
  /** The same question for a reload, which ends every output too. */
  confirmReload(): Promise<boolean>;
  /** Saves the project: asks the renderer to flush, then drains the stores. Rejects when it cannot be saved. */
  flush(owner?: 'close' | 'reload'): Promise<void>;
  /** Only for termination signals or OS session end. Retain source tracks instead of waiting for a long export. */
  prepareForTermination(): void;
  /** Lets the studio accept edits again after a flush whose close or reload did not happen. */
  resume(owner?: 'reload'): void;
  /** Ends every output and helper gracefully. Safe to call again; the runtime can be used afterwards. */
  teardown(): Promise<void>;
  /** Synchronous last resort: kills every encoder and helper process. Idempotent. */
  killAll(): void;
  /** Removes the handlers and shortcuts. Call at `will-quit`. */
  unregister(): void;
  /** The folder recordings are written to, once known (for a free-space reading). */
  recordingDirectory(): string | null;
}

const electronMessageBox = (getWindow: () => BrowserWindow | null): ShowMessageBox => (options) => {
  const window = getWindow();
  return window && !window.isDestroyed() ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
};

const NO_ACTIVITY: LiveActivity = { streamOutputs: 0, recordings: 0 };
const PROJECTOR_FRAME_NAMES: ReadonlySet<string> = new Set(Object.values(PROJECTOR_WINDOW_NAMES));

/** Twice the size it is drawn at, for sharp screens. */
function createImagePreview(bytes: Buffer): string {
  const image = nativeImage.createFromBuffer(bytes);
  return image.isEmpty() ? '' : `data:image/jpeg;base64,${image.resize({ width: 320 }).toJPEG(80).toString('base64')}`;
}

function defaultServices({ options, platform, openExternal, trackWindow, shortcutServices }: StreamHostServiceContext): StreamHostServices {
  const { dataDirectory, resources, getWindow, env } = options;
  const projectStore = shortcutServices?.projectStore ?? new ProjectStore(dataDirectory, { platform });
  const recordingPreferences = new RecordingPreferencesStore(dataDirectory, options.appName);
  const mediaAssets = new MediaAssetStore(dataDirectory, getWindow);
  const streamOutput = new StreamOutput(() => getWindow()?.webContents ?? null);
  const signInBrand = { appName: options.appName, icon: options.signInIcon };
  const zoomLive = new ZoomLiveService(
    dataDirectory,
    env.LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID ?? '',
    openExternal,
    undefined,
    undefined,
    env.LUMASTREAM_ZOOM_CLIENT_ID ?? '',
    env.LUMASTREAM_ZOOM_CLIENT_SECRET ?? '',
    signInBrand,
  );
  const youtubeThumbnails = new YouTubeThumbnailStore(dataDirectory, createImagePreview);
  return {
    projectStore,
    audioSettings: new AudioSettingsStore(dataDirectory),
    recordingPreferences,
    streamSettings: new StreamSettingsStore(dataDirectory),
    capture: new DesktopCaptureController(getWindow, resources.rendererEntry),
    mediaAssets,
    presentations: new PresentationImporter(mediaAssets, getWindow, resources.presentationWorker, { fontDirectory: resources.presentationFonts }),
    recordings: new RecordingStore(getWindow, app.getPath('videos'), recordingPreferences, undefined, dataDirectory),
    recordingRemuxer: new RecordingRemuxer(getWindow),
    streamOutput,
    youtubeLive: new YouTubeLiveService(dataDirectory, streamOutput, env.LUMASTREAM_GOOGLE_CLIENT_ID ?? '', openExternal, fetch, undefined, {
      clientSecret: env.LUMASTREAM_GOOGLE_CLIENT_SECRET?.trim(),
      tokenEndpoint: options.youtubeTokenEndpoint,
      ...signInBrand,
    }, youtubeThumbnails),
    youtubeThumbnails,
    zoomLive,
    zoomStreaming: new ZoomSdkStreaming(zoomLive, () => getWindow()?.webContents ?? null, resources.zoomSdk),
    browserSources: new BrowserSourceManager(() => getWindow()?.webContents ?? null, (windowOptions: BrowserWindowConstructorOptions) => trackWindow(new BrowserWindow(windowOptions))),
    globalHotkeys: shortcutServices?.globalHotkeys ?? new GlobalHotkeyManager(() => getWindow()?.webContents ?? null),
    applicationAudio: new ApplicationAudioCapture(resources.audioHelper),
    collectionBundles: new CollectionBundleStore(projectStore, mediaAssets, getWindow),
  };
}

/**
 * The LumaStream runtime as one object an app composes. Nothing is built until `start()`, so an embedding app pays
 * nothing for it until the operator first opens Stream. Policy objects (permissions, display media, window opens) exist
 * from the start and deny everything until then.
 */
export function createStreamHost(options: StreamHostOptions): StreamHost {
  const { getWindow, isTrustedUrl } = options;
  const overrides = options.overrides ?? {};
  const platform = toStreamPlatform(process.platform);
  const openExternal = async (url: string): Promise<void> => { await (options.onOpenExternal ?? ((target: string) => shell.openExternal(target)))(url); };
  const showMessageBox = overrides.showMessageBox ?? electronMessageBox(getWindow);
  const helperWindows = new Set<BrowserWindow>();
  const trackWindow = (window: BrowserWindow): BrowserWindow => {
    helperWindows.add(window);
    window.once('closed', () => helperWindows.delete(window));
    return window;
  };

  // The media engine location must be known before any output starts.
  configureMediaEngine(options.resources.mediaEngine);

  let services: StreamHostServices | null = null;
  let unregisterIpc: (() => void) | null = null;
  let ndi: NdiIpcRegistration | null = null;
  let workspaceShutdown: WorkspaceShutdown | null = null;
  let tearingDown: Promise<void> | null = null;
  let mediaProtocolRegistered = false;
  let shortcutServices: { projectStore: ProjectStore; globalHotkeys: GlobalHotkeyManager } | null = null;
  let shortcutCaptureActive = false;
  let shortcutGeneration = 0;
  let unregistered = false;

  const shortcuts = () => {
    if (services) return services;
    if (!shortcutServices) {
      shortcutServices = {
        projectStore: new ProjectStore(options.dataDirectory, { platform }),
        globalHotkeys: new GlobalHotkeyManager(() => getWindow()?.webContents ?? null),
      };
      shortcutServices.globalHotkeys.setCaptureActive(shortcutCaptureActive);
    }
    return shortcutServices;
  };

  const isClosing = () => Boolean(tearingDown || workspaceShutdown?.isClosing);
  const registerNdi = (): NdiIpcRegistration => (overrides.registerNdi ?? registerNdiIpc)(
    () => getWindow()?.webContents ?? null,
    isTrustedUrl,
    options.resources.ndiHost,
    { isClosing },
  );

  const isWorkbench = (webContents: WebContents): boolean => {
    const window = getWindow();
    return Boolean(window && !window.isDestroyed() && webContents === window.webContents);
  };

  const permissions: StreamHostPermissions = {
    request(webContents, permission, details) {
      if (!services || !isWorkbench(webContents)) return false;
      const { capture, browserSources } = services;
      const url = webContents.mainFrame.url;
      const trusted = url !== '' && isTrustedUrl(url);
      const mediaTypes = details.mediaTypes;
      const emptyMediaPreflight = mediaTypes === undefined || mediaTypes.length === 0;
      const allowedMedia = permission === 'media' && trusted
        && ((mediaTypes !== undefined && mediaTypes.length > 0 && mediaTypes.every((type) => type === 'audio' || type === 'video'))
          || (emptyMediaPreflight && (capture.authorizeEmptyMediaTypesPermissionRequest(webContents.id)
            || browserSources.isAudioCaptureAuthorized(webContents.id))));
      const allowedDisplayCapture = permission === 'display-capture' && trusted
        && (capture.isCaptureAuthorized(webContents.id) || browserSources.isAudioCaptureAuthorized(webContents.id));
      const allowedSpeakerSelection = allowsSpeakerSelection(permission, trusted, details.isMainFrame, isTrustedUrl(details.requestingUrl));
      return allowedMedia || allowedDisplayCapture || allowedSpeakerSelection;
    },
    check(webContents, permission, details) {
      if (!services || !isWorkbench(webContents)) return false;
      const { capture, browserSources } = services;
      const trusted = isTrustedUrl(webContents.mainFrame.url);
      const allowedMedia = permission === 'media' && trusted
        && (details.mediaType === 'audio' || details.mediaType === 'video'
          || (details.mediaType === undefined && (capture.isCaptureAuthorized(webContents.id)
            || capture.isAutomaticCaptureAuthorized(webContents.id)
            || browserSources.isAudioCaptureAuthorized(webContents.id))));
      const allowedDisplayCapture = permission === 'display-capture' && trusted
        && (capture.isCaptureAuthorized(webContents.id) || browserSources.isAudioCaptureAuthorized(webContents.id));
      return allowedMedia || allowedDisplayCapture || allowsSpeakerSelection(
        permission,
        trusted,
        details.isMainFrame,
        details.requestingUrl !== undefined && isTrustedUrl(details.requestingUrl),
      );
    },
  };

  /** The page that drew every output is gone, so nothing feeds them: encoders end now and recordings are finalized. */
  const pageLost = (): void => {
    shortcutGeneration += 1;
    shortcutServices?.globalHotkeys.unregisterAll();
    if (!services) return;
    workspaceShutdown?.pageLost();
    services.streamOutput.killAll();
    void host.teardown().catch((error: unknown) => console.error('[stream] outputs of a lost page could not all be ended', error));
  };

  const host: StreamHost = {
    async prepareStreamShortcuts(next) {
      if (unregistered) throw new Error('The Stream host has closed.');
      if (tearingDown) await tearingDown;
      const generation = shortcutGeneration;
      const { projectStore, globalHotkeys } = shortcuts();
      return projectStore.prepareShortcuts(next, (profile) => {
        if (unregistered || tearingDown || generation !== shortcutGeneration) throw new Error('The Stream window changed while shortcuts were loading.');
        globalHotkeys.set(profile.hotkeys, profile.sceneSwitchHotkeys, profile.sourceVisibilityHotkeys);
      });
    },
    setShortcutCapture(active) {
      shortcutCaptureActive = active;
      (services?.globalHotkeys ?? shortcutServices?.globalHotkeys)?.setCaptureActive(active);
    },
    start() {
      if (services) return;
      const built = (overrides.createServices ?? defaultServices)({ options, platform, openExternal, trackWindow, shortcutServices: shortcutServices ?? undefined });
      services = built;
      built.globalHotkeys.setCaptureActive(shortcutCaptureActive);
      const getContents = () => getWindow()?.webContents ?? null;
      try {
        unregisterIpc = (overrides.registerIpc ?? registerStreamIpc)({
          ...built,
          isClosing,
          acceptsRecordingOpens: () => !tearingDown && (workspaceShutdown?.acceptsRecordingOpens ?? true),
          getContents,
          isTrustedUrl,
          recordingDirectory: () => host.recordingDirectory(),
          excludeChannels: options.mode === 'embedded' ? EMBEDDED_EXCLUDED_CHANNELS : undefined,
        });
        ndi = registerNdi();
        workspaceShutdown = new WorkspaceShutdown(ipcMain, getContents, isTrustedUrl, () => built.projectStore.flush(), undefined, {
          isExporting: () => built.recordings.isExporting,
          offerCancellation(signal) {
            const window = getWindow();
            if (!window || window.isDestroyed()) return;
            void showMessageBox({
              type: 'warning', message: 'Recording export is still running.',
              detail: 'Stopping export keeps the original WebM tracks for recovery and cancels closing.',
              buttons: ['Stop export', 'Keep waiting'], defaultId: 1, cancelId: 1, noLink: true, signal,
            }).then(({ response }) => {
              if (!signal.aborted && response === 0 && built.recordings.isExporting) built.recordings.cancelFinalizations();
            }).catch(() => undefined);
          },
        });
      } catch (error) {
        // Half a runtime is not started: undo it, so the next start() tries again instead of reporting success.
        host.unregister();
        unregistered = false;
        services = null;
        throw error;
      }
      // Primes the synchronous recording-folder reading; a failed read just leaves it unknown.
      void built.recordingPreferences.load().catch(() => undefined);
    },
    get started() { return services !== null; },
    registerMediaProtocol() {
      if (mediaProtocolRegistered) return;
      protocol.handle(MEDIA_SCHEME, (request) => services?.mediaAssets.handler()(request) ?? new Response(null, { status: 404 }));
      mediaProtocolRegistered = true;
    },
    permissions,
    displayMediaHandler(request, callback) {
      if (!services) { callback({}); return; }
      services.capture.handleDisplayMediaRequest(request, callback);
    },
    windowOpenPolicy({ url, frameName }) {
      // Only the inherited-origin blank document the renderer fills in, and only under a projector or multiview name.
      if (!services || url !== 'about:blank' || !PROJECTOR_FRAME_NAMES.has(frameName)) return { action: 'deny' };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          title: projectorTitleForFrameName(frameName, options.appName),
          width: 1280,
          height: 720,
          minWidth: 480,
          minHeight: 270,
          show: true,
          backgroundColor: '#000000',
          ...(options.windowIcon ? { icon: options.windowIcon } : {}),
          webPreferences: createSecureWebPreferences(),
        },
      };
    },
    attachWindow(window) {
      // Projector and multiview popups get no navigation policy of their own once Electron creates them.
      window.webContents.on('did-create-window', (popup) => {
        trackWindow(popup);
        hardenPopupWebContents(popup.webContents);
      });
      // `did-navigate` is the main frame's own page change. A denied or cancelled navigation never gets that far.
      window.webContents.on('did-navigate', pageLost);
      window.webContents.on('render-process-gone', pageLost);
      // On macOS a normal close can leave the app running without a
      // workbench. A shortcuts-only session has no Studio quit gate.
      window.webContents.on('destroyed', () => { if (!services) pageLost(); });
    },
    isHelperWindow: (window) => helperWindows.has(window),
    liveActivity: () => services
      ? {
        streamOutputs: services.streamOutput.activeCount + (services.zoomStreaming.isActive ? 1 : 0) + (services.youtubeLive.isStarting ? 1 : 0),
        recordings: services.recordings.activeCount,
        ...(ndi?.isSending ? { ndiSending: true } : {}),
      }
      : NO_ACTIVITY,
    confirmQuit: async (activity = host.liveActivity()) => !isLive(activity) || confirmLiveQuit(activity, showMessageBox),
    confirmReload: () => confirmLiveQuit(host.liveActivity(), showMessageBox, 'reload'),
    flush: (owner) => workspaceShutdown?.flush(owner) ?? Promise.resolve(),
    prepareForTermination() {
      workspaceShutdown?.prepareForTermination();
      services?.recordings.prepareForTermination();
    },
    resume: (owner) => workspaceShutdown?.resume(owner),
    teardown() {
      if (tearingDown) return tearingDown;
      shortcutGeneration += 1;
      if (!services) {
        shortcutServices?.globalHotkeys.unregisterAll();
        return Promise.resolve();
      }
      const { browserSources, applicationAudio, youtubeLive, streamOutput, recordings, zoomStreaming, globalHotkeys } = services;
      const closing = ndi;
      const tasks = [
        () => browserSources.closeAll(),
        () => applicationAudio.stopAll(),
        () => globalHotkeys.unregisterAll(),
        () => zoomStreaming.stopAll(),
        () => youtubeLive.stopAll(),
        () => streamOutput.stopAll(),
        () => recordings.closeAll(),
        async () => {
          // Replace the closed NDI client for reloads and later windows on macOS.
          closing?.unregister();
          try { ndi = registerNdi(); }
          finally { await closing?.close(); }
        },
      ];
      tearingDown = Promise.allSettled(tasks.map(async (stop) => stop())).then((results) => {
        const errors = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
        if (errors.length) throw new AggregateError(errors, errors.map((error: unknown) =>
          error instanceof Error ? error.message : 'An output could not be stopped.').join('\n'));
      }).finally(() => { tearingDown = null; });
      return tearingDown;
    },
    killAll() {
      if (!services) return;
      services.streamOutput.killAll();
      services.recordingRemuxer.killAll();
      killActiveRecordingFinalizers();
      services.applicationAudio.stopAll();
    },
    unregister() {
      unregistered = true;
      shortcutGeneration += 1;
      shortcutServices?.globalHotkeys.unregisterAll();
      unregisterIpc?.();
      unregisterIpc = null;
      workspaceShutdown?.dispose();
      workspaceShutdown = null;
      if (ndi) { ndi.unregister(); void Promise.resolve(ndi.close()).catch(() => undefined); ndi = null; }
      if (!services) return;
      services.browserSources.closeAll();
      services.applicationAudio.stopAll();
      services.globalHotkeys.unregisterAll();
    },
    recordingDirectory() {
      const known = services?.recordingPreferences.knownDirectory ?? null;
      if (known === null) return null;
      return known === '' ? app.getPath('videos') : known;
    },
  };
  return host;
}
