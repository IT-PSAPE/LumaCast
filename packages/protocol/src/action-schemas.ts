// Agent-facing parameter schemas for every `ActionId` (issue: agent/MCP
// action surface). `@lumacast/commands`'s `ACTION_METADATA` says what an
// action does and how risky it is; `./action-bindings` says how a
// `site: 'renderer'` action's params reach its executor and how a
// `site: 'main'` action's params map onto the typed IPC contract. Neither
// says what shape an LLM (or any other caller) must actually send. This
// module is that shape, for all 174 ids at once: a decoder (reusing the
// `s.*` combinator from `./schema`, which gets a JSON Schema for free from
// the same declaration) plus the MCP-style tool definitions built from it.
//
// Type-safety drift guard: wherever a `site: 'main'` action's RPC method
// takes a single input object, that action's `params` schema is declared
// `satisfies Schema<TheRpcInputType>` (imported from `./rpc-inputs` or
// `./ipc`) — so a schema that drifts from the real RPC contract fails to
// compile here, not silently at runtime. Two families of exception are
// called out explicitly where they occur:
//
//   - Agent-facing deviations (`Agent<Original>` types defined in this file):
//     everywhere a domain image/video payload or background would carry a
//     session-scoped `src` token, the agent-facing shape carries a stable
//     `assetId` instead — agents only ever see ids they resolved via
//     `media.list`/`overlay.list`/etc., never the opaque managed-media URL.
//   - Positional legacy RPC methods with no named input type (e.g.
//     `createPlaylist(name: string)`) are typed directly against the method's
//     own parameter types; there is no `TheRpcInputType` to satisfy.
//
// Seven ids that were once reserved with a null RPC binding — `slide.render`,
// `slide.renderContactSheet`, `element.setRichText`, `element.group`,
// `element.ungroup`, `element.align`, `element.distribute` — are now
// `site: 'renderer'` and wired to the canvas and render features.
// `./action-bindings`'s `RendererActionParams` mirrors this module's field
// names for those seven exactly; this module remains the field-name source
// of truth for every action's agent-facing shape. `document.extractText`
// stays a `site: 'main'` reserved-looking id with a real RPC binding
// (`agentExtractDocumentText`) behind it.
//
// The per-domain schema declarations live in `action-schemas-*.ts`; this file
// assembles them into `ACTION_SCHEMAS` and the tool definitions.

import { ACTION_METADATA, ACTION_IDS } from '@lumacast/commands';
import type { ActionId, ActionMetadata } from '@lumacast/commands';
import { s } from './schema';
import type { Schema, JsonSchema } from './schema';
import { fail } from './codecs';
import type { CodecContext } from './codecs';
import { cueDeleteSchema, itemApplyThemeSchema, itemCreateSchema, itemDeleteSchema, itemDetachThemeSchema, itemDuplicateSchema, itemGetSchema, itemListSchema, itemMoveSchema, itemRenameSchema, lyricBlankSlidesSchema, automationDeleteSchema, automationSetOrderSchema, mediaDeleteSchema, mediaEnsureDerivativeSchema, mediaImportSchema, mediaListSchema, mediaReplaceSourceSchema, overlayApplyThemeSchema, overlayCreateSchema, overlayDeleteSchema, overlaySetEnabledSchema, overlaySetOrderSchema, overlayUpdateSchema, playlistAddItemSchema, playlistCreateSchema, playlistDeleteSchema, playlistGetSchema, playlistMoveRowSchema, playlistRemoveRowSchema, playlistRenameSchema, playlistSetIconSchema, playlistSetOrderSchema, scheduleDeleteSchema, separatorCreateSchema, separatorRenameSchema, separatorSetColorSchema, slideCreateSchema, slideDeleteSchema, slideDuplicateSchema, slideGetSchema, slideSetOrderSchema, slideUpdateNotesSchema, stageCreateSchema, stageDeleteSchema, stageDuplicateSchema, stageSetOrderSchema, stageUpdateSchema, themeCreateSchema, themeDeleteSchema, themeListSchema, themeSetOrderSchema, themeSyncLinkedItemsSchema, themeUpdateSchema, triggerBindingDeleteSchema } from './action-schemas-library';
import { emptyParamsSchema, idSchema } from './action-schemas-common';
import { elementCreateSchema, elementCreateVariantSchema, elementUpdateSchema, slideUpdateBackgroundSchema } from './action-schemas-elements';
import { cueCreateSchema, cueUpdateSchema, automationCreateSchema, automationUpdateSchema, scheduleSaveSchema, slideTagAssignSchema, slideTagCreateSchema, slideTagUpdateSchema, timerCreateSchema, timerUpdateSchema, triggerBindingCreateSchema } from './action-schemas-automation';
import { clipboardWriteSchema, logsReadSessionSchema, outputSetEnabledSchema, outputUpdateConfigSchema, projectExportBundleSchema, projectImportBundleSchema, projectInspectBundleSchema, projectRestoreBackupSchema, searchContentSchema } from './action-schemas-project';
import { audioArmSchema, audioSeekSchema, audioSetVolumeSchema, cueRunSchema, documentExtractTextSchema, elementAlignSchema, elementDistributeSchema, elementGroupSchema, elementNudgeSchema, elementOptionalTargetSchema, elementRenameSchema, elementSelectManySchema, elementSelectSchema, elementSetRichTextSchema, elementToggleLockSchema, elementToggleVisibilitySchema, elementUngroupSchema, automationRunSchema, mediaLayerSetSchema, navigationBrowseItemSchema, navigationSelectPlaylistEntrySchema, navigationSelectPlaylistSchema, overlayActivateSchema, overlayClearSchema, outputGetLiveSchema, overlaySetModeSchema, previewRenderSchema, slideActivateSchema, slideJumpToSchema, slideRenderContactSheetSchema, slideRenderSchema, slideSelectRangeSchema, slideSelectSchema, stageArmSchema, timerResetSchema, timerStartSchema, timerStopSchema, videoArmSchema, videoSeekSchema, videoSetVolumeSchema, workbenchSetModeSchema, workbenchSetProgramModeSchema, workbenchSetSlideBrowserModeSchema, workbenchTogglePanelSchema } from './action-schemas-renderer';


// ---------------------------------------------------------------------------
// ACTION_SCHEMAS
// ---------------------------------------------------------------------------

export interface ActionSchema {
  params: Schema<unknown>;
}

export const ACTION_SCHEMAS: Readonly<Record<ActionId, ActionSchema>> = {
  // --- Playlists (main) ---
  'playlist.create': { params: playlistCreateSchema },
  'playlist.rename': { params: playlistRenameSchema },
  'playlist.setIcon': { params: playlistSetIconSchema },
  'playlist.delete': { params: playlistDeleteSchema },
  'playlist.setOrder': { params: playlistSetOrderSchema },
  'playlist.list': { params: emptyParamsSchema },
  'playlist.get': { params: playlistGetSchema },
  'playlist.addItem': { params: playlistAddItemSchema },
  'playlist.moveRow': { params: playlistMoveRowSchema },
  'playlist.removeRow': { params: playlistRemoveRowSchema },
  'separator.create': { params: separatorCreateSchema },
  'separator.rename': { params: separatorRenameSchema },
  'separator.setColor': { params: separatorSetColorSchema },
  // --- Items (main) ---
  'item.create': { params: itemCreateSchema },
  'item.duplicate': { params: itemDuplicateSchema },
  'item.rename': { params: itemRenameSchema },
  'item.move': { params: itemMoveSchema },
  'item.delete': { params: itemDeleteSchema },
  'item.list': { params: itemListSchema },
  'item.get': { params: itemGetSchema },
  'item.applyTheme': { params: itemApplyThemeSchema },
  'item.detachTheme': { params: itemDetachThemeSchema },
  'lyric.setBlankSlides': { params: lyricBlankSlidesSchema },
  // --- Slides (main) ---
  'slide.create': { params: slideCreateSchema },
  'slide.duplicate': { params: slideDuplicateSchema },
  'slide.delete': { params: slideDeleteSchema },
  'slide.setOrder': { params: slideSetOrderSchema },
  'slide.updateNotes': { params: slideUpdateNotesSchema },
  'slide.updateBackground': { params: slideUpdateBackgroundSchema },
  'slide.get': { params: slideGetSchema },
  'slideTag.create': { params: slideTagCreateSchema },
  'slideTag.update': { params: slideTagUpdateSchema },
  'slideTag.delete': { params: s.object({ id: idSchema }) },
  'slideTag.assign': { params: slideTagAssignSchema },
  'slideTag.list': { params: emptyParamsSchema },
  'timer.create': { params: timerCreateSchema },
  'timer.update': { params: timerUpdateSchema },
  'timer.delete': { params: s.object({ id: idSchema }) },
  // --- Elements (main) ---
  'element.create': { params: elementCreateSchema },
  'element.createMany': { params: s.object({ inputs: s.array(elementCreateVariantSchema) }) },
  'element.update': { params: elementUpdateSchema },
  'element.updateMany': { params: s.object({ inputs: s.array(elementUpdateSchema) }) },
  'element.delete': { params: s.object({ id: idSchema }) },
  'element.deleteMany': { params: s.object({ ids: s.array(idSchema) }) },
  // --- Media (main) ---
  'media.import': { params: mediaImportSchema },
  'media.delete': { params: mediaDeleteSchema },
  'media.replaceSource': { params: mediaReplaceSourceSchema },
  'media.reclaimLibrary': { params: emptyParamsSchema },
  'media.ensureDerivative': { params: mediaEnsureDerivativeSchema },
  'media.list': { params: mediaListSchema },
  // --- Overlays (main) ---
  'overlay.create': { params: overlayCreateSchema },
  'overlay.update': { params: overlayUpdateSchema },
  'overlay.setEnabled': { params: overlaySetEnabledSchema },
  'overlay.delete': { params: overlayDeleteSchema },
  'overlay.setOrder': { params: overlaySetOrderSchema },
  'overlay.applyTheme': { params: overlayApplyThemeSchema },
  'overlay.list': { params: emptyParamsSchema },
  // --- Themes (main) ---
  'theme.create': { params: themeCreateSchema },
  'theme.update': { params: themeUpdateSchema },
  'theme.delete': { params: themeDeleteSchema },
  'theme.setOrder': { params: themeSetOrderSchema },
  'theme.syncLinkedItems': { params: themeSyncLinkedItemsSchema },
  'theme.list': { params: themeListSchema },
  // --- Stages (main) ---
  'stage.create': { params: stageCreateSchema },
  'stage.update': { params: stageUpdateSchema },
  'stage.delete': { params: stageDeleteSchema },
  'stage.duplicate': { params: stageDuplicateSchema },
  'stage.setOrder': { params: stageSetOrderSchema },
  'stage.list': { params: emptyParamsSchema },
  // --- Automation defs (main) ---
  'cue.create': { params: cueCreateSchema },
  'cue.update': { params: cueUpdateSchema },
  'cue.delete': { params: cueDeleteSchema },
  'cue.list': { params: emptyParamsSchema },
  'automation.create': { params: automationCreateSchema },
  'automation.update': { params: automationUpdateSchema },
  'automation.delete': { params: automationDeleteSchema },
  'automation.setOrder': { params: automationSetOrderSchema },
  'automation.list': { params: emptyParamsSchema },
  'triggerBinding.create': { params: triggerBindingCreateSchema },
  'triggerBinding.delete': { params: triggerBindingDeleteSchema },
  'triggerBinding.list': { params: emptyParamsSchema },
  'schedule.save': { params: scheduleSaveSchema },
  'schedule.delete': { params: scheduleDeleteSchema },
  'schedule.list': { params: emptyParamsSchema },
  // --- Project (main) ---
  'project.getSnapshot': { params: emptyParamsSchema },
  'project.getOverview': { params: emptyParamsSchema },
  'project.search': { params: searchContentSchema },
  'project.exportBundle': { params: projectExportBundleSchema },
  'project.inspectBundle': { params: projectInspectBundleSchema },
  'project.importBundle': { params: projectImportBundleSchema },
  'project.restoreBackup': { params: projectRestoreBackupSchema },
  // --- Output (main) ---
  'output.setEnabled': { params: outputSetEnabledSchema },
  'output.getState': { params: emptyParamsSchema },
  'output.getConfigs': { params: emptyParamsSchema },
  'output.updateConfig': { params: outputUpdateConfigSchema },
  'output.getDiagnostics': { params: emptyParamsSchema },
  // --- System (main) ---
  'clipboard.read': { params: emptyParamsSchema },
  'clipboard.write': { params: clipboardWriteSchema },
  'logs.listSessions': { params: emptyParamsSchema },
  'logs.readSession': { params: logsReadSessionSchema },
  'logs.getCurrentPath': { params: emptyParamsSchema },
  'logs.getSystemMetrics': { params: emptyParamsSchema },
  // --- Reserved for upcoming features (main) ---
  'slide.render': { params: slideRenderSchema },
  'slide.renderContactSheet': { params: slideRenderContactSheetSchema },
  'preview.render': { params: previewRenderSchema },
  'output.getLive': { params: outputGetLiveSchema },
  'document.extractText': { params: documentExtractTextSchema },
  'element.setRichText': { params: elementSetRichTextSchema },
  'element.group': { params: elementGroupSchema },
  'element.ungroup': { params: elementUngroupSchema },
  'element.align': { params: elementAlignSchema },
  'element.distribute': { params: elementDistributeSchema },
  // --- Take/nav (renderer) ---
  'slide.take': { params: emptyParamsSchema },
  'slide.activate': { params: slideActivateSchema },
  'slide.next': { params: emptyParamsSchema },
  'slide.previous': { params: emptyParamsSchema },
  'slide.jumpTo': { params: slideJumpToSchema },
  'slide.select': { params: slideSelectSchema },
  'slide.selectRange': { params: slideSelectRangeSchema },
  // --- Layers (renderer) ---
  'overlay.activate': { params: overlayActivateSchema },
  'overlay.clear': { params: overlayClearSchema },
  'overlay.clearAll': { params: emptyParamsSchema },
  'overlay.setMode': { params: overlaySetModeSchema },
  'mediaLayer.set': { params: mediaLayerSetSchema },
  'mediaLayer.clear': { params: emptyParamsSchema },
  'layer.clearContent': { params: emptyParamsSchema },
  'layer.clearAll': { params: emptyParamsSchema },
  // --- Video transport (renderer) ---
  'video.arm': { params: videoArmSchema },
  'video.clear': { params: emptyParamsSchema },
  'video.play': { params: emptyParamsSchema },
  'video.pause': { params: emptyParamsSchema },
  'video.seek': { params: videoSeekSchema },
  'video.setVolume': { params: videoSetVolumeSchema },
  'video.toggleMute': { params: emptyParamsSchema },
  'video.toggleLoop': { params: emptyParamsSchema },
  'video.next': { params: emptyParamsSchema },
  'video.previous': { params: emptyParamsSchema },
  // --- Audio transport (renderer) ---
  'audio.arm': { params: audioArmSchema },
  'audio.clear': { params: emptyParamsSchema },
  'audio.play': { params: emptyParamsSchema },
  'audio.pause': { params: emptyParamsSchema },
  'audio.seek': { params: audioSeekSchema },
  'audio.setVolume': { params: audioSetVolumeSchema },
  'audio.toggleMute': { params: emptyParamsSchema },
  'audio.toggleLoop': { params: emptyParamsSchema },
  'audio.next': { params: emptyParamsSchema },
  'audio.previous': { params: emptyParamsSchema },
  'audioSync.resume': { params: emptyParamsSchema },
  // --- Stage (renderer) ---
  'stage.arm': { params: stageArmSchema },
  'stage.clear': { params: emptyParamsSchema },
  // --- Timers (renderer) ---
  'timer.list': { params: emptyParamsSchema },
  'timer.start': { params: timerStartSchema },
  'timer.stop': { params: timerStopSchema },
  'timer.reset': { params: timerResetSchema },
  'timer.resetAll': { params: emptyParamsSchema },
  // --- Automation exec (renderer) ---
  'automation.run': { params: automationRunSchema },
  'automation.cancelAll': { params: emptyParamsSchema },
  'cue.run': { params: cueRunSchema },
  // --- Workbench (renderer) ---
  'workbench.setMode': { params: workbenchSetModeSchema },
  'workbench.openSettings': { params: emptyParamsSchema },
  'workbench.togglePanel': { params: workbenchTogglePanelSchema },
  'workbench.setSlideBrowserMode': { params: workbenchSetSlideBrowserModeSchema },
  'workbench.setProgramMode': { params: workbenchSetProgramModeSchema },
  'commandPalette.open': { params: emptyParamsSchema },
  'lyricEditor.open': { params: emptyParamsSchema },
  'editor.saveChanges': { params: emptyParamsSchema },
  // --- Navigation/selection (renderer) ---
  'navigation.selectPlaylist': { params: navigationSelectPlaylistSchema },
  'navigation.selectPlaylistEntry': { params: navigationSelectPlaylistEntrySchema },
  'navigation.browseItem': { params: navigationBrowseItemSchema },
  // --- Element editing (renderer) ---
  'element.select': { params: elementSelectSchema },
  'element.selectMany': { params: elementSelectManySchema },
  'element.clearSelection': { params: emptyParamsSchema },
  'element.copy': { params: emptyParamsSchema },
  'element.cut': { params: emptyParamsSchema },
  'element.paste': { params: emptyParamsSchema },
  'element.duplicateSelection': { params: emptyParamsSchema },
  'element.nudge': { params: elementNudgeSchema },
  'element.bringToFront': { params: elementOptionalTargetSchema },
  'element.sendToBack': { params: elementOptionalTargetSchema },
  'element.bringForward': { params: elementOptionalTargetSchema },
  'element.sendBackward': { params: elementOptionalTargetSchema },
  'element.toggleVisibility': { params: elementToggleVisibilitySchema },
  'element.toggleLock': { params: elementToggleLockSchema },
  'element.rename': { params: elementRenameSchema },
  // --- History (renderer) ---
  'edit.undo': { params: emptyParamsSchema },
  'edit.redo': { params: emptyParamsSchema },
};

// ---------------------------------------------------------------------------
// Decode / tool-definition helpers
// ---------------------------------------------------------------------------

export function decodeActionParams(actionId: ActionId, params: unknown, context: CodecContext): unknown {
  const schema = ACTION_SCHEMAS[actionId];
  if (!schema) fail(context, `unknown action id: ${String(actionId)}`);
  return schema.params.decode(params, context);
}

export interface ActionToolDefinition {
  name: string;
  actionId: ActionId;
  description: string;
  inputSchema: JsonSchema;
}

/**
 * `'playlist.create'` -> `'playlist_create'`. Tool-calling providers restrict
 * names to `[a-zA-Z0-9_-]{1,64}`; every `ActionId` has exactly one `.`
 * separator and no underscores in either segment (see the naming rule in
 * `@lumacast/commands`'s action-registry.ts), so replacing it is lossless.
 */
export function toolNameForAction(actionId: ActionId): string {
  return actionId.replace(/\./g, '_');
}

/** Reverse of `toolNameForAction`; `null` when `name` doesn't name a known action. */
export function actionIdFromToolName(name: string): ActionId | null {
  const dotted = name.replace(/_/g, '.');
  return (ACTION_IDS as readonly string[]).includes(dotted) ? (dotted as ActionId) : null;
}

/**
 * Builds one MCP-style tool definition per `ActionId` that passes `filter`
 * (every id when `filter` is omitted). `description` comes straight from
 * `ACTION_METADATA`; `inputSchema` is `ACTION_SCHEMAS[id].params.toJsonSchema()`.
 */
export function buildActionToolDefinitions(
  filter?: (id: ActionId, meta: ActionMetadata) => boolean,
): ActionToolDefinition[] {
  return ACTION_IDS.filter((id) => (filter ? filter(id, ACTION_METADATA[id]) : true)).map((id) => ({
    name: toolNameForAction(id),
    actionId: id,
    description: ACTION_METADATA[id].description,
    inputSchema: ACTION_SCHEMAS[id].params.toJsonSchema(),
  }));
}

export type { AgentImageElementPayload, AgentVideoElementPayload, AgentGroupElementPayload, AgentSlideElementPayload, AgentSlideElement, AgentElementCreateInput, AgentElementUpdateInput, AgentSlideBackground, AgentSlideBackgroundUpdateInput } from './action-schemas-elements';
export type { AgentOverlayCreateInput, AgentOverlayUpdateInput, AgentThemeCreateInput, AgentThemeUpdateInput, AgentStageCreateInput, AgentStageUpdateInput, AgentMediaImportParams, AgentMediaReplaceSourceParams } from './action-schemas-library';
