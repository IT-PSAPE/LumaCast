import type { Id } from '@lumacast/kernel';
import type { Cue, Automation, PlaybackSchedule, TriggerBinding } from '@lumacast/automation';
import type { ItemRef, ItemType, LyricBlankSlideMode, MediaAssetType, SlideTag, ThemeOwnerType } from '@lumacast/composition';
import type {
  CueCreateInput,
  CueUpdateInput,
  BundleExportSelection,
  ElementCreateInput,
  ElementUpdateInput,
  ExportTextFileInput,
  ItemListInput,
  ItemGetInput,
  LyricBlankSlidesUpdateInput,
  AutomationCreateInput,
  AutomationUpdateInput,
  MediaAssetCreateInput,
  MediaAssetListInput,
  OverlayCreateInput,
  OverlayUpdateInput,
  PlaylistGetInput,
  SearchContentInput,
  SlideBackgroundUpdateInput,
  SlideCreateInput,
  SlideGetInput,
  SlideNotesUpdateInput,
  SlideOrderUpdateInput,
  SlideTagAssignInput,
  SlideTagCreateInput,
  SlideTagUpdateInput,
  StageCreateInput,
  StageUpdateInput,
  ThemeCreateInput,
  ThemeListInput,
  ThemeUpdateInput,
  TimerCreateInput,
  TimerUpdateInput,
  TriggerBindingCreateInput,
} from './rpc-inputs';
import type {
  AppSnapshot,
  BundleExportEstimate,
  BundleImportInput,
  BundleImportResult,
  BundleInspection,
  ItemDetail,
  ItemSummary,
  MediaAssetSummary,
  OverlaySummary,
  PlaylistDetail,
  PlaylistSummary,
  ProjectOverview,
  SearchResult,
  SlideDetail,
  StageSummary,
  ThemeSummary,
} from './rpc-results';
import type {
  SessionActionResult,
  SessionAnswerJoinInput,
  SessionAnswerRoleInput,
  SessionAssignRoleInput,
  SessionEventPayloads,
  SessionJoinInput,
  SessionLiveIntent,
  SessionLiveState,
  SessionPerformedInput,
  SessionRequestRoleInput,
  SessionAccount,
  SessionCancelInviteInput,
  SessionDeclineInviteInput,
  SessionInviteInput,
  SessionSetNameInput,
  SessionStartInput,
  SessionState,
  SessionStreamFrame,
} from './session';
import type {
  LogReadResult,
  LogSessionSummary,
  NdiDiagnostics,
  NdiFrameRelease,
  NdiFrameTelemetry,
  NdiOutputConfig,
  NdiOutputConfigMap,
  NdiOutputName,
  NdiOutputState,
  SystemFigures,
  SystemMetricsSnapshot,
} from './ndi-observability';
import type { SnapshotPatch } from './snapshot-patch';
import type { ProjectBackup } from './project-backup';
import type { AgentActionCancelledEvent, AgentActionRequest, AgentActionResponse, AgentBatchEvent } from './agent-actions';
import type { AgentConfig, AgentSettingsUpdate, AgentCredentialStatus, AgentModelInfo } from './agent';
import type { AgentThread, AgentThreadCreateInput, AgentThreadSummary } from './agent-threads';
import type {
  AgentAttachFilesInput,
  AgentAttachFilesResult,
  AgentCopyMcpInstructionInput,
  AgentDocumentText,
  AgentExtractDocumentInput,
  AgentFilesystemRootInput,
  AgentImportMediaInput,
  AgentListModelsInput,
  AgentMcpEnabledInput,
  AgentMcpStatus,
  AgentModelValidation,
  AgentProviderInput,
  AgentRenameThreadInput,
  AgentReplaceMediaSourceInput,
  AgentSendMessageInput,
  AgentSetCredentialInput,
  AgentSetCredentialResult,
  AgentSetPermissionsInput,
  AgentSetThreadModelInput,
  AgentThreadEvent,
  AgentThreadIdInput,
  AgentUseProviderAppInput,
  AgentValidateModelInput,
} from './agent-runtime';
import type { AppMenuCommandId, AppMenuState } from '@lumacast/commands';

export interface RpcError {
  message: string;
}

// Canonical request/response contract (issue #151): one typed map keyed by
// operation name, each entry carrying its input tuple, output type, and
// serialized error category. Every operation here corresponds to exactly one
// non-frame channel in `IPC` below (see the completeness assertion near the
// bottom of this file, next to `NDI_FRAME_CHANNEL_NAMES`). This is the single
// source of truth main, preload, and the renderer round-trip against. It
// deliberately excludes events/subscriptions (`NdiEventPayloads`,
// `AppMenuEventPayloads`) and frame/message channels (`NdiFrameChannels`)
// below — those are separate maps and must never be folded into this one.
//
// Managed media (issue #159): every `src` field crossing this contract — on
// `MediaAsset`, on a `SlideBackground`, on an image/video element payload, and
// the `src` argument of `getAudioCoverArt` — carries an opaque **managed media
// id** in the form `cast-media://<id>`, never a filesystem path. Main mints
// those ids on the way out and resolves them on the way in
// (`app/main/media-capability.ts`); the renderer treats them as opaque URLs it
// may render or hand back, and never constructs or parses one. The single
// exception is a file the user just selected in a native dialog or dropped on
// the window: that short-lived import capability travels inbound as a raw
// `cast-media://<encoded path>` string and is deliberately not generalized
// into the managed-id mechanism.
//
// #219 item-model refactor: there is no collection concept, no library
// concept, and no unified "deck item" concept left on this surface (decisions
// D1/D3/D4). Presentation/Lyric are independent entities with per-table
// reorder ops; `ItemType`/`ItemRef` is the wire vocabulary wherever an
// operation structurally needs "one of presentation | lyric";
// playlist groups are gone — a playlist is a flat, ordered row list where a
// row is either an item entry or a separator (decision D5).
interface RpcMethodSignatures {
  readClipboardText: () => Promise<string>;
  writeClipboardText: (text: string) => Promise<void>;
  getInlineWindowMenuItems: () => Promise<InlineWindowMenuItem[]>;
  setWindowTheme: (theme: 'light' | 'dark') => Promise<void>;
  popupInlineWindowMenu: (menuId: string, bounds: InlineWindowMenuBounds) => Promise<void>;
  updateAppMenuState: (state: AppMenuState) => Promise<void>;
  getSnapshot: () => Promise<AppSnapshot>;
  applySnapshotPatch: (patch: SnapshotPatch) => Promise<SnapshotPatch>;
  restoreFromSnapshot: (snapshot: AppSnapshot) => Promise<AppSnapshot>;
  chooseBundleExportPath: (suggestedName: string) => Promise<string | null>;
  chooseBundleImportPath: () => Promise<string | null>;
  chooseImportReplacementMediaPath: (kind: MediaAssetType) => Promise<string | null>;
  exportBundle: (filePath: string, selection: BundleExportSelection) => Promise<{ filePath: string; contentCount: number }>;
  /** What `exportBundle` would write: the number of things and roughly how many bytes. */
  estimateBundleExport: (selection: BundleExportSelection) => Promise<BundleExportEstimate>;
  /** Save-dialog-and-write in one round trip for a small renderer-generated text file (e.g. the audio-sync editor's lyric export). `null` when the user cancels the dialog. */
  exportTextFile: (input: ExportTextFileInput) => Promise<{ path: string } | null>;
  inspectImportBundle: (filePath: string) => Promise<BundleInspection>;
  finalizeImportBundle: (filePath: string, input: BundleImportInput) => Promise<BundleImportResult>;
  listCues: () => Promise<Cue[]>;
  createCue: (input: CueCreateInput) => Promise<SnapshotPatch>;
  updateCue: (input: CueUpdateInput) => Promise<SnapshotPatch>;
  deleteCue: (id: Id) => Promise<SnapshotPatch>;
  listAutomations: () => Promise<Automation[]>;
  createAutomation: (input: AutomationCreateInput) => Promise<SnapshotPatch>;
  updateAutomation: (input: AutomationUpdateInput) => Promise<SnapshotPatch>;
  deleteAutomation: (id: Id) => Promise<SnapshotPatch>;
  listTriggerBindings: () => Promise<TriggerBinding[]>;
  createTriggerBinding: (input: TriggerBindingCreateInput) => Promise<SnapshotPatch>;
  deleteTriggerBinding: (id: Id) => Promise<SnapshotPatch>;
  listPlaybackSchedules: () => Promise<PlaybackSchedule[]>;
  savePlaybackSchedule: (schedule: PlaybackSchedule) => Promise<SnapshotPatch>;
  deletePlaybackSchedule: (id: Id) => Promise<SnapshotPatch>;
  listSlideTags: () => Promise<SlideTag[]>;
  createSlideTag: (input: SlideTagCreateInput) => Promise<SnapshotPatch>;
  updateSlideTag: (input: SlideTagUpdateInput) => Promise<SnapshotPatch>;
  deleteSlideTag: (id: Id) => Promise<SnapshotPatch>;
  assignSlideTags: (input: SlideTagAssignInput) => Promise<SnapshotPatch>;
  createTimer: (input: TimerCreateInput) => Promise<SnapshotPatch>;
  updateTimer: (input: TimerUpdateInput) => Promise<SnapshotPatch>;
  deleteTimer: (id: Id) => Promise<SnapshotPatch>;
  createPlaylist: (name: string) => Promise<SnapshotPatch>;
  // Separator CRUD (decision D5): a separator is a plain divider row inside
  // the flat playlist row list — it keeps its own label and color and never
  // collapses. Replaces the 9 `*PlaylistGroup*`/`*DeckItemToGroup*` channels.
  createSeparator: (playlistId: Id, label: string) => Promise<SnapshotPatch>;
  renameSeparator: (id: Id, label: string) => Promise<SnapshotPatch>;
  setSeparatorColor: (id: Id, colorKey: string | null) => Promise<SnapshotPatch>;
  movePlaylist: (id: Id, direction: 'up' | 'down') => Promise<SnapshotPatch>;
  // Position-based row ops (decision D5): operate on any row of a playlist's
  // flat, ordered row list — an item entry or a separator alike — identified
  // by the row's own id, never by a group. `removePlaylistRow` is the
  // explicit successor to today's `movePlaylistEntryToGroup(entryId, null)`
  // ("remove"); it detaches the row from its playlist without touching the
  // underlying Presentation/Lyric it may reference.
  movePlaylistRow: (rowId: Id, newOrder: number) => Promise<SnapshotPatch>;
  removePlaylistRow: (rowId: Id) => Promise<SnapshotPatch>;
  // Attach an EXISTING item to a playlist as a new row (successor to
  // `addDeckItemToGroup`; `createItem`'s playlistId/position only covers
  // placement at creation time). Appends when `position` is omitted.
  addItemToPlaylist: (playlistId: Id, itemRef: ItemRef, position?: number) => Promise<SnapshotPatch>;
  createPresentation: (title: string) => Promise<SnapshotPatch>;
  createLyric: (title: string) => Promise<SnapshotPatch>;
  createSlide: (input: SlideCreateInput) => Promise<SnapshotPatch>;
  duplicateSlide: (slideId: Id) => Promise<SnapshotPatch>;
  deleteSlide: (slideId: Id) => Promise<SnapshotPatch>;
  updateSlideNotes: (input: SlideNotesUpdateInput) => Promise<SnapshotPatch>;
  updateSlideBackground: (input: SlideBackgroundUpdateInput) => Promise<SnapshotPatch>;
  setSlideOrder: (input: SlideOrderUpdateInput) => Promise<SnapshotPatch>;
  setPlaylistOrder: (playlistId: Id, newOrder: number) => Promise<SnapshotPatch>;
  // Absolute-position list reorders, one per list panel that can be dragged.
  // All four take the drop index in the visible list and clamp out-of-range
  // targets, matching setPlaylistOrder/movePlaylistRow's remove-then-insert
  // semantics. `setOverlayOrder`/`setAutomationOrder` became possible with the v28
  // `list-order-index` migration; stages and themes have had an order column
  // since v8/v4 but nothing ever wrote it after creation.
  setOverlayOrder: (overlayId: Id, newOrder: number) => Promise<SnapshotPatch>;
  setStageOrder: (stageId: Id, newOrder: number) => Promise<SnapshotPatch>;
  setThemeOrder: (themeId: Id, themeType: ThemeOwnerType, newOrder: number) => Promise<SnapshotPatch>;
  setAutomationOrder: (automationId: Id, newOrder: number) => Promise<SnapshotPatch>;
  createElement: (input: ElementCreateInput) => Promise<SnapshotPatch>;
  createElementsBatch: (inputs: ElementCreateInput[]) => Promise<SnapshotPatch>;
  updateElement: (input: ElementUpdateInput) => Promise<SnapshotPatch>;
  updateElementsBatch: (inputs: ElementUpdateInput[]) => Promise<SnapshotPatch>;
  deleteElement: (id: Id) => Promise<SnapshotPatch>;
  deleteElementsBatch: (ids: Id[]) => Promise<SnapshotPatch>;
  createMediaAsset: (asset: MediaAssetCreateInput) => Promise<SnapshotPatch>;
  deleteMediaAsset: (id: Id) => Promise<SnapshotPatch>;
  updateMediaAssetSrc: (id: Id, src: string) => Promise<SnapshotPatch>;
  reclaimMediaLibrary: () => Promise<MediaLibraryReclaimResult>;
  ensureMediaDerivative: (assetId: Id) => Promise<EnsureMediaDerivativeResult>;
  uploadMediaDerivativeFallback: (
    assetId: Id,
    generationToken: string,
    sourceFingerprint: string,
    bytes: Uint8Array,
  ) => Promise<EnsureMediaDerivativeResult>;
  createOverlay: (overlay: OverlayCreateInput) => Promise<SnapshotPatch>;
  updateOverlay: (input: OverlayUpdateInput) => Promise<SnapshotPatch>;
  setOverlayEnabled: (overlayId: Id, enabled: boolean) => Promise<SnapshotPatch>;
  deleteOverlay: (overlayId: Id) => Promise<SnapshotPatch>;
  createTheme: (input: ThemeCreateInput) => Promise<SnapshotPatch>;
  updateTheme: (input: ThemeUpdateInput) => Promise<SnapshotPatch>;
  // `themeType` selects which of the three per-owner theme tables `themeId`
  // lives in (decision D2) — theme ids are independent per table, so the
  // table can never be inferred from the id alone.
  deleteTheme: (themeId: Id, themeType: ThemeOwnerType) => Promise<SnapshotPatch>;
  applyThemeToItem: (themeId: Id, itemRef: ItemRef) => Promise<SnapshotPatch>;
  detachThemeFromItem: (itemRef: ItemRef) => Promise<SnapshotPatch>;
  // `itemType` scopes the sync to one item table (presentation/lyric);
  // overlay themes have no linked-item concept to sync.
  syncThemeToLinkedItems: (themeId: Id, itemType: ItemType) => Promise<SnapshotPatch>;
  applyThemeToOverlay: (themeId: Id, overlayId: Id) => Promise<SnapshotPatch>;
  createItem: (input: ItemCreateInput) => Promise<ItemCreateResult>;
  duplicateItem: (input: ItemDuplicateInput) => Promise<ItemDuplicateResult>;
  createStage: (input: StageCreateInput) => Promise<SnapshotPatch>;
  updateStage: (input: StageUpdateInput) => Promise<SnapshotPatch>;
  deleteStage: (stageId: Id) => Promise<SnapshotPatch>;
  duplicateStage: (stageId: Id) => Promise<SnapshotPatch>;
  renamePlaylist: (id: Id, name: string) => Promise<SnapshotPatch>;
  setPlaylistIcon: (id: Id, icon: string | null) => Promise<SnapshotPatch>;
  renamePresentation: (id: Id, title: string) => Promise<SnapshotPatch>;
  renameLyric: (id: Id, title: string) => Promise<SnapshotPatch>;
  setLyricBlankSlides: (input: LyricBlankSlidesUpdateInput) => Promise<SnapshotPatch>;
  // Saves a whole lyric (create or update) in one repository transaction.
  saveLyric: (input: LyricSaveInput) => Promise<LyricSaveResult>;
  // Per-type reorder (decision D1): each of the two item tables keeps its
  // own `order_index` sequence — there is no cross-type "deck order" left to
  // reorder within, so the old `moveDeckItem` splits one-for-one per table.
  movePresentation: (id: Id, direction: 'up' | 'down') => Promise<SnapshotPatch>;
  moveLyric: (id: Id, direction: 'up' | 'down') => Promise<SnapshotPatch>;
  deletePlaylist: (id: Id) => Promise<SnapshotPatch>;
  deletePresentation: (id: Id) => Promise<SnapshotPatch>;
  deleteLyric: (id: Id) => Promise<SnapshotPatch>;
  setNdiOutputEnabled: (name: NdiOutputName, enabled: boolean) => Promise<NdiOutputState>;
  getNdiOutputState: () => Promise<NdiOutputState>;
  getNdiOutputConfigs: () => Promise<NdiOutputConfigMap>;
  updateNdiOutputConfig: (name: NdiOutputName, config: Partial<NdiOutputConfig>) => Promise<NdiOutputConfigMap>;
  getNdiDiagnostics: () => Promise<NdiDiagnostics>;
  getAudioCoverArt: (src: string) => Promise<string | null>;
  // Observability
  obsListLogSessions: () => Promise<LogSessionSummary[]>;
  obsReadLogSession: (filePath: string, offset: number, limit: number) => Promise<LogReadResult>;
  obsGetCurrentLogPath: () => Promise<string | null>;
  obsOpenLogFolder: () => Promise<void>;
  obsGetSystemMetrics: () => Promise<SystemMetricsSnapshot>;
  getSystemFigures: () => Promise<SystemFigures>;
  /**
   * Restores a validated project backup (#146). The pre-recovery database is
   * never deleted: the active database is retained as a timestamped
   * `*.prerecovery-*.sqlite` sibling and the result carries its path. This is
   * deliberately NOT routine Undo — it is a distinct channel that returns a
   * full snapshot instead of a `SnapshotPatch`.
   */
  restoreProjectBackup: (backup: ProjectBackup) => Promise<ProjectRestoreResult>;
  // Read projections (issue: read-projection RPC surface): selective,
  // paginated, name-resolvable reads alongside the mutation operations
  // above. Before these, the only general read was `getSnapshot()`,
  // returning the entire database. Every operation here is read-only and
  // returns plain data — see rpc-results.ts's header comment for why
  // `src`/`thumbnailSrc` never cross this boundary.
  listPlaylists: () => Promise<PlaylistSummary[]>;
  getPlaylist: (input: PlaylistGetInput) => Promise<PlaylistDetail>;
  listItems: (input: ItemListInput) => Promise<ItemSummary[]>;
  getItem: (input: ItemGetInput) => Promise<ItemDetail>;
  getSlide: (input: SlideGetInput) => Promise<SlideDetail>;
  listMediaAssets: (input: MediaAssetListInput) => Promise<MediaAssetSummary[]>;
  listThemes: (input: ThemeListInput) => Promise<ThemeSummary[]>;
  listOverlays: () => Promise<OverlaySummary[]>;
  listStages: () => Promise<StageSummary[]>;
  getProjectOverview: () => Promise<ProjectOverview>;
  searchContent: (input: SearchContentInput) => Promise<SearchResult[]>;
  // Agent action dispatch (agent/MCP execution gate): the renderer's answer to
  // one `AGENT_ACTION_EVENTS.request` it was sent. This is the only leg of the
  // action protocol that is request/response — the three channels below it are
  // one-way events. See `agent-actions.ts` for why the renderer executes.
  agentRespondAction: (response: AgentActionResponse) => Promise<void>;
  // In-app agent runtime. The model loop, the provider
  // credentials, and every agent-originated filesystem read live in main;
  // these are the renderer's controls over them. `agentSendMessage` returns
  // as soon as the run is accepted — its output streams over
  // `AGENT_EVENTS.threadEvent`, because a run can take minutes and an
  // `ipcRenderer.invoke` round trip cannot.
  agentListThreads: () => Promise<AgentThreadSummary[]>;
  agentGetThread: (input: AgentThreadIdInput) => Promise<AgentThread | null>;
  agentCreateThread: (input: AgentThreadCreateInput) => Promise<AgentThread>;
  // A deleted thread can be put back with `agentRestoreThread` until LumaCast quits.
  agentDeleteThread: (input: AgentThreadIdInput) => Promise<void>;
  agentRestoreThread: (input: AgentThreadIdInput) => Promise<AgentThreadSummary>;
  agentRenameThread: (input: AgentRenameThreadInput) => Promise<AgentThreadSummary>;
  agentSetThreadModel: (input: AgentSetThreadModelInput) => Promise<AgentThreadSummary>;
  agentSendMessage: (input: AgentSendMessageInput) => Promise<{ runId: string }>;
  // Runs the last message again after a failed reply, replacing that reply.
  agentRetryMessage: (input: AgentThreadIdInput) => Promise<{ runId: string }>;
  agentAttachFiles: (input: AgentAttachFilesInput) => Promise<AgentAttachFilesResult>;
  agentStopGeneration: (input: AgentThreadIdInput) => Promise<void>;
  agentGetConfig: () => Promise<AgentConfig>;
  agentUpdateConfig: (update: AgentSettingsUpdate) => Promise<AgentConfig>;
  agentSetPermissions: (input: AgentSetPermissionsInput) => Promise<AgentConfig>;
  agentGetCredentialStatus: () => Promise<AgentCredentialStatus[]>;
  agentSetCredential: (input: AgentSetCredentialInput) => Promise<AgentSetCredentialResult>;
  agentDeleteCredential: (input: AgentProviderInput) => Promise<AgentCredentialStatus[]>;
  // The provider's own app on this computer. Signing in opens that app's own
  // sign-in and resolves once it finishes.
  agentUseProviderApp: (input: AgentUseProviderAppInput) => Promise<AgentCredentialStatus[]>;
  agentSignInProviderApp: (input: AgentProviderInput) => Promise<AgentCredentialStatus[]>;
  agentListModels: (input: AgentListModelsInput) => Promise<AgentModelInfo[]>;
  agentValidateModel: (input: AgentValidateModelInput) => Promise<AgentModelValidation>;
  /** Opens a directory picker; `null` when the user cancelled. */
  agentGrantFilesystemRoot: () => Promise<AgentConfig | null>;
  agentRevokeFilesystemRoot: (input: AgentFilesystemRootInput) => Promise<AgentConfig>;
  // The three filesystem-reading agent actions. They take a raw path rather
  // than a `cast-media:` import capability precisely because no user gesture
  // produced them: main authorizes the path against
  // `filesystem.allowedRoots` before reading a single byte.
  agentImportMedia: (input: AgentImportMediaInput) => Promise<SnapshotPatch>;
  agentReplaceMediaSource: (input: AgentReplaceMediaSourceInput) => Promise<SnapshotPatch>;
  agentExtractDocumentText: (input: AgentExtractDocumentInput) => Promise<AgentDocumentText>;
  agentGetMcpStatus: () => Promise<AgentMcpStatus>;
  agentSetMcpEnabled: (input: AgentMcpEnabledInput) => Promise<AgentMcpStatus>;
  agentCopyMcpInstruction: (input: AgentCopyMcpInstructionInput) => Promise<void>;
  agentResetMcpKey: () => Promise<AgentMcpStatus>;
  // Multi-operator sessions (#260). State arrives through `onSessionState`.
  sessionGetState: () => Promise<SessionState>;
  /**
   * Starts looking for sessions and people, and lets others on the network see this operator's name and id
   * from now on. What is found arrives in the session state.
   */
  sessionDiscover: () => Promise<SessionAccount>;
  sessionSetName: (input: SessionSetNameInput) => Promise<void>;
  sessionStart: (input: SessionStartInput) => Promise<void>;
  sessionJoin: (input: SessionJoinInput) => Promise<void>;
  /** Cancels joining, leaves as a client, or ends the session for everyone as the host. */
  sessionLeave: () => Promise<void>;
  /** Host: ask people to join. They are let in without asking again. */
  sessionInvite: (input: SessionInviteInput) => Promise<void>;
  sessionCancelInvite: (input: SessionCancelInviteInput) => Promise<void>;
  sessionDeclineInvite: (input: SessionDeclineInviteInput) => Promise<void>;
  sessionAnswerJoin: (input: SessionAnswerJoinInput) => Promise<void>;
  sessionAssignRole: (input: SessionAssignRoleInput) => Promise<void>;
  sessionRequestRole: (input: SessionRequestRoleInput) => Promise<void>;
  sessionAnswerRole: (input: SessionAnswerRoleInput) => Promise<void>;
  /** Saves the project copy kept after a takeover as a backup file. False when the user cancelled. */
  sessionSaveCopy: () => Promise<boolean>;
  sessionDiscardCopy: () => Promise<void>;
  /** Client: ask the host to run a live action. */
  sessionSendLive: (intent: SessionLiveIntent) => Promise<SessionActionResult>;
  /** Client: ask the host to run a `RemoteStudioCommand`. */
  sessionSendStream: (command: unknown) => Promise<SessionActionResult>;
  /** Host: the outcome of a `perform` event. */
  sessionPerformed: (input: SessionPerformedInput) => Promise<void>;
  /** Host: publish what is live. */
  sessionPublishLive: (state: SessionLiveState) => Promise<void>;
  /** Host: publish a `RemoteStudioState`, or null when the studio is not running. */
  sessionPublishStream: (state: unknown) => Promise<void>;
  sessionPublishStreamFrame: (frame: SessionStreamFrame) => Promise<void>;
  /** Client: start or stop receiving the host's Stream pictures. */
  sessionWatchStream: (watching: boolean) => Promise<void>;
}

// The canonical operation map: derived mechanically from
// `RpcMethodSignatures` (not hand-transcribed) so it can never drift from the
// signatures above. `input` is the positional argument tuple, `output` is the
// resolved (unwrapped) promise value, and `error` is the serialized error
// category every main-process handler currently produces (see
// `app/main/ipc.ts`'s `safeHandle`, which always rejects with a plain
// `Error(message)`). A future operation needing a distinguished error union
// can override `error` without touching any other entry's shape.
export type RpcOperations = {
  [K in keyof RpcMethodSignatures]: {
    input: Parameters<RpcMethodSignatures[K]>;
    output: Awaited<ReturnType<RpcMethodSignatures[K]>>;
    error: RpcError;
  };
};

export type RpcSurface = {
  [K in keyof RpcOperations]: (...args: RpcOperations[K]['input']) => Promise<RpcOperations[K]['output']>;
};

// Event/subscription contracts (main -> renderer, one-way). Kept as maps
// separate from `RpcOperations`: these are not request/response operations
// and must never be folded into the RPC surface above.
export interface NdiEventPayloads {
  outputStateChanged: NdiOutputState;
  diagnosticsChanged: NdiDiagnostics;
  frameReleased: NdiFrameRelease;
}

export interface AppMenuEventPayloads {
  command: { commandId: AppMenuCommandId; source: 'menu' | 'accelerator' };
}

export interface MediaDerivativeEventPayloads {
  progress: MediaDerivativeProgress;
}

export interface MediaLibraryEventPayloads {
  progress: MediaLibraryProgress;
}

export interface PersistenceProgress {
  operation: string;
  phase: string;
  completed?: number;
  total?: number;
}

export interface PersistenceEventPayloads {
  progress: PersistenceProgress;
}

// Agent action dispatch (main -> renderer, one-way). `request` is answered out
// of band by the `agentRespondAction` RPC above rather than by a return value,
// because a request can sit at a permission prompt for as long as the user
// takes to answer it.
export interface AgentActionEventPayloads {
  request: AgentActionRequest;
  batch: AgentBatchEvent;
  cancelled: AgentActionCancelledEvent;
}

// In-app agent runtime events (main -> renderer, one-way). A run's output is
// streamed rather than returned, and the MCP host's status changes without
// anyone asking.
export interface AgentEventPayloads {
  threadEvent: AgentThreadEvent;
  mcpStatus: AgentMcpStatus;
}

type Subscribe<T> = (callback: (payload: T) => void) => () => void;

type EventSurface = {
  onNdiOutputStateChanged: Subscribe<NdiEventPayloads['outputStateChanged']>;
  onNdiDiagnosticsChanged: Subscribe<NdiEventPayloads['diagnosticsChanged']>;
  onNdiFrameReleased: Subscribe<NdiEventPayloads['frameReleased']>;
  onAppMenuCommand: Subscribe<AppMenuEventPayloads['command']>;
  onMediaDerivativeProgress: Subscribe<MediaDerivativeEventPayloads['progress']>;
  onMediaLibraryProgress: Subscribe<MediaLibraryEventPayloads['progress']>;
  onPersistenceProgress: Subscribe<PersistenceEventPayloads['progress']>;
  onAgentActionRequest: Subscribe<AgentActionEventPayloads['request']>;
  onAgentBatch: Subscribe<AgentActionEventPayloads['batch']>;
  onAgentActionCancelled: Subscribe<AgentActionEventPayloads['cancelled']>;
  onAgentThreadEvent: Subscribe<AgentEventPayloads['threadEvent']>;
  onAgentMcpStatus: Subscribe<AgentEventPayloads['mcpStatus']>;
  onSessionState: Subscribe<SessionEventPayloads['state']>;
  onSessionLive: Subscribe<SessionEventPayloads['live']>;
  onSessionProject: Subscribe<SessionEventPayloads['project']>;
  onSessionPerform: Subscribe<SessionEventPayloads['perform']>;
  onSessionStream: Subscribe<SessionEventPayloads['stream']>;
  onSessionStreamFrame: Subscribe<SessionEventPayloads['streamFrame']>;
  onSessionStreamWatched: Subscribe<SessionEventPayloads['streamWatched']>;
};

// High-frequency frame/message channel contracts (renderer -> main, one-way,
// fire-and-forget via `ipcRenderer.send`/`ipcMain.on` rather than
// invoke/handle). Kept separate from both `RpcOperations` and the event
// payloads above: these intentionally skip the request/response round trip
// for latency, and their direction is the opposite of the event maps.
export interface NdiFrameChannels {
  publishNdiGpuScene: import('./ndi-gpu').NdiGpuSceneSnapshot;
  requestNdiFrameTransport: { name: NdiOutputName };
  // Direct audio transport uses the same one-shot MessagePort handoff as the
  // frame transport, carrying planar float32 audio instead of pixels.
  requestNdiAudioTransport: { name: NdiOutputName };
  sendNdiFrame: { name: NdiOutputName; buffer: ArrayBuffer; width: number; height: number; telemetry?: NdiFrameTelemetry };
  sendNdiAudio: { name: NdiOutputName; buffer: ArrayBuffer; sampleRate: number; channels: number; samplesPerChannel: number };
}

type NdiFrameSurface = {
  publishNdiGpuScene: (snapshot: import('./ndi-gpu').NdiGpuSceneSnapshot) => void;
  requestNdiFrameTransport: (name: NdiOutputName) => void;
  requestNdiAudioTransport: (name: NdiOutputName) => void;
  sendNdiFrame: (
    name: NdiOutputName,
    buffer: ArrayBuffer,
    width: number,
    height: number,
    telemetry?: NdiFrameTelemetry,
  ) => void;
  sendNdiAudio: (
    name: NdiOutputName,
    samples: Float32Array,
    sampleRate: number,
    channels: number,
    samplesPerChannel: number,
  ) => void;
};

// Bridge-local utilities that never cross a channel at all (no main round
// trip): `platform` is a value snapshotted at preload load, and
// `getPathForFile` is a synchronous `webUtils` call. Neither belongs in
// `RpcOperations` or either channel map above.
interface MainUtilApi {
  platform: NodeJS.Platform;
  getPathForFile: (file: File) => string;
}

// MainApi is the canonical shape of the whole `castApi` bridge exposed by
// preload (issue #151): the RPC surface derived from `RpcOperations`,
// intersected with the event subscriptions, frame-channel senders, and the
// two non-channel utilities above. `app/main/preload.ts` asserts its
// implementation object `satisfies MainApi`, so an extra, missing, or
// mistyped member fails compilation there. `app/renderer/env.d.ts` types
// `window.castApi` as `MainApi`, so existing renderer call sites stay typed
// against exactly this shape.
export type MainApi = RpcSurface & EventSurface & NdiFrameSurface & MainUtilApi;

// #219 item-model refactor decision D8: replaces `DeckItemCreateWithThemeInput`
// — no `collectionId`/`groupId` (collections and library-grouped playlists
// are gone), and playlist placement happens at creation time via the
// optional `playlistId`/`position` pair rather than a separate group-add
// call.
export interface ItemCreateInput {
  type: ItemType;
  title?: string;
  themeId?: Id | null;
  playlistId?: Id | null;
  position?: number;
  blankSlideMode?: LyricBlankSlideMode;
}

// Atomic item creation returns the created item's id explicitly so the
// renderer never has to infer it by diffing entity arrays before/after the
// mutation.
export interface ItemCreateResult {
  itemId: Id;
  patch: SnapshotPatch;
}

/** One slide of a lyric save. */
export interface LyricSaveSlideInput {
  /** The stored slide to keep. Null or omitted creates a slide. */
  id?: Id | null;
  /** Omit for a retained slide to leave its authored text and formatting untouched. Required for new slides. */
  text?: string;
  /** The resolved text element to edit on a retained slide whose theme is unchanged. */
  textElementId?: Id;
}

/**
 * Saves a whole lyric, create or update, in one repository transaction
 * (all or nothing).
 */
export interface LyricSaveInput {
  /** The lyric to update. Null or omitted creates one. */
  lyricId?: Id | null;
  /** Revision captured when editing opened. Required when updating a lyric. */
  expectedRevision?: string;
  title: string;
  themeId: Id | null;
  blankSlideMode: LyricBlankSlideMode;
  /** The complete, ordered list of slides. Stored slides left out are deleted. */
  slides: LyricSaveSlideInput[];
  /** New lyrics only. */
  playlistId?: Id | null;
  position?: number;
}

export interface LyricSaveResult {
  itemId: Id;
  patch: SnapshotPatch;
}

// Both current item families support whole-item duplication.
export interface ItemDuplicateInput {
  type: 'presentation' | 'lyric';
  id: Id;
}

// Mirrors ItemCreateResult: whole-item duplication (#103) returns the
// duplicate's id explicitly so the renderer never has to infer it by
// diffing entity arrays before/after the mutation.
export interface ItemDuplicateResult {
  itemId: Id;
  patch: SnapshotPatch;
}

// Result of restoring a project backup (#146): the promoted snapshot plus the
// path of the retained pre-recovery database file (never deleted).
export interface ProjectRestoreResult {
  snapshot: AppSnapshot;
  retainedDatabasePath: string;
}

export type MediaDerivativeStatus = 'ready' | 'needs-upload' | 'missing' | 'failed';

export interface MediaDerivativeProgress {
  active: number;
  queued: number;
  completed: number;
  total: number;
  failed: number;
  statusText: string | null;
  patch?: SnapshotPatch;
}

// Progress for the background pass that copies assets imported before the
// media library existed into it (`MediaLibraryService.adoptExistingAssets`
// in app/main/media-library.ts). `copied`/`total` count assets, not bytes:
// the pass processes one asset at a time and there is no way to know total
// bytes up front without stat-ing every pending source first.
export interface MediaLibraryProgress {
  copied: number;
  total: number;
  statusText: string | null;
  patch?: SnapshotPatch;
  /** Managed URL before adoption, for rebasing history after concurrent edits. */
  previousSrc?: string;
}

// What an explicit reclaim removed. Nothing in the media library is ever
// deleted implicitly, so this is only ever the result of the user
// asking for the space back.
export interface MediaLibraryReclaimResult {
  removedFiles: number;
  freedBytes: number;
  keptFiles: number;
}

export interface EnsureMediaDerivativeResult {
  assetId: Id;
  status: MediaDerivativeStatus;
  patch?: SnapshotPatch;
  generationToken?: string;
  sourceFingerprint?: string;
}

export interface InlineWindowMenuItem {
  id: string;
  label: string;
}

export interface InlineWindowMenuBounds {
  x: number;
  y: number;
}

export const IPC = {
  readClipboardText: 'cast:readClipboardText',
  writeClipboardText: 'cast:writeClipboardText',
  getInlineWindowMenuItems: 'cast:getInlineWindowMenuItems',
  setWindowTheme: 'cast:setWindowTheme',
  popupInlineWindowMenu: 'cast:popupInlineWindowMenu',
  updateAppMenuState: 'cast:updateAppMenuState',
  getSnapshot: 'cast:getSnapshot',
  applySnapshotPatch: 'cast:applySnapshotPatch',
  restoreFromSnapshot: 'cast:restoreFromSnapshot',
  chooseBundleExportPath: 'cast:chooseBundleExportPath',
  chooseBundleImportPath: 'cast:chooseBundleImportPath',
  chooseImportReplacementMediaPath: 'cast:chooseImportReplacementMediaPath',
  exportBundle: 'cast:exportBundle',
  estimateBundleExport: 'cast:estimateBundleExport',
  exportTextFile: 'cast:exportTextFile',
  inspectImportBundle: 'cast:inspectImportBundle',
  finalizeImportBundle: 'cast:finalizeImportBundle',
  listCues: 'cast:listCues',
  createCue: 'cast:createCue',
  updateCue: 'cast:updateCue',
  deleteCue: 'cast:deleteCue',
  listAutomations: 'cast:listAutomations',
  createAutomation: 'cast:createAutomation',
  updateAutomation: 'cast:updateAutomation',
  deleteAutomation: 'cast:deleteAutomation',
  listTriggerBindings: 'cast:listTriggerBindings',
  createTriggerBinding: 'cast:createTriggerBinding',
  deleteTriggerBinding: 'cast:deleteTriggerBinding',
  listPlaybackSchedules: 'cast:listPlaybackSchedules',
  savePlaybackSchedule: 'cast:savePlaybackSchedule',
  deletePlaybackSchedule: 'cast:deletePlaybackSchedule',
  listSlideTags: 'cast:listSlideTags',
  createSlideTag: 'cast:createSlideTag',
  updateSlideTag: 'cast:updateSlideTag',
  deleteSlideTag: 'cast:deleteSlideTag',
  assignSlideTags: 'cast:assignSlideTags',
  createTimer: 'cast:createTimer',
  updateTimer: 'cast:updateTimer',
  deleteTimer: 'cast:deleteTimer',
  createPlaylist: 'cast:createPlaylist',
  createSeparator: 'cast:createSeparator',
  renameSeparator: 'cast:renameSeparator',
  setSeparatorColor: 'cast:setSeparatorColor',
  movePlaylist: 'cast:movePlaylist',
  movePlaylistRow: 'cast:movePlaylistRow',
  removePlaylistRow: 'cast:removePlaylistRow',
  addItemToPlaylist: 'cast:addItemToPlaylist',
  createPresentation: 'cast:createPresentation',
  createLyric: 'cast:createLyric',
  createSlide: 'cast:createSlide',
  duplicateSlide: 'cast:duplicateSlide',
  deleteSlide: 'cast:deleteSlide',
  updateSlideNotes: 'cast:updateSlideNotes',
  updateSlideBackground: 'cast:updateSlideBackground',
  setSlideOrder: 'cast:setSlideOrder',
  setPlaylistOrder: 'cast:setPlaylistOrder',
  setOverlayOrder: 'cast:setOverlayOrder',
  setStageOrder: 'cast:setStageOrder',
  setThemeOrder: 'cast:setThemeOrder',
  setAutomationOrder: 'cast:setAutomationOrder',
  createElement: 'cast:createElement',
  createElementsBatch: 'cast:createElementsBatch',
  updateElement: 'cast:updateElement',
  updateElementsBatch: 'cast:updateElementsBatch',
  deleteElement: 'cast:deleteElement',
  deleteElementsBatch: 'cast:deleteElementsBatch',
  createMediaAsset: 'cast:createMediaAsset',
  deleteMediaAsset: 'cast:deleteMediaAsset',
  updateMediaAssetSrc: 'cast:updateMediaAssetSrc',
  reclaimMediaLibrary: 'cast:reclaimMediaLibrary',
  ensureMediaDerivative: 'cast:ensureMediaDerivative',
  uploadMediaDerivativeFallback: 'cast:uploadMediaDerivativeFallback',
  createOverlay: 'cast:createOverlay',
  updateOverlay: 'cast:updateOverlay',
  setOverlayEnabled: 'cast:setOverlayEnabled',
  deleteOverlay: 'cast:deleteOverlay',
  createTheme: 'cast:createTheme',
  updateTheme: 'cast:updateTheme',
  deleteTheme: 'cast:deleteTheme',
  applyThemeToItem: 'cast:applyThemeToItem',
  detachThemeFromItem: 'cast:detachThemeFromItem',
  syncThemeToLinkedItems: 'cast:syncThemeToLinkedItems',
  applyThemeToOverlay: 'cast:applyThemeToOverlay',
  createItem: 'cast:createItem',
  duplicateItem: 'cast:duplicateItem',
  createStage: 'cast:createStage',
  updateStage: 'cast:updateStage',
  deleteStage: 'cast:deleteStage',
  duplicateStage: 'cast:duplicateStage',
  renamePlaylist: 'cast:renamePlaylist',
  setPlaylistIcon: 'cast:setPlaylistIcon',
  renamePresentation: 'cast:renamePresentation',
  renameLyric: 'cast:renameLyric',
  setLyricBlankSlides: 'cast:setLyricBlankSlides',
  saveLyric: 'cast:saveLyric',
  movePresentation: 'cast:movePresentation',
  moveLyric: 'cast:moveLyric',
  deletePlaylist: 'cast:deletePlaylist',
  deletePresentation: 'cast:deletePresentation',
  deleteLyric: 'cast:deleteLyric',
  getAudioCoverArt: 'cast:getAudioCoverArt',
  setNdiOutputEnabled: 'ndi:setOutputEnabled',
  getNdiOutputState: 'ndi:getOutputState',
  getNdiOutputConfigs: 'ndi:getOutputConfigs',
  updateNdiOutputConfig: 'ndi:updateOutputConfig',
  getNdiDiagnostics: 'ndi:getDiagnostics',
  requestNdiFrameTransport: 'ndi:requestFrameTransport',
  publishNdiGpuScene: 'ndi:publishGpuScene',
  requestNdiAudioTransport: 'ndi:requestAudioTransport',
  sendNdiFrame: 'ndi:sendFrame',
  sendNdiAudio: 'ndi:sendAudio',
  restoreProjectBackup: 'cast:restoreProjectBackup',
  obsListLogSessions: 'obs:listLogSessions',
  obsReadLogSession: 'obs:readLogSession',
  obsGetCurrentLogPath: 'obs:getCurrentLogPath',
  obsOpenLogFolder: 'obs:openLogFolder',
  obsGetSystemMetrics: 'obs:getSystemMetrics',
  getSystemFigures: 'system:getFigures',
  listPlaylists: 'cast:listPlaylists',
  getPlaylist: 'cast:getPlaylist',
  listItems: 'cast:listItems',
  getItem: 'cast:getItem',
  getSlide: 'cast:getSlide',
  listMediaAssets: 'cast:listMediaAssets',
  listThemes: 'cast:listThemes',
  listOverlays: 'cast:listOverlays',
  listStages: 'cast:listStages',
  getProjectOverview: 'cast:getProjectOverview',
  searchContent: 'cast:searchContent',
  agentRespondAction: 'agent:respondAction',
  agentListThreads: 'agent:listThreads',
  agentGetThread: 'agent:getThread',
  agentCreateThread: 'agent:createThread',
  agentDeleteThread: 'agent:deleteThread',
  agentRestoreThread: 'agent:restoreThread',
  agentRenameThread: 'agent:renameThread',
  agentSetThreadModel: 'agent:setThreadModel',
  agentSendMessage: 'agent:sendMessage',
  agentRetryMessage: 'agent:retryMessage',
  agentAttachFiles: 'agent:attachFiles',
  agentStopGeneration: 'agent:stopGeneration',
  agentGetConfig: 'agent:getConfig',
  agentUpdateConfig: 'agent:updateConfig',
  agentSetPermissions: 'agent:setPermissions',
  agentGetCredentialStatus: 'agent:getCredentialStatus',
  agentSetCredential: 'agent:setCredential',
  agentDeleteCredential: 'agent:deleteCredential',
  agentUseProviderApp: 'agent:useProviderApp',
  agentSignInProviderApp: 'agent:signInProviderApp',
  agentListModels: 'agent:listModels',
  agentValidateModel: 'agent:validateModel',
  agentGrantFilesystemRoot: 'agent:grantFilesystemRoot',
  agentRevokeFilesystemRoot: 'agent:revokeFilesystemRoot',
  agentImportMedia: 'agent:importMedia',
  agentReplaceMediaSource: 'agent:replaceMediaSource',
  agentExtractDocumentText: 'agent:extractDocumentText',
  agentGetMcpStatus: 'agent:getMcpStatus',
  agentSetMcpEnabled: 'agent:setMcpEnabled',
  agentCopyMcpInstruction: 'agent:copyMcpInstruction',
  agentResetMcpKey: 'agent:resetMcpKey',
  sessionGetState: 'session:getState',
  sessionDiscover: 'session:discover',
  sessionSetName: 'session:setName',
  sessionStart: 'session:start',
  sessionJoin: 'session:join',
  sessionLeave: 'session:leave',
  sessionInvite: 'session:invite',
  sessionCancelInvite: 'session:cancelInvite',
  sessionDeclineInvite: 'session:declineInvite',
  sessionAnswerJoin: 'session:answerJoin',
  sessionAssignRole: 'session:assignRole',
  sessionRequestRole: 'session:requestRole',
  sessionAnswerRole: 'session:answerRole',
  sessionSaveCopy: 'session:saveCopy',
  sessionDiscardCopy: 'session:discardCopy',
  sessionSendLive: 'session:sendLive',
  sessionSendStream: 'session:sendStream',
  sessionPerformed: 'session:performed',
  sessionPublishLive: 'session:publishLive',
  sessionPublishStream: 'session:publishStream',
  sessionPublishStreamFrame: 'session:publishStreamFrame',
  sessionWatchStream: 'session:watchStream',
} as const;

export const NDI_EVENTS = {
  outputStateChanged: 'ndi:outputStateChanged',
  diagnosticsChanged: 'ndi:diagnosticsChanged',
  frameReleased: 'ndi:frameReleased',
} as const;

export const NDI_FRAME_TRANSPORT_PORT_CHANNEL = 'ndi:frameTransportPort';
export const NDI_AUDIO_TRANSPORT_PORT_CHANNEL = 'ndi:audioTransportPort';

export const APP_MENU_EVENTS = {
  command: 'app-menu:command',
} as const;

export const MEDIA_DERIVATIVE_EVENTS = {
  progress: 'media-derivatives:progress',
} as const;

export const MEDIA_LIBRARY_EVENTS = {
  progress: 'media-library:progress',
} as const;

export const PERSISTENCE_EVENTS = {
  progress: 'persistence:progress',
} as const;

export const AGENT_ACTION_EVENTS = {
  request: 'agent:actionRequest',
  batch: 'agent:batch',
  cancelled: 'agent:actionCancelled',
} as const;

export const AGENT_EVENTS = {
  threadEvent: 'agent:threadEvent',
  mcpStatus: 'agent:mcpStatus',
} as const;

export const SESSION_EVENTS = {
  state: 'session:event:state',
  live: 'session:event:live',
  project: 'session:event:project',
  perform: 'session:event:perform',
  stream: 'session:event:stream',
  streamFrame: 'session:event:streamFrame',
  streamWatched: 'session:event:streamWatched',
} as const satisfies Record<keyof SessionEventPayloads, string>;

export const PERSISTENCE_CHANNELS = {
  subscribe: 'persistence:subscribe',
} as const;

// ---------------------------------------------------------------------------
// Each non-frame IPC channel must have a corresponding RpcOperations entry.
export const NDI_FRAME_CHANNEL_NAMES = ['publishNdiGpuScene', 'requestNdiFrameTransport', 'requestNdiAudioTransport', 'sendNdiFrame', 'sendNdiAudio'] as const satisfies readonly (keyof typeof IPC)[];

type FrameChannelName = (typeof NDI_FRAME_CHANNEL_NAMES)[number];
type RpcChannelName = Exclude<keyof typeof IPC, FrameChannelName>;

/** Every request/response operation name (all `IPC` keys except the frame channels). */
export const RPC_CHANNEL_NAMES = (Object.keys(IPC) as (keyof typeof IPC)[]).filter(
  (name): name is RpcChannelName => !(NDI_FRAME_CHANNEL_NAMES as readonly string[]).includes(name),
);

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type AssertTrue<T extends true> = T;

// Fails to compile the moment an `IPC` channel (other than a frame channel)
// is added, removed, or renamed without a matching change to
// `RpcOperations`, or vice versa.
export type RpcOperationsMatchIpcChannels = AssertTrue<Equal<keyof RpcOperations, RpcChannelName>>;
