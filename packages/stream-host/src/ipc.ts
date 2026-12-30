import { isApplicationAudioEpoch, IPC_CHANNELS } from '@lumacast/stream-model';
import { clipboard, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { app, BrowserWindow, dialog, shell } from 'electron';
import { mkdir, open, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createSystemFiguresReader } from '@lumacast/desktop';
import type { CaptureKind, DesktopCaptureTarget, MediaKind, RecordingOutputSettings, StreamAPI, StreamAudioSettings, StreamGlobalHotkeys, StreamOutputSettings, StreamProject, StreamServiceSettings, BrowserSourceActivity, OnlineVideoCommand, BrowserSourceInput } from '@lumacast/stream-model';
import type { AudioSettingsStore } from './audio-settings-store';
import type { RecordingPreferencesStore } from './recording-preferences-store';
import type { StreamSettingsStore } from './stream-settings-store';
import { DesktopCaptureController } from './desktop-capture';
import { BrowserSourceManager } from './browser-sources';
import {
  decodeRecordingOutputSettings, decodeStreamOutputSettings, decodeStreamServiceSettingsPayload, decodeYouTubeStreamDraft, decodeYouTubeStreamParts,
  decodeZoomMeetingSetup, decodeZoomMeetingUpdate, MAX_SOURCE_ID_LENGTH, requireBoolean, requireId, requireOneOf, requireProjectPayload,
} from './ipc-validation';
import { MediaAssetStore } from './media-assets';
import type { PresentationImporter } from './presentation-import';
import { importDroppedFiles, validateDroppedFilePaths } from './dropped-file-import';
import { ProjectStore } from './project-store';
import { RecordingStore } from './recording-store';
import { RecordingRemuxer } from './recording-remuxer';
import { StreamOutput } from './stream-output';
import { GlobalHotkeyManager } from './global-hotkeys';
import { CollectionBundleStore } from './collection-bundles';
import { ApplicationAudioCapture } from './application-audio-capture';
import { YouTubeLiveService } from './youtube-live';
import type { YouTubeThumbnailStore } from './youtube-thumbnails';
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

export function isTrustedInvocation(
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
type ContentsHandler = (contents: WebContents, ...args: Parameters<IpcHandler> extends [unknown, ...infer Rest] ? Rest : never) => unknown;

/** The program saved recordings can be opened in. The app finds and starts it. */
export interface RecordingEditor {
  available(): Promise<boolean>;
  open(file: string): Promise<void>;
}

/** Everything the IPC surface talks to. One object so call sites name what they pass. */
export interface StreamIpcDependencies {
  /** Opens saved recordings in Recast. Without it, that is never offered. */
  recordingEditor?: RecordingEditor;
  projectStore: ProjectStore;
  audioSettings: AudioSettingsStore;
  recordingPreferences: RecordingPreferencesStore;
  capture: DesktopCaptureController;
  mediaAssets: MediaAssetStore;
  presentations: PresentationImporter;
  collectionBundles: CollectionBundleStore;
  recordings: RecordingStore;
  recordingRemuxer: RecordingRemuxer;
  streamOutput: StreamOutput;
  browserSources: BrowserSourceManager;
  globalHotkeys: GlobalHotkeyManager;
  applicationAudio: ApplicationAudioCapture;
  streamSettings: StreamSettingsStore;
  youtubeLive: YouTubeLiveService;
  youtubeThumbnails: YouTubeThumbnailStore;
  zoomLive: ZoomLiveService;
  zoomStreaming: ZoomSdkStreaming;
  getContents: () => WebContents | null;
  isClosing?: () => boolean;
  acceptsRecordingOpens?: () => boolean;
  isTrustedUrl: (url: string) => boolean;
  /** The folder recordings go to, for its free space. Null while unknown. */
  recordingDirectory?: () => string | null;
}

function requireWindow(contents: WebContents): BrowserWindow {
  const window = BrowserWindow.fromWebContents(contents);
  if (!window || window.isDestroyed()) throw new Error('The Stream window is not available.');
  return window;
}

/**
 * Declarative handler table. Every entry runs only after `authorize()` (sender,
 * main frame and trusted URL), receives the authorized WebContents first, and
 * validates arguments with the shared validators in `ipc-validation`.
 */
export function registerStreamIpc(dependencies: StreamIpcDependencies): () => void {
  const {
    projectStore, audioSettings, recordingPreferences, capture, mediaAssets, presentations, collectionBundles,
    recordings, recordingRemuxer, streamOutput, browserSources, globalHotkeys, applicationAudio, streamSettings,
    youtubeLive, youtubeThumbnails, zoomLive, zoomStreaming, getContents, isTrustedUrl, recordingDirectory, recordingEditor,
  } = dependencies;
  const readSystemFigures = createSystemFiguresReader({ app, diskPath: recordingDirectory });
  const authorize = (event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>): WebContents => {
    const contents = getContents();
    if (!contents || !isTrustedInvocation(event, contents, isTrustedUrl)) throw new Error('Untrusted renderer invocation.');
    return contents;
  };
  const collectionId = (value: unknown) => requireId(value, 'Invalid scene collection.');
  const profileId = (value: unknown) => requireId(value, 'Invalid profile.');
  const recordingId = (value: unknown) => requireId(value, 'Invalid recording session.');
  const streamId = (value: unknown) => requireId(value, 'Invalid streaming session.');
  const audioSourceId = (value: unknown, message: string) => requireId(value, message, MAX_SOURCE_ID_LENGTH);

  const table: Array<[string, ContentsHandler]> = [
    // App shell
    [IPC_CHANNELS.readClipboardText, () => clipboard.readText()],
    [IPC_CHANNELS.writeClipboardText, (_, text: unknown) => {
      if (typeof text !== 'string' || text.length > 4096) throw new Error('This text cannot be copied.');
      return clipboard.writeText(text);
    }],
    [IPC_CHANNELS.openExternal, (_, url: string) => {
      if (!isAllowedExternalStreamUrl(url)) throw new Error('This link cannot be opened.');
      return shell.openExternal(url);
    }],
    [IPC_CHANNELS.runtimeStats, async () => {
      const { cpuPercent, memoryBytes, diskFreeBytes } = await readSystemFigures();
      return { cpuPercent, memoryMb: Math.round(memoryBytes / (1024 * 1024)), diskFreeBytes, recordingBytes: recordings.writtenBytes };
    }],
    [IPC_CHANNELS.setGlobalHotkeys, (_, hotkeys: StreamGlobalHotkeys, sceneSwitchHotkeys: Record<string, string>, sourceVisibilityHotkeys: Record<string, string>) => {
      globalHotkeys.set(hotkeys, sceneSwitchHotkeys, sourceVisibilityHotkeys);
    }],

    // Project, collections and profiles
    [IPC_CHANNELS.loadProject, () => projectStore.load()],
    [IPC_CHANNELS.saveProject, (_, collection: string, profile: string, project: StreamProject) => projectStore.save(collectionId(collection), profileId(profile), requireProjectPayload(project))],
    [IPC_CHANNELS.createCollection, (_, name: string, duplicateCurrent: boolean) => projectStore.create(name, requireBoolean(duplicateCurrent, 'Invalid collection operation.'))],
    [IPC_CHANNELS.activateCollection, (_, id: string) => projectStore.activate(collectionId(id))],
    [IPC_CHANNELS.renameCollection, (_, id: string, name: string) => projectStore.rename(collectionId(id), name)],
    [IPC_CHANNELS.deleteCollection, (_, id: string) => projectStore.delete(collectionId(id))],
    [IPC_CHANNELS.importCollection, () => collectionBundles.importCollection()],
    [IPC_CHANNELS.exportCollection, (_, id: string) => collectionBundles.exportCollection(collectionId(id))],
    [IPC_CHANNELS.createProfile, (_, name: string, duplicateCurrent: boolean) => projectStore.createProfile(name, requireBoolean(duplicateCurrent, 'Invalid profile operation.'))],
    [IPC_CHANNELS.activateProfile, (_, id: string) => projectStore.activateProfile(profileId(id))],
    [IPC_CHANNELS.renameProfile, (_, id: string, name: string) => projectStore.renameProfile(profileId(id), name)],
    [IPC_CHANNELS.deleteProfile, (_, id: string) => projectStore.deleteProfile(profileId(id))],
    [IPC_CHANNELS.importProfile, async (contents) => {
      const result = await dialog.showOpenDialog(requireWindow(contents), {
        title: 'Import Profile',
        properties: ['openFile'],
        filters: [{ name: 'LumaCast Profile', extensions: ['lumaprofile', 'json'] }],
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
    [IPC_CHANNELS.exportProfile, async (contents, id: string) => {
      const window = requireWindow(contents);
      const document = await projectStore.exportProfile(profileId(id));
      const result = await dialog.showSaveDialog(window, {
        title: 'Export Profile',
        defaultPath: `${profileFileStem(document.name)}.lumaprofile`,
        filters: [{ name: 'LumaCast Profile', extensions: ['lumaprofile'] }],
      });
      if (result.canceled || !result.filePath) return false;
      const filePath = path.extname(result.filePath).toLowerCase() === '.lumaprofile' ? result.filePath : `${result.filePath}.lumaprofile`;
      await writeFile(filePath, JSON.stringify(document, null, 2), 'utf8');
      return true;
    }],

    // Settings and recording preferences
    [IPC_CHANNELS.loadAudioSettings, () => audioSettings.load()],
    [IPC_CHANNELS.saveAudioSettings, (_, settings: StreamAudioSettings) => audioSettings.save(settings)],
    [IPC_CHANNELS.loadStreamServiceSettings, () => streamSettings.load()],
    [IPC_CHANNELS.saveStreamServiceSettings, (_, settings: StreamServiceSettings) => streamSettings.save(decodeStreamServiceSettingsPayload(settings))],
    [IPC_CHANNELS.loadRecordingPreferences, () => recordingPreferences.load()],
    [IPC_CHANNELS.saveRecordingFilenameFormat, (_, filenameFormat: string) => recordingPreferences.update({ filenameFormat })],
    [IPC_CHANNELS.chooseRecordingDirectory, async (contents) => {
      const result = await dialog.showOpenDialog(requireWindow(contents), {
        title: 'Choose recording folder',
        properties: ['openDirectory', 'createDirectory'],
      });
      const directory = result.filePaths[0];
      if (result.canceled || !directory) return null;
      return recordingPreferences.update({ directory });
    }],
    [IPC_CHANNELS.useDefaultRecordingDirectory, () => recordingPreferences.update({ directory: '' })],
    [IPC_CHANNELS.listRecoveryFiles, () => recordings.listRecoveryFiles()],
    [IPC_CHANNELS.recoverRecordingFile, (_, name: string) => recordings.recoverFile(name)],
    [IPC_CHANNELS.discardRecoveryFile, (_, name: string) => recordings.discardRecoveryFile(name)],
    [IPC_CHANNELS.showRecordingsFolder, async () => {
      const preferences = await recordingPreferences.load();
      const directory = path.resolve(preferences.directory || app.getPath('videos'));
      await mkdir(directory, { recursive: true }).catch(() => undefined);
      const error = await shell.openPath(directory);
      if (error) throw new Error(error);
    }],

    // Capture and application audio
    [IPC_CHANNELS.listDesktopSources, (_, kind: CaptureKind) => capture.list(requireOneOf(kind, ['screen', 'window'], 'Unsupported capture source type.'))],
    [IPC_CHANNELS.resolveDesktopCapture, (_, kind: CaptureKind, captureId?: string, target?: DesktopCaptureTarget, legacySourceName?: string) => capture.resolve(kind, captureId, target, legacySourceName)],
    [IPC_CHANNELS.prepareDesktopCapture, (contents, sourceId: string, includeSystemAudio: boolean, mode: 'display-media' | 'automatic-restore' = 'display-media') => capture.prepare(contents.id, sourceId, includeSystemAudio, mode)],
    [IPC_CHANNELS.listAudioApplications, () => applicationAudio.list()],
    [IPC_CHANNELS.startApplicationAudioCapture, (contents, sourceId: string, pid: number, executablePath: string, epoch: string) => {
      if (!isApplicationAudioEpoch(epoch) || typeof sourceId !== 'string' || sourceId.length > MAX_SOURCE_ID_LENGTH || !Number.isSafeInteger(pid) || pid < 1
        || typeof executablePath !== 'string' || executablePath.length < 1 || executablePath.length > 32768) {
        throw new Error('Invalid application-audio capture request.');
      }
      return applicationAudio.start(sourceId, contents, pid, executablePath, epoch);
    }],
    [IPC_CHANNELS.startSystemAudioCapture, (contents, sourceId: string, epoch: string) => {
      if (!isApplicationAudioEpoch(epoch)) throw new Error('Invalid system-audio capture request.');
      return applicationAudio.startSystem(audioSourceId(sourceId, 'Invalid system-audio capture request.'), contents, epoch);
    }],
    [IPC_CHANNELS.stopApplicationAudioCapture, (_, sourceId: string) => { applicationAudio.stop(audioSourceId(sourceId, 'Invalid application-audio source ID.')); }],

    // Media import
    [IPC_CHANNELS.importMedia, (_, kind: MediaKind) => mediaAssets.chooseAndImport(requireOneOf(kind, ['image', 'video', 'audio'], 'Unsupported media type.'))],
    [IPC_CHANNELS.importSlideshowImages, (_, maxImages: number) => mediaAssets.chooseAndImportImages(maxImages)],
    [IPC_CHANNELS.importPresentation, () => presentations.chooseAndImport()],
    [IPC_CHANNELS.importDroppedFiles, (_, paths: unknown) => importDroppedFiles(validateDroppedFilePaths(paths), mediaAssets, presentations)],

    // Recording
    [IPC_CHANNELS.remuxRecording, () => recordingRemuxer.remux()],
    [IPC_CHANNELS.openRecording, (_, settings: RecordingOutputSettings) => recordings.open(decodeRecordingOutputSettings(settings))],
    [IPC_CHANNELS.writeRecordingChunk, (_, id: string, track: number, bytes: ArrayBuffer) => recordings.write(recordingId(id), track, bytes)],
    [IPC_CHANNELS.closeRecording, (_, id: string) => recordings.close(recordingId(id))],
    // The renderer names a recording, never a file: main knows where it saved it.
    [IPC_CHANNELS.showRecording, async (_, id: string) => shell.showItemInFolder(await recordings.savedFile(recordingId(id)))],
    [IPC_CHANNELS.canOpenInRecast, () => recordingEditor?.available() ?? false],
    [IPC_CHANNELS.openInRecast, async (_, id: string) => {
      if (!recordingEditor) throw new Error('Recast is not available.');
      await recordingEditor.open(await recordings.savedFile(recordingId(id)));
    }],
    [IPC_CHANNELS.abortRecording, (_, id: string, preserve: unknown) => recordings.abort(recordingId(id), preserve === true)],

    // Streaming and providers
    [IPC_CHANNELS.startStreaming, (_, destination: string, settings: StreamOutputSettings, outputId?: string) => streamOutput.start(destination, decodeStreamOutputSettings(settings), outputId)],
    [IPC_CHANNELS.writeStreamingChunk, (_, id: string, bytes: ArrayBuffer, captureGeneration: unknown, encoded: unknown) => streamOutput.write(streamId(id), bytes, captureGeneration, encoded === true)],
    [IPC_CHANNELS.cancelStreamStart, (_, provider: unknown) => {
      if (provider === 'youtube') return youtubeLive.cancelPendingStart();
      if (provider === 'zoom') return zoomStreaming.cancelPendingStart();
      throw new Error('Invalid streaming provider.');
    }],
    [IPC_CHANNELS.restartStreaming, (_, id: string, captureGeneration: unknown, behind: unknown) => streamOutput.restart(streamId(id), captureGeneration, behind === true)],
    [IPC_CHANNELS.stopStreaming, (_, id: string) => youtubeLive.stopStreaming(streamId(id))],
    [IPC_CHANNELS.getYouTubeAccount, () => youtubeLive.getAccount()],
    [IPC_CHANNELS.connectYouTubeAccount, () => youtubeLive.connect()],
    [IPC_CHANNELS.disconnectYouTubeAccount, () => youtubeLive.disconnect()],
    [IPC_CHANNELS.listYouTubeBroadcasts, () => youtubeLive.listBroadcasts()],
    [IPC_CHANNELS.getYouTubeLiveDetails, (_, broadcastIdValue: unknown) => youtubeLive.getLiveDetails(broadcastIdValue)],
    [IPC_CHANNELS.getYouTubeStreamOptions, () => youtubeLive.getStreamOptions()],
    [IPC_CHANNELS.createYouTubeStream, (_, draft: unknown) => youtubeLive.createBroadcast(decodeYouTubeStreamDraft(draft))],
    [IPC_CHANNELS.applyYouTubeStreamParts, (_, broadcastId: unknown, draft: unknown, parts: unknown, previousPlaylistId: unknown = '') => youtubeLive.applyStreamParts(
      broadcastId, decodeYouTubeStreamDraft(draft), decodeYouTubeStreamParts(parts), requireId(previousPlaylistId, 'Invalid playlist.'))],
    [IPC_CHANNELS.getYouTubeStream, (_, broadcastId: unknown, playlistId: unknown) => youtubeLive.getStream(broadcastId, requireId(playlistId, 'Invalid playlist.'))],
    [IPC_CHANNELS.updateYouTubeStream, (_, broadcastId: unknown, draft: unknown) => youtubeLive.updateBroadcast(broadcastId, decodeYouTubeStreamDraft(draft))],
    [IPC_CHANNELS.chooseYouTubeThumbnail, async (contents) => {
      const result = await dialog.showOpenDialog(requireWindow(contents), {
        title: 'Choose Thumbnail',
        properties: ['openFile'],
        filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png'] }],
      });
      const filePath = result.filePaths[0];
      return result.canceled || !filePath ? null : youtubeThumbnails.openFile(filePath);
    }],
    [IPC_CHANNELS.fetchYouTubeThumbnail, (_, url: unknown) => youtubeThumbnails.download(requireId(url, 'Invalid image address.', 2048))],
    [IPC_CHANNELS.getLastYouTubeThumbnail, () => youtubeThumbnails.getLast()],
    [IPC_CHANNELS.startYouTubeStreaming, (_, broadcastId: string, settings: StreamOutputSettings) => youtubeLive.startBroadcast(broadcastId, decodeStreamOutputSettings(settings))],
    [IPC_CHANNELS.getZoomAccount, () => zoomLive.getAccount()],
    [IPC_CHANNELS.connectZoomAccount, () => zoomLive.connect()],
    [IPC_CHANNELS.disconnectZoomAccount, () => zoomLive.disconnect()],
    [IPC_CHANNELS.listZoomMeetings, () => zoomLive.listMeetings()],
    [IPC_CHANNELS.createZoomMeeting, (_, setup: unknown) => zoomLive.createMeeting(decodeZoomMeetingSetup(setup))],
    [IPC_CHANNELS.getZoomMeeting, (_, meetingId: unknown) => zoomLive.getMeeting(requireId(meetingId, 'Invalid Zoom meeting.', 16))],
    [IPC_CHANNELS.updateZoomMeeting, (_, meetingId: unknown, update: unknown) => zoomLive.updateMeeting(requireId(meetingId, 'Invalid Zoom meeting.', 16), decodeZoomMeetingUpdate(update))],
    [IPC_CHANNELS.startZoomStreaming, (_, meetingId: string, settings: StreamOutputSettings) => zoomStreaming.start(requireId(meetingId, 'Invalid Zoom meeting.', 16), decodeStreamOutputSettings(settings))],
    [IPC_CHANNELS.stopZoomStreaming, (_, id: string) => { zoomStreaming.stop(requireId(id, 'Invalid Zoom streaming session.')); }],

    // Browser sources
    [IPC_CHANNELS.createBrowserSource, (_, id: string, url: string, width: number, height: number, token: string, video?: boolean) => browserSources.create(id, url, width, height, token, video === true)],
    [IPC_CHANNELS.controlOnlineVideo, (_, id: string, command: OnlineVideoCommand) => browserSources.controlVideo(id, command)],
    [IPC_CHANNELS.sendBrowserSourceInput, (_, id: string, input: BrowserSourceInput) => browserSources.sendInput(id, input)],
    [IPC_CHANNELS.setBrowserSourceActivity, (_, id: string, activity: BrowserSourceActivity) => browserSources.setActivity(id, activity)],
    [IPC_CHANNELS.resetBrowserSource, (_, id: string) => browserSources.reset(id)],
    [IPC_CHANNELS.getBrowserSourceAudioCaptureId, (contents, id: string) => browserSources.getAudioCaptureId(id, contents)],
    [IPC_CHANNELS.closeBrowserSource, (_, id: string) => { browserSources.close(requireId(id, 'Invalid browser source.')); }],
  ];
  // A delayed renderer startup must not outlive stopAll on reload or quit.
  // Recording/replay saves in progress still have to finish opening and writing.
  const starts = new Set<string>([IPC_CHANNELS.startStreaming, IPC_CHANNELS.startYouTubeStreaming, IPC_CHANNELS.startZoomStreaming]);
  const handlers: Array<[string, IpcHandler]> = table.map(([channel, run]) => [channel, (event, ...args) => {
      const contents = authorize(event);
      if (starts.has(channel) && dependencies.isClosing?.()) throw new Error('Stream is closing.');
      if (channel === IPC_CHANNELS.openRecording && dependencies.acceptsRecordingOpens?.() === false) throw new Error('Stream is closing.');
      return run(contents, ...args);
    }]);
  for (const [channel, handler] of handlers) ipcMain.handle(channel, handler);
  const acknowledgeBrowserFrame = (event: Electron.IpcMainEvent, id: unknown, sequence: unknown) => {
    try { authorize(event); } catch { return; }
    browserSources.acknowledgeFrame(id, sequence);
  };
  ipcMain.on(IPC_CHANNELS.ackBrowserSourceFrame, acknowledgeBrowserFrame);
  return () => {
    for (const [channel] of handlers) ipcMain.removeHandler(channel);
    ipcMain.removeListener(IPC_CHANNELS.ackBrowserSourceFrame, acknowledgeBrowserFrame);
  };
}

export type { StreamAPI };
