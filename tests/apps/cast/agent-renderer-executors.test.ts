import { describe, expect, it, vi } from 'vitest';
import type { RendererActionId } from '@lumacast/protocol';
import {
  executeRendererAction, InvalidActionParamsError, type RendererActionContexts,
} from '../../../apps/cast/renderer/application/agent/renderer-action-executors';
import { registerSlideRenderHost, SlideRenderError } from '../../../apps/cast/renderer/rendering/slide-render';

function fixture() {
  const fn = () => vi.fn();
  const slides = {
    slides: [{ id: 's1' }, { id: 's2' }, { id: 's3' }],
    currentSlide: { id: 's2' }, currentSlideIndex: 1,
    takeSlide: fn(), activateSlide: fn(), goNext: fn(), goPrev: fn(),
    setCurrentSlideIndex: fn(), selectPlaylistEntry: fn(),
  };
  const elements = {
    effectiveElements: [
      { id: 'a', type: 'text', payload: { visible: true, locked: false } },
      { id: 'b', type: 'text', payload: { visible: false, locked: true } },
      { id: 'c', type: 'text', payload: { visible: true, locked: false } },
      { id: 'd', type: 'text', payload: { visible: true, locked: false } },
    ],
    selectedElementIds: ['b', 'c'], reorderElements: fn(), selectElement: fn(), selectElements: fn(),
    clearSelection: fn(), copySelection: fn(), cutSelection: fn(), pasteSelection: fn(), duplicateSelection: fn(),
    nudgeSelection: fn(), toggleElementVisibility: fn(), toggleElementLock: fn(), renameElement: fn(),
    groupSelection: vi.fn(async () => 'group'), ungroupSelection: vi.fn(async () => ['a', 'b']),
    alignSelection: fn(), distributeSelection: fn(), setElementRichText: fn(),
  };
  const transport = () => ({
    muted: false, loopEnabled: true, play: fn(), pause: fn(), seekTo: fn(), setVolume: fn(),
    toggleMuted: fn(), toggleLoop: fn(), playNext: fn(), playPrevious: fn(),
  });
  const playback = {
    layers: { activateOverlay: fn(), clearOverlay: fn(), clearAllOverlays: fn(), setOverlayMode: fn(),
      setMediaLayerAsset: fn(), clearLayer: fn(), clearAllLayers: fn() },
    video: { ...transport(), armVideo: fn(), clearVideo: fn() },
    audio: { ...transport(), armAudio: fn(), clearAudio: fn() },
    stage: { setCurrentStageId: fn() },
  };
  const automation = {
    state: { automations: [{ id: 'auto' }] },
    actions: { runAutomation: vi.fn(async () => {}), cancelActiveAutomations: fn(), runCue: vi.fn(async () => {}) },
  };
  const workbench = { actions: { setWorkbenchMode: fn(), setSlideBrowserMode: fn(), setProgramMode: fn() } };
  const panelRoute = { actions: { togglePanel: fn() }, meta: { isPanelVisible: vi.fn(() => true) } };
  const navigation = { currentItemRef: { id: 'item', kind: 'song' }, setCurrentPlaylistId: fn(), browseItem: fn() };
  const cast = { undo: fn(), redo: fn(), canUndo: true, canRedo: false, setStatusText: fn() };
  const schedules = { resumeSync: fn() };
  const timers = { start: fn(), pause: fn(), reset: fn(), resetAll: fn() };
  const commandPalette = { open: fn() };
  const lyricEditor = { open: fn() };
  const content = {
    liveSlidesById: new Map([['s1', { id: 's1', tagId: null }]]), slideTagsById: new Map(), slideElementsBySlideId: new Map(),
  };
  const automationRun = () => null;
  const flushStagedEdits = vi.fn(async () => {});
  const contexts = { slides, elements, playback, automation, workbench, panelRoute, navigation,
    cast, content, automationRun, schedules, timers, commandPalette, lyricEditor, flushStagedEdits };
  const run = (id: RendererActionId, params: unknown = {}) =>
    executeRendererAction(id, params, contexts as unknown as RendererActionContexts);
  return { ...contexts, run };
}

describe('renderer agent slide navigation and rendering', () => {
  it('takes, activates, selects and traverses slides with validated addressing', async () => {
    const f = fixture();
    expect(await f.run('slide.take')).toEqual({ slideId: 's2', index: 1 });
    expect(f.slides.takeSlide).toHaveBeenCalledOnce();
    expect(await f.run('slide.activate', { slideId: 's3' })).toEqual({ slideId: 's3', index: 2 });
    expect(f.slides.activateSlide).toHaveBeenCalledWith(2);
    expect(await f.run('slide.jumpTo', { index: 0 })).toEqual({ slideId: 's1', index: 0 });
    expect(await f.run('slide.select', { index: 1 })).toEqual({ slideId: 's2', index: 1 });
    expect(f.slides.setCurrentSlideIndex).toHaveBeenCalledWith(1);
    expect(await f.run('slide.next')).toEqual({ index: 2 });
    expect(await f.run('slide.previous')).toEqual({ index: 0 });
    f.slides.currentSlideIndex = 2;
    expect(await f.run('slide.next')).toEqual({ index: 2 });
    f.slides.currentSlideIndex = 0;
    expect(await f.run('slide.previous')).toEqual({ index: 0 });
    await expect(f.run('slide.activate', {})).rejects.toThrow('one of slideId or index');
    await expect(f.run('slide.activate', { slideId: 'missing' })).rejects.toThrow('not in the loaded item');
    await expect(f.run('slide.jumpTo', { index: 4 })).rejects.toThrow('out of range');
    await expect(f.run('slide.select', { index: 1.5 })).rejects.toThrow('integer');
    await expect(f.run('slide.selectRange', { fromIndex: 0, toIndex: 1 })).rejects.toThrow('not agent-addressable');
    f.slides.currentSlide = null as unknown as typeof f.slides.currentSlide;
    await expect(f.run('slide.take')).rejects.toThrow('no slide');
  });

  it('validates slide addressing and accepts null params for parameterless actions', async () => {
    const f = fixture();
    await expect(f.run('slide.activate', { index: 3 })).rejects.toThrow('out of range');
    await expect(f.run('slide.select', { slideId: '' })).rejects.toThrow('non-empty id');
    expect(await f.run('slide.next', null)).toEqual({ index: 2 });
    expect(f.slides.goNext).toHaveBeenCalledOnce();
  });

  it('passes render options to the host and translates unavailable or failed captures', async () => {
    const f = fixture();
    await expect(f.run('slide.render', { slideId: 's1' })).rejects.toThrow('no render surface');
    const enqueue = vi.fn((job: Parameters<Parameters<typeof registerSlideRenderHost>[0]['enqueue']>[0]) => {
      job.resolve({ slideId: job.slideId, width: job.width, height: job.height ?? 100, format: job.format, dataUrl: 'data:image/png;base64,AA' });
    });
    const unregister = registerSlideRenderHost({ enqueue });
    try {
      expect(await f.run('slide.render', { slideId: 's2', width: 640, format: 'jpeg' }))
        .toMatchObject({ slideId: 's2', width: 640, format: 'jpeg' });
      expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ slideId: 's2', width: 640 }));
    } finally { unregister(); }
    const unregisterFailure = registerSlideRenderHost({ enqueue: (job) => job.reject(new SlideRenderError('timeout', 'Capture timed out')) });
    try {
      await expect(f.run('slide.render', { slideId: 's1' })).rejects.toThrow('Capture timed out');
      await expect(f.run('slide.renderContactSheet', { slideIds: ['s1'] })).rejects.toThrow('Capture timed out');
    } finally { unregisterFailure(); }
    await expect(f.run('slide.renderContactSheet', { slideIds: [''] })).rejects.toBeInstanceOf(InvalidActionParamsError);
  });
});

describe('renderer agent live controls', () => {
  it('routes transport, layers, stage, timers and synchronization to their owners', async () => {
    const f = fixture();
    expect(await f.run('overlay.activate', { overlayId: 'o1' })).toEqual({ overlayId: 'o1' });
    expect(await f.run('overlay.clear', { overlayId: 'o1' })).toEqual({ overlayId: 'o1' });
    expect(await f.run('overlay.clearAll')).toEqual({ cleared: 'overlays' });
    expect(await f.run('overlay.setMode', { mode: 'multiple' })).toEqual({ mode: 'multiple' });
    expect(f.playback.layers.activateOverlay).toHaveBeenCalledWith('o1');
    expect(f.playback.layers.clearOverlay).toHaveBeenCalledWith('o1');
    expect(f.playback.layers.setOverlayMode).toHaveBeenCalledWith('multiple');
    expect(await f.run('mediaLayer.set', { assetId: 'media' })).toEqual({ assetId: 'media' });
    expect(await f.run('mediaLayer.clear')).toEqual({ cleared: 'media' });
    expect(await f.run('layer.clearContent')).toEqual({ cleared: 'content' });
    expect(await f.run('layer.clearAll')).toEqual({ cleared: 'all' });
    expect(f.playback.layers.clearLayer.mock.calls).toEqual([['media'], ['content']]);
    expect(f.playback.audio.clearAudio).toHaveBeenCalledOnce();
    expect(f.playback.layers.clearAllLayers).toHaveBeenCalledOnce();
    expect(await f.run('video.arm', { assetId: 'video' })).toEqual({ assetId: 'video' });
    expect(await f.run('video.play')).toEqual({ playing: true });
    expect(await f.run('video.seek', { seconds: 1.5 })).toEqual({ seconds: 1.5 });
    expect(await f.run('video.pause')).toEqual({ playing: false });
    expect(await f.run('video.setVolume', { volume: 0.4 })).toEqual({ volume: 0.4 });
    expect(await f.run('video.toggleMute')).toEqual({ muted: true });
    expect(await f.run('video.toggleLoop')).toEqual({ loopEnabled: false });
    expect(await f.run('video.next')).toEqual({ moved: 'next' });
    expect(await f.run('video.previous')).toEqual({ moved: 'previous' });
    expect(await f.run('video.clear')).toEqual({ assetId: null });
    expect(f.playback.video.armVideo).toHaveBeenCalledWith('video');
    expect(f.playback.video.seekTo).toHaveBeenCalledWith(1.5);
    expect(await f.run('audio.arm', { assetId: 'audio' })).toEqual({ assetId: 'audio' });
    expect(await f.run('audio.play')).toEqual({ playing: true });
    expect(await f.run('audio.seek', { seconds: 0 })).toEqual({ seconds: 0 });
    expect(await f.run('audio.pause')).toEqual({ playing: false });
    expect(await f.run('audio.setVolume', { volume: 1 })).toEqual({ volume: 1 });
    expect(await f.run('audio.toggleMute')).toEqual({ muted: true });
    expect(await f.run('audio.toggleLoop')).toEqual({ loopEnabled: false });
    expect(await f.run('audio.next')).toEqual({ moved: 'next' });
    expect(await f.run('audio.previous')).toEqual({ moved: 'previous' });
    expect(await f.run('audio.clear')).toEqual({ assetId: null });
    expect(f.playback.audio.armAudio).toHaveBeenCalledWith('audio');
    expect(await f.run('audioSync.resume')).toEqual({ suspended: false });
    expect(f.schedules.resumeSync).toHaveBeenCalledOnce();
    expect(await f.run('stage.arm', { stageId: 'stage' })).toEqual({ stageId: 'stage' });
    expect(await f.run('stage.clear')).toEqual({ stageId: null });
    expect(f.playback.stage.setCurrentStageId.mock.calls).toEqual([['stage'], [null]]);
    expect(await f.run('timer.start', { timerId: 'timer' })).toEqual({ timerId: 'timer' });
    expect(await f.run('timer.stop', { timerId: 'timer' })).toEqual({ timerId: 'timer' });
    expect(await f.run('timer.reset', { timerId: 'timer' })).toEqual({ timerId: 'timer' });
    expect(await f.run('timer.resetAll')).toEqual({ reset: 'all' });
    expect(f.timers.pause).toHaveBeenCalledWith('timer');
    expect(f.timers.resetAll).toHaveBeenCalledOnce();
    await expect(f.run('video.seek', { seconds: -1 })).rejects.toThrow();
    await expect(f.run('audio.setVolume', { volume: 2 })).rejects.toBeInstanceOf(InvalidActionParamsError);
  });

  it('translates unexpected capture failures from a render host', async () => {
    const f = fixture();
    const unregister = registerSlideRenderHost({ enqueue: (job) => job.reject(new Error('Surface disconnected') as SlideRenderError) });
    try {
      await expect(f.run('slide.render', { slideId: 's1' })).rejects.toThrow('Surface disconnected');
    } finally { unregister(); }
  });

  it('releases automation runs immediately and reports asynchronous failure', async () => {
    const f = fixture();
    f.automation.actions.runAutomation.mockRejectedValueOnce(new Error('run failed'));
    expect(await f.run('automation.run', { automationId: 'auto' })).toEqual({ automationId: 'auto' });
    await vi.waitFor(() => expect(f.cast.setStatusText).toHaveBeenCalledWith('Automation failed: run failed'));
    f.automation.actions.runAutomation.mockRejectedValueOnce('Cancelled by runner');
    await f.run('automation.run', { automationId: 'auto' });
    await vi.waitFor(() => expect(f.cast.setStatusText).toHaveBeenCalledWith('Automation failed: Cancelled by runner'));
    await expect(f.run('automation.run', { automationId: 'missing' })).rejects.toThrow('not loaded');
    expect(await f.run('automation.cancelAll')).toEqual({ cancelled: true });
    expect(f.automation.actions.cancelActiveAutomations).toHaveBeenCalledOnce();
    expect(await f.run('cue.run', { cueId: 'cue' })).toEqual({ cueId: 'cue' });
    expect(f.automation.actions.runCue).toHaveBeenCalledWith('cue');
  });
});

describe('renderer agent editing', () => {
  it('reorders selections as a stable block and validates missing targets', async () => {
    const f = fixture();
    expect(await f.run('element.bringToFront')).toEqual({ moved: ['b', 'c'] });
    expect(f.elements.reorderElements).toHaveBeenLastCalledWith(['a', 'd', 'b', 'c']);
    await f.run('element.sendToBack');
    expect(f.elements.reorderElements).toHaveBeenLastCalledWith(['b', 'c', 'a', 'd']);
    await f.run('element.bringForward');
    expect(f.elements.reorderElements).toHaveBeenLastCalledWith(['a', 'd', 'b', 'c']);
    await f.run('element.sendBackward');
    expect(f.elements.reorderElements).toHaveBeenLastCalledWith(['b', 'c', 'a', 'd']);
    await f.run('element.bringToFront', { elementId: 'a' });
    expect(f.elements.reorderElements).toHaveBeenLastCalledWith(['b', 'c', 'd', 'a']);
    await expect(f.run('element.sendBackward', { elementId: 'missing' })).rejects.toThrow('current surface');
    f.elements.selectedElementIds = [];
    await expect(f.run('element.bringForward')).rejects.toThrow('no elements selected');
    await expect(f.run('element.nudge', { dx: 1, dy: 0 })).rejects.toThrow('no elements selected');
  });

  it('selects, transforms, groups and edits elements through canvas operations', async () => {
    const f = fixture();
    expect(await f.run('element.select', { elementId: 'a' })).toEqual({ elementId: 'a' });
    expect(await f.run('element.selectMany', { elementIds: ['a', 'b'] })).toEqual({ elementIds: ['a', 'b'] });
    expect(await f.run('element.copy')).toEqual({ elementIds: ['b', 'c'] });
    expect(await f.run('element.cut')).toEqual({ elementIds: ['b', 'c'] });
    expect(await f.run('element.paste')).toEqual({ pasted: true });
    expect(await f.run('element.duplicateSelection')).toEqual({ duplicated: 2 });
    expect(await f.run('element.nudge', { dx: -2, dy: 3 })).toEqual({ dx: -2, dy: 3, elementIds: ['b', 'c'] });
    expect(f.elements.nudgeSelection).toHaveBeenCalledWith(-2, 3);
    expect(await f.run('element.toggleVisibility', { elementId: 'b' })).toEqual({ elementId: 'b', visible: true });
    expect(f.elements.toggleElementVisibility).toHaveBeenCalledWith('b', true);
    expect(await f.run('element.toggleLock', { elementId: 'b' })).toEqual({ elementId: 'b', locked: false });
    expect(await f.run('element.rename', { elementId: 'a', name: 'Title' })).toEqual({ elementId: 'a', name: 'Title' });
    expect(await f.run('element.group', { elementIds: ['a', 'b'], name: 'Group' })).toEqual({ groupId: 'group' });
    expect(await f.run('element.ungroup', { groupId: 'group' })).toEqual({ elementIds: ['a', 'b'] });
    f.elements.groupSelection.mockResolvedValueOnce(null as unknown as string);
    f.elements.ungroupSelection.mockResolvedValueOnce([]);
    await expect(f.run('element.group', { elementIds: ['a'] })).rejects.toThrow('at least two');
    await expect(f.run('element.ungroup', { groupId: 'missing' })).rejects.toThrow('not an unlocked group');
    expect(await f.run('element.align', { elementIds: ['a', 'b'], edge: 'left' })).toEqual({ elementIds: ['a', 'b'], edge: 'left', to: 'selection' });
    expect(await f.run('element.align', { elementIds: ['a'], edge: 'right' })).toEqual({ elementIds: ['a'], edge: 'right', to: 'slide' });
    expect(await f.run('element.distribute', { elementIds: ['a', 'b'], axis: 'horizontal' })).toEqual({ elementIds: ['a', 'b'], axis: 'horizontal' });
    expect(await f.run('element.setRichText', { elementId: 'a', text: 'Hello' })).toEqual({ elementId: 'a' });
    expect(f.elements.setElementRichText).toHaveBeenCalledWith('a', expect.any(Object));
    await expect(f.run('element.setRichText', { elementId: 'a', text: 'Hello', runs: [] })).rejects.toThrow('exactly one');
    await expect(f.run('element.select', { elementId: 'missing' })).rejects.toThrow('current surface');
    expect(await f.run('element.clearSelection')).toEqual({ elementIds: [] });
  });

  it('builds styled rich text runs and rejects ambiguous text input', async () => {
    const f = fixture();
    const runs = [{ text: 'Important', weight: 700 }, { text: ' note', italic: true }];
    expect(await f.run('element.setRichText', { elementId: 'a', runs })).toEqual({ elementId: 'a' });
    expect(f.elements.setElementRichText).toHaveBeenCalledWith('a', [{ runs, indent: 0 }]);
    await expect(f.run('element.setRichText', { elementId: 'a' })).rejects.toThrow('exactly one');
  });

  it('opens editors, changes workspace and navigation, saves and invokes history', async () => {
    const f = fixture();
    expect(await f.run('workbench.setMode', { mode: 'show' })).toEqual({ mode: 'show' });
    expect(await f.run('workbench.openSettings')).toEqual({ mode: 'settings' });
    expect(f.workbench.actions.setWorkbenchMode.mock.calls).toEqual([['show'], ['settings']]);
    expect(await f.run('workbench.togglePanel', { splitId: 'split', paneId: 'pane' })).toEqual({ splitId: 'split', paneId: 'pane', visible: true });
    expect(await f.run('workbench.setSlideBrowserMode', { mode: 'grid' })).toEqual({ mode: 'grid' });
    expect(await f.run('workbench.setProgramMode', { mode: 'all' })).toEqual({ mode: 'all' });
    expect(await f.run('commandPalette.open')).toEqual({ open: true });
    expect(await f.run('lyricEditor.open')).toEqual({ itemRef: f.navigation.currentItemRef });
    expect(await f.run('editor.saveChanges')).toEqual({ saved: true });
    expect(f.flushStagedEdits).toHaveBeenCalledOnce();
    expect(await f.run('navigation.selectPlaylist', { playlistId: 'list' })).toEqual({ playlistId: 'list' });
    expect(await f.run('navigation.selectPlaylistEntry', { entryId: 'entry' })).toEqual({ entryId: 'entry' });
    const ref = { type: 'lyric', id: 'lyric' };
    expect(await f.run('navigation.browseItem', { ref })).toEqual({ ref });
    expect(f.navigation.browseItem).toHaveBeenCalledWith(ref);
    await expect(f.run('navigation.browseItem', { ref: { type: 'lyric', id: '' } })).rejects.toThrow('non-empty id');
    expect(await f.run('edit.undo')).toEqual({ canUndo: true });
    expect(await f.run('edit.redo')).toEqual({ canRedo: false });
    f.navigation.currentItemRef = null as unknown as typeof f.navigation.currentItemRef;
    await expect(f.run('lyricEditor.open')).rejects.toThrow('no item');
  });
});
