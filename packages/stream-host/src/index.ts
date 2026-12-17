// Public entry of @lumacast/stream-host: the main-process pieces an app composes. Electron main process only.
export { ApplicationAudioCapture } from './application-audio-capture';
export { applyApplicationMenu } from './application-menu';
export { allowsSpeakerSelection } from './audio-output-permissions';
export { AudioSettingsStore } from './audio-settings-store';
export { BrowserSourceManager } from './browser-sources';
export { CollectionBundleStore } from './collection-bundles';
export { createStreamHost, EMBEDDED_EXCLUDED_CHANNELS, STREAM_HOST_SCHEMES } from './create-stream-host';
export type {
  StreamHost, StreamHostEnvironment, StreamHostOptions, StreamHostOverrides, StreamHostPermissions,
  StreamHostResources, StreamHostServiceContext, StreamHostServices,
} from './create-stream-host';
export { DesktopCaptureController } from './desktop-capture';
export { GlobalHotkeyManager } from './global-hotkeys';
export { resolveStreamHostResources } from './host-resources';
export type { StreamHostResourceOptions } from './host-resources';
export { registerStreamIpc } from './ipc';
export { confirmLiveQuit } from './live-quit-policy';
export { MEDIA_SCHEME, MEDIA_SCHEME_PRIVILEGES, MediaAssetStore } from './media-assets';
export { configureMediaEngine } from './media-engine-path';
export type { MediaEngineLocation } from './media-engine-path';
export { registerNdiIpc } from './ndi-bridge';
export { hardenPopupWebContents } from './popup-policy';
export { PresentationImporter } from './presentation-import';
export { duplicateProject } from './project-store-support';
export { ProjectStore } from './project-store';
export { killActiveRecordingFinalizers } from './recording-finalizer';
export { RecordingPreferencesStore } from './recording-preferences-store';
export { RecordingRemuxer } from './recording-remuxer';
export { RecordingStore } from './recording-store';
export { ShutdownCoordinator } from './shutdown-coordinator';
export { decodeSource } from './source-decoder';
export { StreamOutput } from './stream-output';
export { StreamSettingsStore } from './stream-settings-store';
export { attachUnloadGate } from './unload-gate';
export type { UnloadGateDependencies } from './unload-gate';
export { WorkspaceShutdown } from './workspace-shutdown';
export { YouTubeLiveService } from './youtube-live';
export { ZoomLiveService } from './zoom-live';
export { ZoomSdkStreaming } from './zoom-sdk-streaming';
export type { ZoomSdkPaths } from './zoom-sdk-streaming';
