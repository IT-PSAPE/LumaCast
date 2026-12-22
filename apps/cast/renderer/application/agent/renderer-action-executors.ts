// Execution for every `site: 'renderer'` action — the live-show and workbench
// verbs that exist only here and have no RPC method behind them.
//
// This is the agent's counterpart to `use-app-menu.ts`: one exhaustive switch
// over a canonical id, dispatching into the contexts the provider tree already
// exposes. It holds no state and mounts nothing; the hook owns the queue, the
// permissions, and the response, and hands this function a snapshot of the
// contexts it needs.
//
// Parameters arrive as `unknown` from a model, so they are decoded with the
// action's schema (`ACTION_SCHEMAS`, the same decoder main applies before it
// forwards a request) before any executor touches a context. A validation
// failure throws `InvalidActionParamsError`, which the dispatcher answers as
// `denied: 'invalid-params'` — distinct from an action that ran and failed.
import type { Id } from '@lumacast/kernel';
import type { AlignEdge, AlignTarget, DistributeAxis, SlideElement } from '@lumacast/composition';
import { buildRichBodyFromRuns, readVisualPayload, richBodyFromPlainText } from '@lumacast/composition';
import type { PresentationLayerKey } from '@lumacast/playback';
import { CodecError, decodeActionParams, type RendererActionId, type RendererActionParams } from '@lumacast/protocol';
import { admitLive, settleLive } from '../../contexts/session/session-store';
import { SlideRenderError, renderContactSheet, renderSlideToImage } from '../../rendering/slide-render';
import type { useCast } from '../../contexts/app-context';
import type { useElements } from '../../contexts/canvas/canvas-context';
import type { useNavigation } from '../../contexts/navigation-context';
import type { usePlayback } from '../../contexts/playback/playback-context';
import type { usePlaybackSchedules } from '../../contexts/playback-schedules-context';
import type { useSlides } from '../../contexts/slide-context';
import type { useWorkbench } from '../../contexts/workbench-context';
import type { usePanelRoute } from '../../components/layout/panel-split/split-panel';
import type { useAutomation } from '../../features/automation';
import type { useCommandPalette } from '../../contexts/command-palette-context';
import type { useLyricEditor } from '../../features/items';
import type { useTimers } from '../../contexts/timers/timers-context';

/** Thrown by a parameter guard. The dispatcher maps it to `denied: 'invalid-params'`. */
export class InvalidActionParamsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidActionParamsError';
  }
}

/**
 * Every renderer context an executor may reach, captured once per render by
 * the dispatcher hook. Passing them in rather than calling hooks here keeps
 * this file a plain function — testable without a provider tree, and immune to
 * the hook-order rules an exhaustive switch would otherwise violate.
 */
export interface RendererActionContexts {
  cast: ReturnType<typeof useCast>;
  slides: ReturnType<typeof useSlides>;
  navigation: ReturnType<typeof useNavigation>;
  playback: ReturnType<typeof usePlayback>;
  schedules: ReturnType<typeof usePlaybackSchedules>;
  automation: ReturnType<typeof useAutomation>;
  workbench: ReturnType<typeof useWorkbench>;
  elements: ReturnType<typeof useElements>;
  panelRoute: ReturnType<typeof usePanelRoute>;
  commandPalette: ReturnType<typeof useCommandPalette>;
  lyricEditor: ReturnType<typeof useLyricEditor>;
  timers: ReturnType<typeof useTimers>;
  /** Commits the active editor's staged edits. Shared with the main-site path. */
  flushStagedEdits: () => Promise<void>;
}

// ─── Parameter guards ───────────────────────────────────────────────

type Params<K extends RendererActionId> = RendererActionParams[K];

/** Decodes with the action's schema; a failure is an `invalid-params` denial. */
function decodeParams<K extends RendererActionId>(actionId: K, rawParams: unknown): Params<K> {
  try {
    return decodeActionParams(actionId, rawParams ?? {}, { boundary: 'renderer-action', operation: actionId, path: '' }) as Params<K>;
  } catch (error) {
    if (error instanceof CodecError) throw new InvalidActionParamsError(error.message);
    throw error;
  }
}

// The schema accepts any string as an id, any number as an index and any
// number as a seek time. The checks below are what the schemas do not say.

function requireId(value: Id, field: string): Id {
  if (value.length === 0) throw new InvalidActionParamsError(`${field} must be a non-empty id`);
  return value;
}

function requireIds(values: Id[], field: string): Id[] {
  for (const value of values) requireId(value, field);
  return values;
}

function requireIndex(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new InvalidActionParamsError(`${field} must be a zero-based integer index`);
  }
  return value;
}

function requireSeconds(value: number, field: string): number {
  if (value < 0) throw new InvalidActionParamsError(`${field} must not be negative`);
  return value;
}

/** Turns a `SlideRenderError` into a message clear enough to hand back as the action's `failed` error. */
function describeSlideRenderError(error: unknown): string {
  if (!(error instanceof SlideRenderError)) return error instanceof Error ? error.message : String(error);
  if (error.code === 'not-mounted') return 'Slide rendering is unavailable: no render surface is mounted.';
  return error.message;
}

// ─── Shared resolution ──────────────────────────────────────────────

/** Resolves a `{ slideId?, index? }` addressing pair against the loaded item. */
function resolveSlideIndex(contexts: RendererActionContexts, params: Params<'slide.activate'>): number {
  const { slides } = contexts;
  if (params.slideId !== undefined) {
    const slideId = requireId(params.slideId, 'slideId');
    const index = slides.slides.findIndex((slide) => slide.id === slideId);
    if (index === -1) throw new InvalidActionParamsError(`slideId ${slideId} is not in the loaded item`);
    return index;
  }
  if (params.index === undefined) throw new InvalidActionParamsError('one of slideId or index is required');
  const index = requireIndex(params.index, 'index');
  if (index >= slides.slides.length) {
    throw new InvalidActionParamsError(`index ${index} is out of range (${slides.slides.length} slides)`);
  }
  return index;
}

function describeSlideAt(contexts: RendererActionContexts, index: number): { slideId: Id | null; index: number } {
  return { slideId: contexts.slides.slides[index]?.id ?? null, index };
}

function findElement(contexts: RendererActionContexts, elementId: Id): SlideElement {
  const target = contexts.elements.effectiveElements.find((element) => element.id === elementId);
  if (!target) throw new InvalidActionParamsError(`elementId ${elementId} is not on the current surface`);
  return target;
}

/**
 * Recomputes the whole back-to-front paint order for a z-order move. Mirrors
 * the canvas context menu's ordering (`features/canvas/scene-stage.tsx`):
 * `reorderElements` takes the complete list, so a move is expressed as a
 * rearrangement of every id rather than one element's new index.
 */
async function applyElementOrder(
  contexts: RendererActionContexts,
  kind: 'front' | 'forward' | 'backward' | 'back',
  params: Params<'element.bringToFront'>,
): Promise<{ moved: Id[] }> {
  const { elements } = contexts;
  const ids = elements.effectiveElements.map((element) => element.id);
  const explicitId = params.elementId === undefined ? null : requireId(params.elementId, 'elementId');
  if (explicitId) findElement(contexts, explicitId);
  const targetIds = explicitId ? [explicitId] : elements.selectedElementIds.filter((id) => ids.includes(id));
  const selected = new Set(targetIds);
  if (selected.size === 0) throw new InvalidActionParamsError('no elements selected to reorder');

  let next = ids.slice();
  if (kind === 'front') {
    next = [...ids.filter((id) => !selected.has(id)), ...ids.filter((id) => selected.has(id))];
  } else if (kind === 'back') {
    next = [...ids.filter((id) => selected.has(id)), ...ids.filter((id) => !selected.has(id))];
  } else if (kind === 'forward') {
    for (let index = next.length - 2; index >= 0; index -= 1) {
      if (selected.has(next[index]) && !selected.has(next[index + 1])) {
        [next[index], next[index + 1]] = [next[index + 1], next[index]];
      }
    }
  } else {
    for (let index = 1; index < next.length; index += 1) {
      if (selected.has(next[index]) && !selected.has(next[index - 1])) {
        [next[index], next[index - 1]] = [next[index - 1], next[index]];
      }
    }
  }

  await elements.reorderElements(next);
  return { moved: [...selected] };
}

async function clearLayer(contexts: RendererActionContexts, layer: PresentationLayerKey): Promise<{ cleared: PresentationLayerKey }> {
  await settleLive(() => contexts.playback.layers.clearLayer(layer));
  return { cleared: layer };
}

// ─── Executor ───────────────────────────────────────────────────────

/**
 * Runs one renderer-site action and returns a small, model-readable result.
 * Live actions go through `settleLive`: in a session they may be refused, or
 * still be on their way to the host, and the agent must not be told they worked.
 * Results are deliberately terse — an id and an index, not a serialized slide —
 * because the whole point of the read RPCs is that an agent asks for state
 * explicitly rather than having every mutation echo it back.
 */
export async function executeRendererAction(
  actionId: RendererActionId,
  rawParams: unknown,
  contexts: RendererActionContexts,
): Promise<unknown> {
  const params = decodeParams(actionId, rawParams);
  const { cast, slides, navigation, playback, schedules, automation, workbench, elements, panelRoute } = contexts;
  const { layers, audio, video, stage } = playback;

  switch (actionId) {
    // --- Take / navigation ---
    case 'slide.take': {
      if (!slides.currentSlide) throw new InvalidActionParamsError('no slide is selected to take');
      await settleLive(() => slides.takeSlide());
      return { slideId: slides.currentSlide.id, index: slides.currentSlideIndex };
    }
    case 'slide.activate':
    case 'slide.jumpTo': {
      const index = actionId === 'slide.jumpTo'
        ? requireIndex((params as Params<'slide.jumpTo'>).index, 'index')
        : resolveSlideIndex(contexts, params as Params<'slide.activate'>);
      if (index >= slides.slides.length) {
        throw new InvalidActionParamsError(`index ${index} is out of range (${slides.slides.length} slides)`);
      }
      await settleLive(() => slides.activateSlide(index));
      return describeSlideAt(contexts, index);
    }
    case 'slide.next': {
      await settleLive(() => slides.goNext());
      return { index: Math.min(slides.currentSlideIndex + 1, slides.slides.length - 1) };
    }
    case 'slide.previous': {
      await settleLive(() => slides.goPrev());
      return { index: Math.max(slides.currentSlideIndex - 1, 0) };
    }
    case 'slide.select': {
      const index = resolveSlideIndex(contexts, params as Params<'slide.select'>);
      slides.setCurrentSlideIndex(index);
      return describeSlideAt(contexts, index);
    }
    case 'slide.selectRange': {
      // Validated so a malformed call still reports the right failure, then
      // refused: range selection is component-local state inside each slide
      // browser (`hooks/use-slide-range-selection.ts`), not shared context, so
      // there is nothing here to drive. Faking it by moving the current slide
      // would silently do the wrong thing.
      const { fromIndex, toIndex } = params as Params<'slide.selectRange'>;
      requireIndex(fromIndex, 'fromIndex');
      requireIndex(toIndex, 'toIndex');
      throw new Error('Slide range selection is local to each slide browser and is not agent-addressable.');
    }
    case 'slide.render': {
      const { slideId, width, height, format } = params as Params<'slide.render'>;
      requireId(slideId, 'slideId');
      try {
        return await renderSlideToImage(slideId, { width, height, format });
      } catch (error) {
        throw new Error(describeSlideRenderError(error), { cause: error });
      }
    }
    case 'slide.renderContactSheet': {
      const { slideIds, columns, thumbnailWidth } = params as Params<'slide.renderContactSheet'>;
      requireIds(slideIds, 'slideIds');
      try {
        return await renderContactSheet(slideIds, { columns, thumbnailWidth });
      } catch (error) {
        throw new Error(describeSlideRenderError(error), { cause: error });
      }
    }

    // --- Layers ---
    case 'overlay.activate': {
      const { overlayId } = params as Params<'overlay.activate'>;
      requireId(overlayId, 'overlayId');
      await settleLive(() => layers.activateOverlay(overlayId));
      return { overlayId };
    }
    case 'overlay.clear': {
      const { overlayId } = params as Params<'overlay.clear'>;
      requireId(overlayId, 'overlayId');
      await settleLive(() => layers.clearOverlay(overlayId));
      return { overlayId };
    }
    case 'overlay.clearAll': {
      await settleLive(() => layers.clearAllOverlays());
      return { cleared: 'overlays' };
    }
    case 'overlay.setMode': {
      const { mode } = params as Params<'overlay.setMode'>;
      await settleLive(() => layers.setOverlayMode(mode));
      return { mode };
    }
    case 'mediaLayer.set': {
      const { assetId } = params as Params<'mediaLayer.set'>;
      requireId(assetId, 'assetId');
      await settleLive(() => layers.setMediaLayerAsset(assetId));
      return { assetId };
    }
    case 'mediaLayer.clear':
      return clearLayer(contexts, 'media');
    case 'layer.clearContent':
      return clearLayer(contexts, 'content');
    case 'layer.clearAll': {
      // One request, so a session host clears everything or nothing.
      await settleLive(() => {
        if (!admitLive({ type: 'layer.clearAll' })) return;
        audio.clearAudio();
        layers.clearAllLayers();
      });
      return { cleared: 'all' };
    }

    // --- Video transport ---
    case 'video.arm': {
      const { assetId } = params as Params<'video.arm'>;
      requireId(assetId, 'assetId');
      await settleLive(() => video.armVideo(assetId));
      return { assetId };
    }
    case 'video.clear': {
      await settleLive(() => video.clearVideo());
      return { assetId: null };
    }
    case 'video.play': {
      await settleLive(() => video.play());
      return { playing: true };
    }
    case 'video.pause': {
      await settleLive(() => video.pause());
      return { playing: false };
    }
    case 'video.seek': {
      const seconds = requireSeconds((params as Params<'video.seek'>).seconds, 'seconds');
      await settleLive(() => video.seekTo(seconds));
      return { seconds };
    }
    case 'video.setVolume': {
      const { volume } = params as Params<'video.setVolume'>;
      await settleLive(() => video.setVolume(volume));
      return { volume };
    }
    case 'video.toggleMute': {
      await settleLive(() => video.toggleMuted());
      return { muted: !video.muted };
    }
    case 'video.toggleLoop': {
      await settleLive(() => video.toggleLoop());
      return { loopEnabled: !video.loopEnabled };
    }
    case 'video.next': {
      await settleLive(() => video.playNext());
      return { moved: 'next' };
    }
    case 'video.previous': {
      await settleLive(() => video.playPrevious());
      return { moved: 'previous' };
    }

    // --- Audio transport ---
    case 'audio.arm': {
      const { assetId } = params as Params<'audio.arm'>;
      requireId(assetId, 'assetId');
      await settleLive(() => audio.armAudio(assetId));
      return { assetId };
    }
    case 'audio.clear': {
      await settleLive(() => audio.clearAudio());
      return { assetId: null };
    }
    case 'audio.play': {
      await settleLive(() => audio.play());
      return { playing: true };
    }
    case 'audio.pause': {
      await settleLive(() => audio.pause());
      return { playing: false };
    }
    case 'audio.seek': {
      const seconds = requireSeconds((params as Params<'audio.seek'>).seconds, 'seconds');
      await settleLive(() => audio.seekTo(seconds));
      return { seconds };
    }
    case 'audio.setVolume': {
      const { volume } = params as Params<'audio.setVolume'>;
      await settleLive(() => audio.setVolume(volume));
      return { volume };
    }
    case 'audio.toggleMute': {
      await settleLive(() => audio.toggleMuted());
      return { muted: !audio.muted };
    }
    case 'audio.toggleLoop': {
      await settleLive(() => audio.toggleLoop());
      return { loopEnabled: !audio.loopEnabled };
    }
    case 'audio.next': {
      await settleLive(() => audio.playNext());
      return { moved: 'next' };
    }
    case 'audio.previous': {
      await settleLive(() => audio.playPrevious());
      return { moved: 'previous' };
    }
    case 'audioSync.resume': {
      await settleLive(() => schedules.resumeSync());
      return { suspended: false };
    }

    // --- Stage ---
    case 'stage.arm': {
      const { stageId } = params as Params<'stage.arm'>;
      requireId(stageId, 'stageId');
      await settleLive(() => stage.setCurrentStageId(stageId));
      return { stageId };
    }
    case 'stage.clear': {
      await settleLive(() => stage.setCurrentStageId(null));
      return { stageId: null };
    }

    // --- Timers ---
    case 'timer.start': {
      const { timerId } = params as Params<'timer.start'>;
      requireId(timerId, 'timerId');
      await settleLive(() => contexts.timers.start(timerId));
      return { timerId };
    }
    case 'timer.stop': {
      const { timerId } = params as Params<'timer.stop'>;
      requireId(timerId, 'timerId');
      await settleLive(() => contexts.timers.pause(timerId));
      return { timerId };
    }
    case 'timer.reset': {
      const { timerId } = params as Params<'timer.reset'>;
      requireId(timerId, 'timerId');
      await settleLive(() => contexts.timers.reset(timerId));
      return { timerId };
    }
    case 'timer.resetAll': {
      await settleLive(() => contexts.timers.resetAll());
      return { reset: 'all' };
    }

    // --- Automation execution ---
    case 'automation.run': {
      const { automationId } = params as Params<'automation.run'>;
      requireId(automationId, 'automationId');
      if (!automation.state.automations.some((entry) => entry.id === automationId)) {
        throw new InvalidActionParamsError(`automationId ${automationId} is not loaded`);
      }
      // Runs can wait or loop indefinitely. Release the dispatcher so Cancel All
      // and subsequent actions can execute while the run continues.
      await settleLive(() => {
        void automation.actions.runAutomation(automationId).catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          cast.setStatusText(`Automation failed: ${message}`);
        });
      });
      return { automationId };
    }
    case 'automation.cancelAll': {
      await settleLive(() => automation.actions.cancelActiveAutomations());
      return { cancelled: true };
    }
    case 'cue.run': {
      const { cueId } = params as Params<'cue.run'>;
      requireId(cueId, 'cueId');
      await settleLive(() => automation.actions.runCue(cueId));
      return { cueId };
    }

    // --- Workbench ---
    case 'workbench.setMode': {
      const { mode } = params as Params<'workbench.setMode'>;
      workbench.actions.setWorkbenchMode(mode);
      return { mode };
    }
    case 'workbench.openSettings': {
      workbench.actions.setWorkbenchMode('settings');
      return { mode: 'settings' };
    }
    case 'workbench.togglePanel': {
      const { splitId, paneId } = params as Params<'workbench.togglePanel'>;
      panelRoute.actions.togglePanel(splitId, paneId);
      return { splitId, paneId, visible: panelRoute.meta.isPanelVisible(splitId, paneId) };
    }
    case 'workbench.setSlideBrowserMode': {
      const { mode } = params as Params<'workbench.setSlideBrowserMode'>;
      workbench.actions.setSlideBrowserMode(mode);
      return { mode };
    }
    case 'workbench.setProgramMode': {
      const { mode } = params as Params<'workbench.setProgramMode'>;
      workbench.actions.setProgramMode(mode);
      return { mode };
    }
    case 'commandPalette.open': {
      contexts.commandPalette.open();
      return { open: true };
    }
    case 'lyricEditor.open': {
      if (!navigation.currentItemRef) throw new InvalidActionParamsError('no item is open to edit');
      contexts.lyricEditor.open();
      return { itemRef: navigation.currentItemRef };
    }
    case 'editor.saveChanges': {
      await contexts.flushStagedEdits();
      return { saved: true };
    }

    // --- Navigation / selection ---
    case 'navigation.selectPlaylist': {
      const { playlistId } = params as Params<'navigation.selectPlaylist'>;
      requireId(playlistId, 'playlistId');
      navigation.setCurrentPlaylistId(playlistId);
      return { playlistId };
    }
    case 'navigation.selectPlaylistEntry': {
      const { entryId } = params as Params<'navigation.selectPlaylistEntry'>;
      requireId(entryId, 'entryId');
      slides.selectPlaylistEntry(entryId);
      return { entryId };
    }
    case 'navigation.browseItem': {
      const { ref } = params as Params<'navigation.browseItem'>;
      requireId(ref.id, 'ref.id');
      navigation.browseItem(ref);
      return { ref };
    }

    // --- Element editing ---
    case 'element.select': {
      const { elementId } = params as Params<'element.select'>;
      requireId(elementId, 'elementId');
      findElement(contexts, elementId);
      elements.selectElement(elementId);
      return { elementId };
    }
    case 'element.selectMany': {
      const { elementIds } = params as Params<'element.selectMany'>;
      requireIds(elementIds, 'elementIds');
      elements.selectElements(elementIds);
      return { elementIds };
    }
    case 'element.clearSelection': {
      elements.clearSelection();
      return { elementIds: [] };
    }
    case 'element.copy': {
      elements.copySelection();
      return { elementIds: elements.selectedElementIds };
    }
    case 'element.cut': {
      await elements.cutSelection();
      return { elementIds: elements.selectedElementIds };
    }
    case 'element.paste': {
      await elements.pasteSelection();
      return { pasted: true };
    }
    case 'element.duplicateSelection': {
      await elements.duplicateSelection();
      return { duplicated: elements.selectedElementIds.length };
    }
    case 'element.nudge': {
      const { dx, dy } = params as Params<'element.nudge'>;
      if (elements.selectedElementIds.length === 0) {
        throw new InvalidActionParamsError('no elements selected to nudge');
      }
      await elements.nudgeSelection(dx, dy);
      return { dx, dy, elementIds: elements.selectedElementIds };
    }
    case 'element.bringToFront':
      return applyElementOrder(contexts, 'front', params as Params<'element.bringToFront'>);
    case 'element.sendToBack':
      return applyElementOrder(contexts, 'back', params as Params<'element.bringToFront'>);
    case 'element.bringForward':
      return applyElementOrder(contexts, 'forward', params as Params<'element.bringToFront'>);
    case 'element.sendBackward':
      return applyElementOrder(contexts, 'backward', params as Params<'element.bringToFront'>);
    case 'element.toggleVisibility': {
      const { elementId } = params as Params<'element.toggleVisibility'>;
      requireId(elementId, 'elementId');
      const target = findElement(contexts, elementId);
      const visible = !readVisualPayload(target.type, target.payload).visible;
      await elements.toggleElementVisibility(elementId, visible);
      return { elementId, visible };
    }
    case 'element.toggleLock': {
      const { elementId } = params as Params<'element.toggleLock'>;
      requireId(elementId, 'elementId');
      const target = findElement(contexts, elementId);
      const locked = !readVisualPayload(target.type, target.payload).locked;
      await elements.toggleElementLock(elementId, locked);
      return { elementId, locked };
    }
    case 'element.rename': {
      const { elementId, name } = params as Params<'element.rename'>;
      requireId(elementId, 'elementId');
      findElement(contexts, elementId);
      await elements.renameElement(elementId, name);
      return { elementId, name };
    }
    case 'element.group': {
      const { elementIds, name } = params as Params<'element.group'>;
      requireIds(elementIds, 'elementIds');
      const groupId = await elements.groupSelection(elementIds, name);
      if (!groupId) throw new Error('Grouping requires at least two unlocked, ungrouped elements from the same slide.');
      return { groupId };
    }
    case 'element.ungroup': {
      const { groupId } = params as Params<'element.ungroup'>;
      requireId(groupId, 'groupId');
      const elementIds = await elements.ungroupSelection(groupId);
      if (elementIds.length === 0) throw new Error(`${groupId} is not an unlocked group element.`);
      return { elementIds };
    }
    case 'element.align': {
      const { elementIds, edge, to = elementIds.length > 1 ? 'selection' : 'slide' } = params as Params<'element.align'>;
      requireIds(elementIds, 'elementIds');
      await elements.alignSelection(edge as AlignEdge, to as AlignTarget, elementIds);
      return { elementIds, edge, to };
    }
    case 'element.distribute': {
      const { elementIds, axis } = params as Params<'element.distribute'>;
      requireIds(elementIds, 'elementIds');
      await elements.distributeSelection(axis as DistributeAxis, elementIds);
      return { elementIds, axis };
    }
    case 'element.setRichText': {
      const { elementId, text, runs } = params as Params<'element.setRichText'>;
      requireId(elementId, 'elementId');
      if ((text === undefined) === (runs === undefined)) {
        throw new InvalidActionParamsError('exactly one of text or runs is required');
      }
      findElement(contexts, elementId);
      const body = text !== undefined ? richBodyFromPlainText(text) : buildRichBodyFromRuns(runs ?? []);
      await elements.setElementRichText(elementId, body);
      return { elementId };
    }

    // --- History ---
    case 'edit.undo': {
      await cast.undo();
      return { canUndo: cast.canUndo };
    }
    case 'edit.redo': {
      await cast.redo();
      return { canRedo: cast.canRedo };
    }
  }
}
