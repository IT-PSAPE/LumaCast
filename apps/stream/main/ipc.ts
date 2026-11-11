import { isApplicationAudioEpoch } from '../shared/application-audio-transport';
import { clipboard, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { app, BrowserWindow, dialog, shell } from 'electron';
import { mkdir, open, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { CaptureKind, DesktopCaptureTarget, MediaKind, RecordingOutputSettings, StreamAPI, StreamAudioSettings, StreamGlobalHotkeys, StreamOutputSettings, StreamProject, StreamServiceSettings, YouTubeBroadcastDraft, ZoomMeetingDraft } from '../shared/desktop-api';
import type { BrowserSourceActivity, BrowserSourceInput } from '../shared/desktop-api';
import type { AudioSettingsStore } from './audio-settings-store';
import type { RecordingPreferencesStore } from './recording-preferences-store';
import type { StreamSettingsStore } from './stream-settings-store';
import { DesktopCaptureController } from './desktop-capture';
import { BrowserSourceManager } from './browser-sources';
import { applyApplicationMenu, validateSerializedMenu } from './application-menu';
import { IPC_CHANNELS } from './ipc-channels';
import { MediaAssetStore } from './media-assets';
import type { PresentationImporter } from './presentation-import';
import { ProjectStore } from './project-store';
import { RecordingStore } from './recording-store';
import { RecordingRemuxer } from './recording-remuxer';
import { StreamOutput } from './stream-output';
import { GlobalHotkeyManager } from './global-hotkeys';
import { CollectionBundleStore } from './collection-bundles';
import { ApplicationAudioCapture } from './application-audio-capture';
import { YouTubeLiveService } from './youtube-live';
import { ZoomLiveService } from './zoom-live';
import { ZoomSdkStreaming } from './zoom-sdk-streaming';

// Mirrors the contract's allow-list for `stream:open-external`: only an https
// URL whose hostname is (or is a subdomain of) one of these destinations may
// be handed to the OS shell, so a compromised or buggy renderer cannot use
// this channel to open arbitrary links.
const EXTERNAL_URL_ALLOWED_HOSTS = ['youtube.com', 'studio.youtube.com', 'twitch.tv', 'dashboard.twitch.tv', 'kick.com', 'facebook.com'];

function isAllowedExternalStreamUrl(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  const hostname = url.hostname.toLowerCase();
  return EXTERNAL_URL_ALLOWED_HOSTS.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
}

function isTrustedInvocation(
  event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
  contents: WebContents,
  isTrustedUrl: (url: string) => boolean,
): boolean {
  return event.sender === contents && event.senderFrame !== null
    && event.senderFrame === contents.mainFrame && isTrustedUrl(event.senderFrame.url);
}

function profileFileStem(name: string): string {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/g, '').slice(0, 80) || 'Stream Profile';
}

type IpcHandler = Parameters<typeof ipcMain.handle>[1];

export function registerStreamIpc(
  projectStore: ProjectStore,
  audioSettings: AudioSettingsStore,
  recordingPreferences: RecordingPreferencesStore,
  capture: DesktopCaptureController,
  mediaAssets: MediaAssetStore,
  presentations: PresentationImporter,
  collectionBundles: CollectionBundleStore,
  recordings: RecordingStore,
  recordingRemuxer: RecordingRemuxer,
  streamOutput: StreamOutput,
  browserSources: BrowserSourceManager,
  globalHotkeys: GlobalHotkeyManager,
  applicationAudio: ApplicationAudioCapture,
  streamSettings: StreamSettingsStore,
  youtubeLive: YouTubeLiveService,
  zoomLive: ZoomLiveService,
  zoomStreaming: ZoomSdkStreaming,
  getContents: () => WebContents | null,
  isTrustedUrl: (url: string) => boolean,
): () => void {
  const authorize = (event: IpcMainInvokeEvent): WebContents => {
    const contents = getContents();
    if (!contents || !isTrustedInvocation(event, contents, isTrustedUrl)) throw new Error('Untrusted renderer invocation.');
    return contents;
  };
  const handlers: Array<[string, IpcHandler]> = [
    [IPC_CHANNELS.readClipboardText, (event) => { authorize(event); return clipboard.readText(); }],
    [IPC_CHANNELS.quit, (event) => { authorize(event); app.quit(); }],
    [IPC_CHANNELS.loadProject, (event) => { authorize(event); return projectStore.load(); }],
    [IPC_CHANNELS.saveProject, (event, collectionId: string, profileId: string, project: StreamProject) => {
      authorize(event);
      if (typeof collectionId !== 'string' || collectionId.length > 128) throw new Error('Invalid scene collection.');
      if (typeof profileId !== 'string' || profileId.length > 128) throw new Error('Invalid profile.');
      return projectStore.save(collectionId, profileId, project);
    }],
    [IPC_CHANNELS.loadAudioSettings, (event) => { authorize(event); return audioSettings.load(); }],
    [IPC_CHANNELS.saveAudioSettings, (event, settings: StreamAudioSettings) => { authorize(event); return audioSettings.save(settings); }],
    [IPC_CHANNELS.loadRecordingPreferences, (event) => { authorize(event); return recordingPreferences.load(); }],
    [IPC_CHANNELS.saveRecordingFilenameFormat, (event, filenameFormat: string) => {
      authorize(event);
      return recordingPreferences.update({ filenameFormat });
    }],
    [IPC_CHANNELS.chooseRecordingDirectory, async (event) => {
      const window = BrowserWindow.fromWebContents(authorize(event));
      if (!window || window.isDestroyed()) throw new Error('The Stream window is not available.');
      const result = await dialog.showOpenDialog(window, {
        title: 'Choose recording folder',
        properties: ['openDirectory', 'createDirectory'],
      });
      const directory = result.filePaths[0];
      if (result.canceled || !directory) return null;
      return recordingPreferences.update({ directory });
    }],
    [IPC_CHANNELS.useDefaultRecordingDirectory, (event) => {
      authorize(event);
      return recordingPreferences.update({ directory: '' });
    }],
    [IPC_CHANNELS.showRecordingsFolder, async (event) => {
      authorize(event);
      const preferences = await recordingPreferences.load();
      const directory = path.resolve(preferences.directory || app.getPath('videos'));
      await mkdir(directory, { recursive: true }).catch(() => undefined);
      const error = await shell.openPath(directory);
      if (error) throw new Error(error);
    }],
    [IPC_CHANNELS.createCollection, (event, name: string, duplicateCurrent: boolean) => {
      authorize(event);
      if (typeof duplicateCurrent !== 'boolean') throw new Error('Invalid collection operation.');
      return projectStore.create(name, duplicateCurrent);
    }],
    [IPC_CHANNELS.activateCollection, (event, id: string) => {
      authorize(event);
      if (typeof id !== 'string' || id.length > 128) throw new Error('Invalid scene collection.');
      return projectStore.activate(id);
    }],
    [IPC_CHANNELS.renameCollection, (event, id: string, name: string) => {
      authorize(event);
      if (typeof id !== 'string' || id.length > 128) throw new Error('Invalid scene collection.');
      return projectStore.rename(id, name);
    }],
    [IPC_CHANNELS.deleteCollection, (event, id: string) => {
      authorize(event);
      if (typeof id !== 'string' || id.length > 128) throw new Error('Invalid scene collection.');
      return projectStore.delete(id);
    }],
    [IPC_CHANNELS.importCollection, (event) => { authorize(event); return collectionBundles.importCollection(); }],
    [IPC_CHANNELS.exportCollection, (event, id: string) => {
      authorize(event);
      if (typeof id !== 'string' || id.length > 128) throw new Error('Invalid scene collection.');
      return collectionBundles.exportCollection(id);
    }],
    [IPC_CHANNELS.createProfile, (event, name: string, duplicateCurrent: boolean) => {
      authorize(event);
      if (typeof duplicateCurrent !== 'boolean') throw new Error('Invalid profile operation.');
      return projectStore.createProfile(name, duplicateCurrent);
    }],
    [IPC_CHANNELS.activateProfile, (event, id: string) => {
      authorize(event);
      if (typeof id !== 'string' || id.length > 128) throw new Error('Invalid profile.');
      return projectStore.activateProfile(id);
    }],
    [IPC_CHANNELS.renameProfile, (event, id: string, name: string) => {
      authorize(event);
      if (typeof id !== 'string' || id.length > 128) throw new Error('Invalid profile.');
      return projectStore.renameProfile(id, name);
    }],
    [IPC_CHANNELS.deleteProfile, (event, id: string) => {
      authorize(event);
      if (typeof id !== 'string' || id.length > 128) throw new Error('Invalid profile.');
      return projectStore.deleteProfile(id);
    }],
    [IPC_CHANNELS.importProfile, async (event) => {
      const window = BrowserWindow.fromWebContents(authorize(event));
      if (!window || window.isDestroyed()) throw new Error('The Stream window is not available.');
      const result = await dialog.showOpenDialog(window, {
        title: 'Import Profile',
        properties: ['openFile'],
        filters: [{ name: 'LumaStream Profile', extensions: ['lumaprofile', 'json'] }],
      });
      const filePath = result.filePaths[0];
      if (result.canceled || !filePath) return null;
      const handle = await open(filePath, 'r');
      let bytes: Buffer;
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size < 1 || info.size > 4 * 1024 * 1024) throw new Error('The profile file is empty or too large.');
        bytes = await handle.readFile();
      } finally { await handle.close(); }
      return projectStore.importProfile(JSON.parse(bytes.toString('utf8')));
    }],
    [IPC_CHANNELS.exportProfile, async (event, id: string) => {
      const window = BrowserWindow.fromWebContents(authorize(event));
      if (!window || window.isDestroyed()) throw new Error('The Stream window is not available.');
      if (typeof id !== 'string' || id.length > 128) throw new Error('Invalid profile.');
      const document = await projectStore.exportProfile(id);
      const result = await dialog.showSaveDialog(window, {
        title: 'Export Profile',
        defaultPath: `${profileFileStem(document.name)}.lumaprofile`,
        filters: [{ name: 'LumaStream Profile', extensions: ['lumaprofile'] }],
      });
      if (result.canceled || !result.filePath) return false;
      const filePath = path.extname(result.filePath).toLowerCase() === '.lumaprofile' ? result.filePath : `${result.filePath}.lumaprofile`;
      await writeFile(filePath, JSON.stringify(document, null, 2), 'utf8');
      return true;
    }],
    [IPC_CHANNELS.listDesktopSources, (event, kind: CaptureKind) => {
      authorize(event);
      if (kind !== 'screen' && kind !== 'window') throw new Error('Unsupported capture source type.');
      return capture.list(kind);
    }],
    [IPC_CHANNELS.resolveDesktopCapture, (event, kind: CaptureKind, captureId?: string, target?: DesktopCaptureTarget, legacySourceName?: string) => {
      authorize(event);
      return capture.resolve(kind, captureId, target, legacySourceName);
    }],
    [IPC_CHANNELS.prepareDesktopCapture, (event, sourceId: string, includeSystemAudio: boolean, mode: 'display-media' | 'automatic-restore' = 'display-media') => {
      const contents = authorize(event);
      return capture.prepare(contents.id, sourceId, includeSystemAudio, mode);
    }],
    [IPC_CHANNELS.listAudioApplications, (event) => { authorize(event); return applicationAudio.list(); }],
    [IPC_CHANNELS.startApplicationAudioCapture, (event, sourceId: string, pid: number, executablePath: string, epoch: string) => {
      const contents = authorize(event);
      if (!isApplicationAudioEpoch(epoch) || typeof sourceId !== 'string' || sourceId.length > 256 || !Number.isSafeInteger(pid) || pid < 1
        || typeof executablePath !== 'string' || executablePath.length < 1 || executablePath.length > 32768) {
        throw new Error('Invalid application-audio capture request.');
      }
      return applicationAudio.start(sourceId, contents, pid, executablePath, epoch);
    }],
    [IPC_CHANNELS.startSystemAudioCapture, (event, sourceId: string, epoch: string) => {
      const contents = authorize(event);
      if (!isApplicationAudioEpoch(epoch) || typeof sourceId !== 'string' || sourceId.length > 256) throw new Error('Invalid system-audio capture request.');
      return applicationAudio.startSystem(sourceId, contents, epoch);
    }],
    [IPC_CHANNELS.stopApplicationAudioCapture, (event, sourceId: string) => {
      authorize(event);
      if (typeof sourceId !== 'string' || sourceId.length > 256) throw new Error('Invalid application-audio source ID.');
      applicationAudio.stop(sourceId);
    }],
    [IPC_CHANNELS.importMedia, (event, kind: MediaKind) => {
      authorize(event);
      if (kind !== 'image' && kind !== 'video' && kind !== 'audio') throw new Error('Unsupported media type.');
      return mediaAssets.chooseAndImport(kind);
    }],
    [IPC_CHANNELS.importSlideshowImages, (event, maxImages: number) => {
      authorize(event);
      return mediaAssets.chooseAndImportImages(maxImages);
    }],
    [IPC_CHANNELS.importPresentation, (event) => { authorize(event); return presentations.chooseAndImport(); }],
    [IPC_CHANNELS.remuxRecording, (event) => { authorize(event); return recordingRemuxer.remux(); }],
    [IPC_CHANNELS.openRecording, (event, settings: RecordingOutputSettings) => { authorize(event); return recordings.open(settings); }],
    [IPC_CHANNELS.writeRecordingChunk, (event, id: string, track: number, bytes: ArrayBuffer) => {
      authorize(event);
      if (typeof id !== 'string' || id.length > 128) throw new Error('Invalid recording session.');
      return recordings.write(id, track, bytes);
    }],
    [IPC_CHANNELS.closeRecording, (event, id: string) => {
      authorize(event);
      if (typeof id !== 'string' || id.length > 128) throw new Error('Invalid recording session.');
      return recordings.close(id);
    }],
    [IPC_CHANNELS.abortRecording, (event, id: string) => {
      authorize(event);
      if (typeof id !== 'string' || id.length > 128) throw new Error('Invalid recording session.');
      return recordings.abort(id);
    }],
    [IPC_CHANNELS.startStreaming, (event, destination: string, settings: StreamOutputSettings, outputId?: string) => {
      authorize(event);
      return streamOutput.start(destination, settings, outputId);
    }],
    [IPC_CHANNELS.getYouTubeAccount, (event) => { authorize(event); return youtubeLive.getAccount(); }],
    [IPC_CHANNELS.connectYouTubeAccount, (event) => { authorize(event); return youtubeLive.connect(); }],
    [IPC_CHANNELS.disconnectYouTubeAccount, (event) => { authorize(event); return youtubeLive.disconnect(); }],
    [IPC_CHANNELS.listYouTubeBroadcasts, (event) => { authorize(event); return youtubeLive.listBroadcasts(); }],
    [IPC_CHANNELS.getYouTubeLiveDetails, (event, broadcastIdValue: unknown) => { authorize(event); return youtubeLive.getLiveDetails(broadcastIdValue); }],
    [IPC_CHANNELS.createYouTubeBroadcast, (event, draft: YouTubeBroadcastDraft) => { authorize(event); return youtubeLive.createBroadcast(draft); }],
    [IPC_CHANNELS.startYouTubeStreaming, (event, broadcastId: string, settings: StreamOutputSettings) => { authorize(event); return youtubeLive.startBroadcast(broadcastId, settings); }],
    [IPC_CHANNELS.getZoomAccount, (event) => { authorize(event); return zoomLive.getAccount(); }],
    [IPC_CHANNELS.connectZoomAccount, (event) => { authorize(event); return zoomLive.connect(); }],
    [IPC_CHANNELS.disconnectZoomAccount, (event) => { authorize(event); return zoomLive.disconnect(); }],
    [IPC_CHANNELS.listZoomMeetings, (event) => { authorize(event); return zoomLive.listMeetings(); }],
    [IPC_CHANNELS.createZoomMeeting, (event, draft: ZoomMeetingDraft) => { authorize(event); return zoomLive.createMeeting(draft); }],
    [IPC_CHANNELS.startZoomStreaming, (event, meetingId: string, settings: StreamOutputSettings) => {
      authorize(event);
      if (typeof meetingId !== 'string' || meetingId.length > 16) throw new Error('Invalid Zoom meeting.');
      return zoomStreaming.start(meetingId, settings);
    }],
    [IPC_CHANNELS.stopZoomStreaming, (event, id: string) => {
      authorize(event);
      if (typeof id !== 'string' || id.length > 128) throw new Error('Invalid Zoom streaming session.');
      zoomStreaming.stop(id);
    }],
    [IPC_CHANNELS.writeStreamingChunk, (event, id: string, bytes: ArrayBuffer) => {
      authorize(event);
      if (typeof id !== 'string' || id.length > 128) throw new Error('Invalid streaming session.');
      return streamOutput.write(id, bytes);
    }],
    [IPC_CHANNELS.stopStreaming, (event, id: string) => {
      authorize(event);
      if (typeof id !== 'string' || id.length > 128) throw new Error('Invalid streaming session.');
      return youtubeLive.stopStreaming(id);
    }],
    [IPC_CHANNELS.setGlobalHotkeys, (event, hotkeys: StreamGlobalHotkeys, sceneSwitchHotkeys: Record<string, string>, sourceVisibilityHotkeys: Record<string, string>) => {
      authorize(event);
      globalHotkeys.set(hotkeys, sceneSwitchHotkeys, sourceVisibilityHotkeys);
    }],
    [IPC_CHANNELS.createBrowserSource, (event, id: string, url: string, width: number, height: number) => {
      authorize(event);
      return browserSources.create(id, url, width, height);
    }],
    [IPC_CHANNELS.sendBrowserSourceInput, (event, id: string, input: BrowserSourceInput) => {
      authorize(event);
      return browserSources.sendInput(id, input);
    }],
    [IPC_CHANNELS.setBrowserSourceActivity, (event, id: string, activity: BrowserSourceActivity) => {
      authorize(event);
      return browserSources.setActivity(id, activity);
    }],
    [IPC_CHANNELS.resetBrowserSource, (event, id: string) => {
      authorize(event);
      return browserSources.reset(id);
    }],
    [IPC_CHANNELS.getBrowserSourceAudioCaptureId, (event, id: string) => {
      const contents = authorize(event);
      return browserSources.getAudioCaptureId(id, contents);
    }],
    [IPC_CHANNELS.closeBrowserSource, (event, id: string) => {
      authorize(event);
      if (typeof id !== 'string' || id.length > 128) throw new Error('Invalid browser source.');
      browserSources.close(id);
    }],
    [IPC_CHANNELS.loadStreamServiceSettings, (event) => { authorize(event); return streamSettings.load(); }],
    [IPC_CHANNELS.saveStreamServiceSettings, (event, settings: StreamServiceSettings) => { authorize(event); return streamSettings.save(settings); }],
    [IPC_CHANNELS.openExternal, (event, url: string) => {
      authorize(event);
      if (!isAllowedExternalStreamUrl(url)) throw new Error('This link cannot be opened.');
      return shell.openExternal(url);
    }],
    [IPC_CHANNELS.runtimeStats, (event) => {
      authorize(event);
      const mainCpu = process.getCPUUsage().percentCPUUsage;
      const metrics = app.getAppMetrics();
      // `process.getCPUUsage()` covers the main process; add the renderer ("Tab")
      // and GPU processes from `getAppMetrics()` to get the app's full footprint.
      const otherCpu = metrics
        .filter((metric) => metric.type === 'Tab' || metric.type === 'GPU')
        .reduce((sum, metric) => sum + metric.cpu.percentCPUUsage, 0);
      const memoryMb = metrics.reduce((sum, metric) => sum + metric.memory.workingSetSize, 0) / 1024;
      return { cpuPercent: Math.round((mainCpu + otherCpu) * 10) / 10, memoryMb: Math.round(memoryMb) };
    }],
    [IPC_CHANNELS.setApplicationMenu, (event, template: unknown) => {
      const contents = authorize(event);
      applyApplicationMenu(validateSerializedMenu(template), (id) => {
        if (!contents.isDestroyed()) contents.send(IPC_CHANNELS.menuAction, id);
      });
    }],
  ];
  for (const [channel, handler] of handlers) ipcMain.handle(channel, handler);
  return () => { for (const [channel] of handlers) ipcMain.removeHandler(channel); };
}

export type { StreamAPI };
