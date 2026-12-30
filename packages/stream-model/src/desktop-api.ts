import type { ApplicationAudioConsumer } from './application-audio-transport';
import type {
  YouTubePrivacy, YouTubeStreamDetails, YouTubeStreamDraft, YouTubeStreamOptions, YouTubeStreamPart, YouTubeThumbnail, YouTubeThumbnailResult,
  ZoomMeetingDetails, ZoomMeetingSetup, ZoomMeetingUpdate,
} from './channel-setup';
import { defaultTextFontFamilyForPlatform, defaultVideoEncoderForPlatform, type StreamPlatform } from './platform-capabilities';
import type { StreamServiceId } from './stream-services';
import type { StreamNdiAPI } from './ndi';
import type { OnlineVideoCommand, OnlineVideoState } from './online-video';
import type { StreamPlaylist } from './playlists';
import { DEFAULT_STREAM_APP_NAME } from './projector';
export type CaptureKind = 'screen' | 'window';
export type CaptureCursorMode = 'never' | 'motion' | 'always';
export type SourceKind = 'display' | 'window' | 'camera' | 'microphone' | 'desktop-audio' | 'application-audio' | 'image' | 'slideshow' | 'presentation' | 'media' | 'browser' | 'online-video' | 'text' | 'color' | 'group' | 'scene' | 'ndi' | 'host-feed';
export type MediaKind = 'image' | 'video' | 'audio';
export type RecordingContainer = 'webm' | 'mkv' | 'mp4';
export type AudioMonitoring = 'off' | 'monitor-only' | 'monitor-and-output';

/**
 * File media is audible in the local monitor by default. Capture sources stay
 * closed by default to prevent microphone and device feedback. Persisted source
 * settings always take precedence over this creation/legacy fallback.
 */
export function defaultAudioMonitoring(kind: SourceKind, mediaKind?: MediaKind): AudioMonitoring {
  return kind === 'online-video' || (kind === 'media' && (mediaKind === 'audio' || mediaKind === 'video')) ? 'monitor-and-output' : 'off';
}

export interface StreamAudioSettings {
  monitoringDeviceId: string;
}

export interface StreamRecordingPreferences {
  directory: string;
  filenameFormat: string;
}

export function createDefaultStreamAudioSettings(): StreamAudioSettings {
  return { monitoringDeviceId: '' };
}

/** Defaults for a first run; a format the operator already saved is never rewritten. */
export function createDefaultStreamRecordingPreferences(appName: string = DEFAULT_STREAM_APP_NAME): StreamRecordingPreferences {
  return { directory: '', filenameFormat: `${appName} %CCYY-%MM-%DD %hh-%mm-%ss` };
}
export const CAMERA_RESOLUTION_OPTIONS = [
  { value: 'device-default', label: 'Device Default' },
  { value: '640x360', label: '640 × 360' },
  { value: '854x480', label: '854 × 480' },
  { value: '1280x720', label: '1280 × 720' },
  { value: '1920x1080', label: '1920 × 1080' },
  { value: '2560x1440', label: '2560 × 1440' },
  { value: '3840x2160', label: '3840 × 2160' },
] as const;
export type CameraResolutionPreset = typeof CAMERA_RESOLUTION_OPTIONS[number]['value'];
export const CAMERA_FRAME_RATE_OPTIONS = [15, 24, 25, 30, 50, 60, 120] as const;
export type CameraFrameRatePreset = typeof CAMERA_FRAME_RATE_OPTIONS[number];
export type AudioTrack = 1 | 2 | 3 | 4 | 5 | 6;
export type RecordingTrackId = 0 | AudioTrack;
export const AUDIO_TRACKS: readonly AudioTrack[] = [1, 2, 3, 4, 5, 6];
export type VideoEncoderFamily = 'h264_mf' | 'h264_nvenc' | 'h264_qsv' | 'h264_amf' | 'h264_videotoolbox' | 'libopenh264';
export type VideoRateControlMode = 'cbr' | 'pc_vbr' | 'u_vbr' | 'quality';

export const VIDEO_ENCODER_OPTIONS: ReadonlyArray<{ value: VideoEncoderFamily; label: string }> = [
  { value: 'h264_mf', label: 'Media Foundation' },
  { value: 'h264_nvenc', label: 'NVIDIA NVENC' },
  { value: 'h264_qsv', label: 'Intel Quick Sync' },
  { value: 'h264_amf', label: 'AMD AMF' },
  { value: 'h264_videotoolbox', label: 'Apple VideoToolbox' },
  { value: 'libopenh264', label: 'OpenH264 Software' },
];

export const VIDEO_RATE_CONTROL_OPTIONS: ReadonlyArray<{ value: VideoRateControlMode; label: string }> = [
  { value: 'cbr', label: 'CBR' },
  { value: 'pc_vbr', label: 'Constrained VBR' },
  { value: 'u_vbr', label: 'Unconstrained VBR' },
  { value: 'quality', label: 'Quality-based' },
];

const VIDEO_ENCODER_RATE_CONTROLS: Record<VideoEncoderFamily, readonly VideoRateControlMode[]> = {
  h264_mf: ['cbr', 'pc_vbr', 'u_vbr', 'quality'],
  h264_nvenc: ['cbr', 'pc_vbr', 'u_vbr', 'quality'],
  h264_qsv: ['cbr', 'pc_vbr', 'u_vbr'],
  h264_amf: ['cbr', 'pc_vbr', 'u_vbr', 'quality'],
  h264_videotoolbox: ['cbr', 'pc_vbr', 'u_vbr', 'quality'],
  libopenh264: ['cbr'],
};

export function isVideoEncoderFamily(value: unknown): value is VideoEncoderFamily {
  return typeof value === 'string' && Object.hasOwn(VIDEO_ENCODER_RATE_CONTROLS, value);
}

export function supportsVideoRateControl(encoder: VideoEncoderFamily, mode: VideoRateControlMode): boolean {
  return VIDEO_ENCODER_RATE_CONTROLS[encoder].includes(mode);
}

export function getVideoEncoderRateControlModes(encoder: VideoEncoderFamily): readonly VideoRateControlMode[] {
  return VIDEO_ENCODER_RATE_CONTROLS[encoder];
}

export function normalizeVideoRateControl(encoder: VideoEncoderFamily, mode: VideoRateControlMode): VideoRateControlMode {
  return supportsVideoRateControl(encoder, mode) ? mode : 'cbr';
}

export function isAudioTrack(value: unknown): value is AudioTrack {
  return Number.isInteger(value) && AUDIO_TRACKS.includes(value as AudioTrack);
}

export function normalizeAudioTracks(value: unknown): AudioTrack[] {
  if (!Array.isArray(value)) return [1];
  return [...new Set(value.filter(isAudioTrack))];
}

export interface MediaAsset {
  id: string;
  name: string;
  kind: MediaKind;
  extension: string;
}

export interface DesktopSourceOption {
  id: string;
  name: string;
  kind: CaptureKind;
  thumbnail: string;
  displayId?: string;
  appIconHash?: string;
}

export interface DesktopCaptureTarget {
  kind: CaptureKind;
  name: string;
  displayId?: string;
  appIconHash?: string;
}

export interface AudioApplicationOption {
  pid: number;
  name: string;
  path: string;
}

export interface SourceTransform {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Clockwise rotation in degrees around the source center. */
  rotation?: number;
}

export interface SlideshowImage {
  assetId: string;
  assetExtension: string;
  name: string;
}

export interface ImportedPresentation {
  name: string;
  slides: SlideshowImage[];
  /** Slide numbers, from 1, with visuals that could not be drawn and were left out. */
  incompleteSlides?: number[];
}

/** Slides converted so far while a presentation is imported. */
export interface PresentationProgress {
  done: number;
  total: number;
}

export type DroppedFileImportResult =
  | { kind: 'media'; fileName: string; asset: MediaAsset }
  | { kind: 'presentation'; fileName: string; presentation: ImportedPresentation }
  | { kind: 'error'; fileName: string; message: string };

export type BrowserSourceInput =
  | { type: 'pointer'; action: 'move' | 'down' | 'up'; x: number; y: number; button?: 'left' | 'middle' | 'right'; buttons?: number; clickCount?: number; modifiers?: number }
  | { type: 'wheel'; x: number; y: number; deltaX: number; deltaY: number; modifiers?: number }
  | { type: 'key'; action: 'down' | 'up'; key: string; code: string; text?: string; modifiers?: number };

export interface BrowserSourceActivity {
  active: boolean;
  programActive: boolean;
  resetOnEntry: boolean;
  /** Requested output rate. Electron rounds its offscreen rate to whole frames. */
  frameRate: number;
  /** Online videos only: begin again at the end. */
  loop?: boolean;
}

export interface SourceCrop {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface SourceFilters {
  brightness: number;
  contrast: number;
  saturation: number;
  opacity: number;
  blur: number;
}

export interface AudioFilters {
  gainDb: number;
  noiseSuppression: boolean;
  noiseGate: boolean;
  noiseGateOpenThresholdDb: number;
  noiseGateCloseThresholdDb: number;
  noiseGateAttackMs: number;
  noiseGateHoldMs: number;
  noiseGateReleaseMs: number;
  expander: boolean;
  expanderThresholdDb: number;
  expanderRatio: number;
  expanderAttackMs: number;
  expanderReleaseMs: number;
  compressor: boolean;
  compressorThresholdDb: number;
  compressorRatio: number;
  limiter: boolean;
}

export interface ChromaKeyFilter {
  enabled: boolean;
  keyColor: string;
  similarity: number;
  smoothness: number;
}

export type TextHorizontalAlignment = 'left' | 'center' | 'right';
export type TextVerticalAlignment = 'top' | 'center' | 'bottom';

export interface StreamTextStyle {
  fontFamily: string;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  horizontalAlignment: TextHorizontalAlignment;
  verticalAlignment: TextVerticalAlignment;
  outline: { enabled: boolean; color: string; width: number };
  shadow: { enabled: boolean; color: string; blur: number; offsetX: number; offsetY: number };
  background: { color: string; opacity: number };
}

export function createDefaultTextStyle(platform: StreamPlatform = 'win32'): StreamTextStyle {
  return {
    fontFamily: defaultTextFontFamilyForPlatform(platform), fontSize: 48, bold: true, italic: false,
    horizontalAlignment: 'left', verticalAlignment: 'top',
    outline: { enabled: false, color: '#000000', width: 2 },
    shadow: { enabled: false, color: '#000000', blur: 4, offsetX: 2, offsetY: 2 },
    background: { color: '#000000', opacity: 0 },
  };
}

/** Maximum text length accepted by the project format. */
export const MAX_SOURCE_TEXT_LENGTH = 10000;

export interface StreamSource {
  id: string;
  name: string;
  kind: SourceKind;
  visible: boolean;
  locked?: boolean;
  muted: boolean;
  volume: number;
  balance?: number;
  transform: SourceTransform;
  /** Sources inside a group, kept in the scene's back-to-front stacking order. */
  children?: StreamSource[];
  /** Referenced scene for a reusable Scene source. */
  referencedSceneId?: string;
  crop?: SourceCrop;
  filters?: SourceFilters;
  chromaKey?: ChromaKeyFilter;
  audioFilters?: AudioFilters;
  audioMonitoring?: AudioMonitoring;
  audioTracks?: AudioTrack[];
  captureId?: string;
  /** Input lineage for sources added through Add Existing. Occurrence IDs remain distinct. */
  captureResourceId?: string;
  ndiSourceName?: string;
  ndiUrlAddress?: string;
  /** The picture of the app hosting the studio, by the id that app gave it. */
  hostFeedId?: string;
  applicationPath?: string;
  cursorMode?: CaptureCursorMode;
  deviceId?: string;
  /** Whether a capture source should include its associated audio. */
  captureAudioEnabled?: boolean;
  captureTarget?: DesktopCaptureTarget;
  /** Authored target generation; automatic reconnection preserves it. */
  captureBindingId?: string;
  captureAudioMode?: 'system' | 'application';
  captureAudioApplicationPath?: string;
  /** Explicit audioinput selected for a camera source; never falls back to the default microphone. */
  audioDeviceId?: string;
  cameraResolution?: CameraResolutionPreset;
  cameraFrameRate?: CameraFrameRatePreset;
  url?: string;
  browserAudioEnabled?: boolean;
  assetId?: string;
  assetExtension?: string;
  mediaKind?: MediaKind;
  loop?: boolean;
  restartPlaybackWhenActive?: boolean;
  showNothingWhenPlaybackEnds?: boolean;
  slideshowImages?: SlideshowImage[];
  slideshowIntervalSeconds?: number;
  slideshowLoop?: boolean;
  slideshowAutoAdvance?: boolean;
  /** Distinguishes automatic playback sessions while reusing staged images. */
  slideshowPlaybackId?: string;
  presentationSlides?: SlideshowImage[];
  /** Manual page, or starting page when automatic slideshow playback resumes. */
  slideIndex?: number;
  text?: string;
  textStyle?: StreamTextStyle;
  color?: string;
}

export interface StreamScene {
  id: string;
  name: string;
  sources: StreamSource[];
}

export interface StreamGlobalHotkeys {
  toggleStreaming: string;
  toggleRecording: string;
  toggleReplayBuffer: string;
  saveReplay: string;
}

export type StreamHotkeyAction = keyof StreamGlobalHotkeys | `switchScene:${string}` | `toggleSourceVisibility:${string}`;

export const DEFAULT_STREAM_GLOBAL_HOTKEYS: StreamGlobalHotkeys = {
  toggleStreaming: 'Control+Alt+F9',
  toggleRecording: 'Control+Alt+F10',
  toggleReplayBuffer: 'Control+Alt+F11',
  saveReplay: 'Control+Alt+F12',
};

/** Keep clear of Linux virtual consoles and the Windows debugger's F12 key. */
export function defaultStreamGlobalHotkeysForPlatform(platform: StreamPlatform): StreamGlobalHotkeys {
  if (platform === 'win32') return { ...DEFAULT_STREAM_GLOBAL_HOTKEYS, saveReplay: 'Control+Alt+Shift+F11' };
  if (platform !== 'linux') return { ...DEFAULT_STREAM_GLOBAL_HOTKEYS };
  return {
    toggleStreaming: 'Control+Shift+F9',
    toggleRecording: 'Control+Shift+F10',
    toggleReplayBuffer: 'Control+Shift+F11',
    saveReplay: 'Control+Shift+F12',
  };
}

export interface StreamOutputConfiguration {
  baseWidth: number;
  baseHeight: number;
  width: number;
  height: number;
  frameRate: number;
  streamVideoBitrateKbps: number;
  streamAudioBitrateKbps: number;
  streamAudioTrack: AudioTrack;
  streamRateControl: VideoRateControlMode;
  streamVideoEncoder: VideoEncoderFamily;
  streamEncoderQuality: number;
  streamHardwareEncoding: boolean;
  streamKeyframeIntervalSeconds: number;
  recordingVideoBitrateKbps: number;
  recordingAudioBitrateKbps: number;
  recordingAudioTracks: AudioTrack[];
  recordingContainer: RecordingContainer;
  recordingRateControl: VideoRateControlMode;
  recordingVideoEncoder: VideoEncoderFamily;
  recordingEncoderQuality: number;
  recordingHardwareEncoding: boolean;
  recordingKeyframeIntervalSeconds: number;
}

export interface StreamProject {
  version: 1;
  output: StreamOutputConfiguration;
  studioMode: boolean;
  activeSceneId: string;
  liveSceneId: string;
  hotkeys: StreamGlobalHotkeys;
  sceneSwitchHotkeys: Record<string, string>;
  sourceVisibilityHotkeys: Record<string, string>;
  scenes: StreamScene[];
  /** Ordered scene lists for the Stream studio. Absent in older projects: read it with `readPlaylists`. */
  playlists?: StreamPlaylist[];
  activePlaylistId?: string;
}

export interface SceneCollectionSummary {
  id: string;
  name: string;
}

export interface StreamProfileSummary {
  id: string;
  name: string;
}

export interface StreamProfile extends StreamProfileSummary {
  output: StreamOutputConfiguration;
  hotkeys: StreamGlobalHotkeys;
}

export interface StreamProfileDocument {
  format: 'lumacast-profile';
  version: 1;
  name: string;
  output: StreamOutputConfiguration;
  hotkeys: StreamGlobalHotkeys;
}

export const MAX_STREAM_SCENE_COLLECTIONS = 100;
export const MAX_STREAM_PROFILES = 100;

export interface StreamWorkspace {
  activeCollectionId: string;
  collections: SceneCollectionSummary[];
  activeProfileId: string;
  profiles: StreamProfileSummary[];
  project: StreamProject;
}

/** A scene and everything in it, as much as it takes to choose one. */
export interface StreamSceneSummary {
  id: string;
  name: string;
  /** `audio` when the mixer has a channel for it. */
  sources: { id: string; name: string; audio: boolean }[];
}

/** Shortcut settings available from Cast before the full Stream studio starts. */
export interface StreamShortcutProfile {
  activeCollectionId: string;
  activeProfileId: string;
  hotkeys: StreamGlobalHotkeys;
  sceneSwitchHotkeys: Record<string, string>;
  sourceVisibilityHotkeys: Record<string, string>;
  scenes: StreamSceneSummary[];
  registrationError?: string;
}

export interface StreamOutputSettings {
  width: number;
  height: number;
  frameRate: number;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  rateControl: VideoRateControlMode;
  encoder: VideoEncoderFamily;
  encoderQuality: number;
  hardwareEncoding: boolean;
  keyframeIntervalSeconds: number;
}

export interface RecordingOutputSettings {
  container: RecordingContainer;
  frameRate: number;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  audioTracks: AudioTrack[];
  rateControl: VideoRateControlMode;
  encoder: VideoEncoderFamily;
  encoderQuality: number;
  hardwareEncoding: boolean;
  keyframeIntervalSeconds: number;
}

export interface StreamRuntimeStatus {
  /** Stable destination identifier for independent output monitoring. */
  outputId?: string;
  state: 'connecting' | 'live' | 'stopped' | 'error';
  /** Zoom SDK connection subphase while the output is still connecting. */
  connectionPhase?: 'joining' | 'starting-output';
  /** A live Zoom feed can continue sending while its spotlight is unavailable. */
  zoomSpotlightWarning?: string;
  bitrateKbps?: number;
  /** How much of the programme the service has been sent since it went live. Time without a connection is not in it. */
  liveMs?: number;
  /** Live, but nothing has got through for a moment. */
  notSending?: true;
  /** Sent with a stream key, so nobody says whether the service shows it to viewers. */
  unconfirmed?: true;
  /** Effective video rate of this output's encoder. */
  frameRate?: number;
  /** Frames the encoder reported as dropped since the output started (accumulated across reconnects). */
  droppedFrames?: number;
  /** Frames repeated by the encoder to maintain its output cadence, across reconnects. */
  repeatedFrames?: number;
  message?: string;
  /** Set until the output stops once some video could not be sent. */
  dataLoss?: boolean;
  /** 1-based reconnect attempt while the output is retrying after a dropped connection. */
  reconnectAttempt?: number;
  /** Delay before the next reconnect attempt starts, in milliseconds. */
  nextRetryMs?: number;
  /** Set once the output had to send less than its settings ask for to keep up. */
  reducedBitrateKbps?: number;
  /** What could not keep up. */
  reducedFor?: 'connection' | 'computer';
  /** How much of the programme still waits to be sent, once that is more than usual. */
  behindMs?: number;
  /** A newly spawned encoder needs a fresh MediaRecorder stream with this generation. */
  captureGeneration?: number;
  /** What that stream should be, where the renderer encodes it for the service itself. */
  captureSettings?: StreamOutputSettings;
  /** The encoder could not read the last capture, so the next one should be of another kind. */
  captureUnreadable?: true;
}

export interface RecoveryFile {
  name: string;
  sizeBytes: number;
  modifiedAt: number;
}

/** CPU/memory footprint across the app's processes (main + renderer + GPU) and recording storage, sampled on each call. */
export interface StreamRuntimeStats {
  cpuPercent: number;
  memoryMb: number;
  /** Free space where recordings go, or null when it cannot be read. */
  diskFreeBytes: number | null;
  /** Bytes on disk for the recordings in progress, or null when none is. */
  recordingBytes: number | null;
}

export interface StreamAPI {
  ndi?: StreamNdiAPI;
  /** Host operating system, so the renderer can offer only the capture and encoder paths that exist there. */
  readonly platform: StreamPlatform;
  readClipboardText(): Promise<string>;
  writeClipboardText(text: string): Promise<void>;
  loadProject(): Promise<StreamWorkspace>;
  saveProject(collectionId: string, profileId: string, project: StreamProject): Promise<void>;
  /** closing=true freezes edits and flushes; false resumes edits after a failed or cancelled close. */
  onProjectFlush(listener: (closing: boolean) => Promise<void>): () => void;
  loadAudioSettings(): Promise<StreamAudioSettings>;
  saveAudioSettings(settings: StreamAudioSettings): Promise<void>;
  loadRecordingPreferences(): Promise<StreamRecordingPreferences>;
  saveRecordingFilenameFormat(filenameFormat: string): Promise<StreamRecordingPreferences>;
  chooseRecordingDirectory(): Promise<StreamRecordingPreferences | null>;
  useDefaultRecordingDirectory(): Promise<StreamRecordingPreferences>;
  /** Reveals the configured (or default) recordings folder in the OS file manager. */
  showRecordingsFolder(): Promise<void>;
  /** Hidden `.lumacast-recovery-*.webm` files left in the recordings folder by recordings that failed to finalize. */
  listRecoveryFiles(): Promise<RecoveryFile[]>;
  /** Makes one recovery file a normal, visible `.webm`; resolves to its new file name. */
  recoverRecordingFile(name: string): Promise<string>;
  discardRecoveryFile(name: string): Promise<void>;
  createCollection(name: string, duplicateCurrent: boolean): Promise<StreamWorkspace>;
  activateCollection(id: string): Promise<StreamWorkspace>;
  renameCollection(id: string, name: string): Promise<SceneCollectionSummary[]>;
  deleteCollection(id: string): Promise<StreamWorkspace>;
  importCollection(): Promise<StreamWorkspace | null>;
  exportCollection(id: string): Promise<boolean>;
  createProfile(name: string, duplicateCurrent: boolean): Promise<StreamWorkspace>;
  activateProfile(id: string): Promise<StreamWorkspace>;
  renameProfile(id: string, name: string): Promise<StreamProfileSummary[]>;
  deleteProfile(id: string): Promise<StreamWorkspace>;
  importProfile(): Promise<StreamWorkspace | null>;
  exportProfile(id: string): Promise<boolean>;
  listDesktopSources(kind: CaptureKind): Promise<DesktopSourceOption[]>;
  resolveDesktopCapture(kind: CaptureKind, captureId?: string, target?: DesktopCaptureTarget, legacySourceName?: string): Promise<DesktopSourceOption | null>;
  prepareDesktopCapture(sourceId: string, includeSystemAudio: boolean, mode?: 'display-media' | 'automatic-restore'): Promise<void>;
  listAudioApplications(): Promise<AudioApplicationOption[]>;
  startApplicationAudioCapture(sourceId: string, pid: number, applicationPath: string): Promise<void>;
  /** macOS only: capture the whole system mix through the audio helper; frames arrive on the application-audio port. */
  startSystemAudioCapture(sourceId: string): Promise<void>;
  stopApplicationAudioCapture(sourceId: string): Promise<void>;
  onApplicationAudioFrame(listener: ApplicationAudioConsumer): () => void;
  importMedia(kind: MediaKind): Promise<MediaAsset | null>;
  importSlideshowImages(maxImages: number): Promise<MediaAsset[]>;
  importPresentation(): Promise<ImportedPresentation | null>;
  onPresentationProgress(listener: (progress: PresentationProgress) => void): () => void;
  /** Resolves native dropped File objects in preload, then imports each through managed media stores. */
  importDroppedFiles(files: File[]): Promise<DroppedFileImportResult[]>;
  remuxRecording(): Promise<string | null>;
  openRecording(settings: RecordingOutputSettings): Promise<{ id: string; name: string } | null>;
  writeRecordingChunk(id: string, track: RecordingTrackId, bytes: ArrayBuffer): Promise<void>;
  closeRecording(id: string): Promise<string>;
  /** Shows a recording closed in this session in the OS file manager. */
  showRecording(id: string): Promise<void>;
  /** Whether Recast is installed on this computer and new enough to open files. */
  canOpenInRecast(): Promise<boolean>;
  /** Opens a recording closed in this session in Recast. The recording itself stays as it is. */
  openInRecast(id: string): Promise<void>;
  /** Preserve captured tracks for recovery when a write cannot finish. */
  abortRecording(id: string, preserve?: boolean): Promise<void>;
  startStreaming(destination: string, settings: StreamOutputSettings, outputId?: string): Promise<string>;
  getYouTubeAccount(): Promise<YouTubeAccount | null>;
  connectYouTubeAccount(): Promise<YouTubeAccount>;
  disconnectYouTubeAccount(): Promise<void>;
  listYouTubeBroadcasts(): Promise<YouTubeBroadcast[]>;
  getYouTubeLiveDetails(broadcastId: string): Promise<YouTubeLiveDetails>;
  getYouTubeStreamOptions(): Promise<YouTubeStreamOptions>;
  /** Creates the stream only. `applyYouTubeStreamParts` sets the rest, so a failed part never creates a second stream. */
  createYouTubeStream(draft: YouTubeStreamDraft): Promise<YouTubeBroadcast>;
  /** Sets the given parts and returns the ones that failed. A stream in `previousPlaylistId` leaves it for the draft's playlist. */
  applyYouTubeStreamParts(broadcastId: string, draft: YouTubeStreamDraft, parts: YouTubeStreamPart[], previousPlaylistId?: string): Promise<YouTubeStreamPart[]>;
  /** YouTube cannot say which playlists hold a stream, so only `playlistId` is checked. */
  getYouTubeStream(broadcastId: string, playlistId: string): Promise<YouTubeStreamDetails>;
  updateYouTubeStream(broadcastId: string, draft: YouTubeStreamDraft): Promise<YouTubeBroadcast>;
  /** Opens the file dialog; null when nothing was picked. */
  chooseYouTubeThumbnail(): Promise<YouTubeThumbnailResult | null>;
  fetchYouTubeThumbnail(url: string): Promise<YouTubeThumbnailResult>;
  /** The thumbnail of the last stream created here. */
  getLastYouTubeThumbnail(): Promise<YouTubeThumbnail | null>;
  startYouTubeStreaming(broadcastId: string, settings: StreamOutputSettings): Promise<string>;
  getZoomAccount(): Promise<ZoomAccount | null>;
  connectZoomAccount(): Promise<ZoomAccount>;
  disconnectZoomAccount(): Promise<void>;
  listZoomMeetings(): Promise<ZoomMeeting[]>;
  createZoomMeeting(setup: ZoomMeetingSetup): Promise<ZoomMeeting>;
  getZoomMeeting(meetingId: string): Promise<ZoomMeetingDetails>;
  updateZoomMeeting(meetingId: string, update: ZoomMeetingUpdate): Promise<void>;
  startZoomStreaming(meetingId: string, settings: StreamOutputSettings): Promise<string>;
  stopZoomStreaming(id: string): Promise<void>;
  /** `encoded` media is H.264 as the service should get it. Any other is encoded by the host. */
  writeStreamingChunk(id: string, bytes: ArrayBuffer, captureGeneration?: number, encoded?: boolean): Promise<void>;
  cancelStreamStart(provider: 'youtube' | 'zoom'): Promise<void>;
  /** Starts the output's encoder again and asks for a new capture. `behind` when media came faster than it could be sent, which lowers the bitrate. */
  restartStreaming(id: string, captureGeneration: number, behind: boolean): Promise<void>;
  /** True when this also ended a YouTube stream, which can never be started again. */
  stopStreaming(id: string): Promise<boolean>;
  setGlobalHotkeys(hotkeys: StreamGlobalHotkeys, sceneSwitchHotkeys: Record<string, string>, sourceVisibilityHotkeys: Record<string, string>): Promise<void>;
  onGlobalHotkey(listener: (action: StreamHotkeyAction) => void): () => void;
  onStreamStatus(listener: (status: StreamRuntimeStatus) => void): () => void;
  /** With `video`, opens the video behind the link and resolves once its picture can be shown. */
  createBrowserSource(id: string, url: string, width: number, height: number, sessionToken: string, video?: boolean): Promise<void>;
  controlOnlineVideo(id: string, command: OnlineVideoCommand): Promise<void>;
  onOnlineVideoState(listener: (id: string, state: OnlineVideoState, sessionToken: string) => void): () => void;
  sendBrowserSourceInput(id: string, input: BrowserSourceInput): Promise<void>;
  setBrowserSourceActivity(id: string, activity: BrowserSourceActivity): Promise<void>;
  resetBrowserSource(id: string): Promise<void>;
  /** Returns null when the source navigated while the audio grant was waiting. */
  getBrowserSourceAudioCaptureId(id: string): Promise<string | null>;
  closeBrowserSource(id: string): Promise<void>;
  onBrowserSourceFrame(listener: (id: string, frame: ArrayBuffer, sequence: number, sessionToken: string) => void): () => void;
  /** Releases the host's single outstanding frame after presentation or discard. */
  ackBrowserSourceFrame(id: string, sequence: number): void;
  loadStreamServiceSettings(): Promise<StreamServiceSettings>;
  saveStreamServiceSettings(settings: StreamServiceSettings): Promise<StreamServiceSettings>;
  /** Opens an https URL on youtube.com, studio.youtube.com, twitch.tv, dashboard.twitch.tv, kick.com, or facebook.com in the system browser; the main process rejects every other URL. */
  openExternal(url: string): Promise<void>;
  /** CPU and memory usage across the app's processes, for the status bar; polled at 1Hz while the window is visible. */
  getRuntimeStats(): Promise<StreamRuntimeStats>;
}

export function mediaAssetUrl(id: string, extension: string): string {
  return `stream-media://media/${encodeURIComponent(id)}.${encodeURIComponent(extension)}`;
}

export function createDefaultProject(platform: StreamPlatform = 'win32'): StreamProject {
  const sceneId = crypto.randomUUID();
  const videoEncoder = defaultVideoEncoderForPlatform(platform);
  return {
    version: 1,
    output: {
      baseWidth: 1920,
      baseHeight: 1080,
      width: 1920,
      height: 1080,
      frameRate: 30,
      streamVideoBitrateKbps: 6000,
      streamAudioBitrateKbps: 160,
      streamAudioTrack: 1,
      streamRateControl: 'cbr',
      streamVideoEncoder: videoEncoder,
      streamEncoderQuality: 60,
      streamHardwareEncoding: false,
      streamKeyframeIntervalSeconds: 2,
      recordingVideoBitrateKbps: 8000,
      recordingAudioBitrateKbps: 160,
      recordingAudioTracks: [1],
      recordingContainer: 'webm',
      recordingRateControl: 'cbr',
      recordingVideoEncoder: videoEncoder,
      recordingEncoderQuality: 60,
      recordingHardwareEncoding: false,
      recordingKeyframeIntervalSeconds: 2,
    },
    studioMode: true,
    activeSceneId: sceneId,
    liveSceneId: sceneId,
    hotkeys: defaultStreamGlobalHotkeysForPlatform(platform),
    sceneSwitchHotkeys: {},
    sourceVisibilityHotkeys: {},
    scenes: [{ id: sceneId, name: 'Scene 1', sources: [] }],
  };
}

export interface YouTubeAccount {
  channelId: string;
  channelTitle: string;
}

export interface YouTubeBroadcast {
  id: string;
  title: string;
  description: string;
  scheduledStartTime: string;
  status: string;
  privacy: YouTubePrivacy;
  thumbnailUrl: string;
}

export type YouTubeLiveHealth = 'waiting' | 'excellent' | 'warning' | 'error';

export interface YouTubeLiveNotice {
  severity: 'warning' | 'error' | 'info';
  title: string;
  description: string;
  type: string;
}

/** Read-only YouTube details for one broadcast, limited to fields exposed by the Data API. */
export interface YouTubeLiveDetails {
  title: string | null;
  currentViewers: number | null;
  viewCount: number | null;
  health: YouTubeLiveHealth;
  notices: YouTubeLiveNotice[];
}

export interface YouTubeBroadcastDraft {
  title: string;
  description: string;
  privacy: YouTubePrivacy;
  broadcastId: string;
  scheduledStartTime: string;
  /** The last stream created here, which the next one starts from. */
  lastStream: YouTubeStreamDraft | null;
}

export interface ZoomAccount {
  userId: string;
  displayName: string;
  email: string;
  /** False for an account connected before LumaCast asked to change meetings. Reconnecting grants it. */
  canEditMeetings: boolean;
}

export interface ZoomMeeting {
  id: string;
  topic: string;
  startTime: string;
  durationMinutes: number;
  status: string;
  /** Where people join; '' when Zoom gave none. */
  joinUrl: string;
}

export interface ZoomMeetingDraft {
  selectedMeetingId: string;
  topic: string;
  startTime: string;
  durationMinutes: number;
  /** The last meeting created here, which the next one starts from. Its passcode is never kept. */
  lastMeeting: ZoomMeetingSetup | null;
}

export interface StreamServiceSettings {
  service: StreamServiceId;
  serverId: string;
  customServer: string;
  streamKey: string;
  /** Destination that owns the displayed key. A changed destination cannot reuse it. */
  streamKeyDestination: string;
  /** Keys indexed by their preset server or exact custom server URL. */
  streamKeys: Record<string, string>;
  /** An older shared key had no reliable destination and must be entered again. */
  legacyKeyNeedsReentry: boolean;
  youtube: YouTubeBroadcastDraft;
  zoom: ZoomMeetingDraft;
}

export function createDefaultStreamServiceSettings(): StreamServiceSettings {
  return {
    service: 'youtube',
    serverId: 'primary',
    customServer: '',
    streamKey: '',
    streamKeyDestination: 'youtube:primary',
    streamKeys: {},
    legacyKeyNeedsReentry: false,
    youtube: { title: '', description: '', privacy: 'unlisted', broadcastId: '', scheduledStartTime: '', lastStream: null },
    zoom: { selectedMeetingId: '', topic: '', startTime: '', durationMinutes: 60, lastMeeting: null },
  };
}
