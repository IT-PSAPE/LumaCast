/**
 * Runtime codecs for values that cross a trust boundary (issue #149, parent
 * #114): persisted JSON columns read from SQLite and the deck-bundle
 * import/export wire format. TypeScript types disappear at runtime, so these
 * small local validators are the authoritative boundary that malformed data
 * must not pass. Keep these modules dependency-free; the codec cast is the only
 * place unsafe input is promoted to a typed value.
 *
 * This file is the public barrel; the codecs live in `codecs-*.ts` by domain.
 */

export { CodecError, fail, isRecord, promoteValidated, rejectUnknownKeys } from './codec-core';
export type { CodecContext } from './codec-core';
export { expectString, expectEnum, decodePersisted } from './codecs-primitives';
export { decodeSlideElementPayload, decodeThemeOverrideKeys, decodeSlideElement, decodeSlideElementPayloadJson, decodeSlideBackground, decodeSlideBackgroundJson, decodeOverlayAnimation, decodeOverlayAnimationJson } from './codecs-slides';
export { decodeCuePayload, decodeCuePayloadJson, decodeAutomationSteps, decodeAutomationStepsJson, decodeAutomationStepInputs, findDuplicateStepId, decodeCueCreateInput, decodeCueUpdateInput, decodeAutomationCreateInput, decodeAutomationUpdateInput, decodeTriggerBindingCreateInput, PLAYBACK_SCHEDULE_KINDS, MAX_PLAYBACK_SCHEDULE_DURATION_MS, buildSlideTimingScheduleId, buildAudioSyncScheduleId, decodePlaybackSchedule } from './codecs-automation';
export { BUNDLE_FORMAT, BUNDLE_VERSION, normalizeBundleManifestV1, normalizeBundleManifestV2, decodeBundleManifest } from './codecs-bundles';
export { expectRpcPrimitiveArgs, RPC_MOVE_DIRECTIONS, decodeInlineWindowMenuBounds, MAX_EXPORT_TEXT_FILE_BYTES, decodeExportTextFileInput, decodeSlideCreateInput, decodeSlideNotesUpdateInput, decodeSlideBackgroundUpdateInput, decodeSlideOrderUpdateInput, decodeElementCreateInput, decodeElementUpdateInput, decodeMediaAssetCreateInput, decodeOverlayCreateInput, decodeOverlayUpdateInput, decodeThemeCreateInput, decodeThemeUpdateInput, decodeStageCreateInput, decodeStageUpdateInput, decodeSlideTagCreateInput, decodeSlideTagUpdateInput, decodeSlideTagAssignInput, decodeSlideTag, decodeTimerCreateInput, decodeTimerUpdateInput, decodeTimer, decodeItemCreateInput, decodeLyricBlankSlidesUpdateInput, decodeLyricSaveInput, decodeItemDuplicateInput, decodePlaylistGetInput, decodeItemListInput, decodeItemGetInput, decodeSlideGetInput, decodeMediaAssetListInput, decodeThemeListInput, decodeSearchContentInput, decodeBundleExportOptions, decodeBundleBrokenReferenceDecision } from './codecs-rpc-inputs';
export type { PrimitiveArgSpec } from './codecs-rpc-inputs';
export { sanitizeNdiFrameTelemetry, decodeNdiOutputName, decodeNdiOutputConfigInput, decodeStoredNdiOutputConfigMap } from './codecs-ndi';
export { decodeAppSnapshotShape, decodeSnapshotPatchShape } from './codecs-snapshots';
