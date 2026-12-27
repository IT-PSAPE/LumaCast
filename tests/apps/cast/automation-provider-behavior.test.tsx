// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Automation, AutomationStep, Cue, TriggerBinding } from '@lumacast/automation';
import { AutomationProvider, useAutomation, useAutomationRun } from '../../../apps/cast/renderer/features/automation/automation-context';
import { dispatchAutomationLiveSlideEvent, dispatchAutomationTriggerEvent } from '../../../apps/cast/renderer/utils/automation-events';

const backend = vi.hoisted(() => ({
  createCue: vi.fn(), createAutomation: vi.fn(), updateAutomation: vi.fn(), deleteAutomation: vi.fn(),
  setAutomationOrder: vi.fn(), createTriggerBinding: vi.fn(), deleteTriggerBinding: vi.fn(),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: backend }));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({ useCast: () => ({
  snapshot: state.loaded ? state : null,
  mutatePatch: (operation: () => Promise<typeof state>) => operation(),
  runOperation: (_label: string, operation: () => Promise<typeof state>) => operation(),
  setStatusText: status,
}) }));
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({ useProjectContent: () => ({
  cues: state.cues, automations: state.automations, triggerBindings: state.bindings,
  cuesById: new Map(state.cues.map((cue) => [cue.id, cue])),
  automationsById: new Map(state.automations.map((automation) => [automation.id, automation])),
  liveSlidesById: new Map(state.slides.map((slide) => [slide.id, slide])),
}) }));
vi.mock('../../../apps/cast/renderer/contexts/slide-context', () => ({ useSlides: () => ({ liveSlide: state.liveSlide }) }));
vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({ usePlaybackCommands: () => playback }));

const status = vi.fn();
const playback = {
  activateOverlay: vi.fn(), clearOverlay: vi.fn(), clearAllOverlays: vi.fn(), setMediaLayerAsset: vi.fn(),
  armVideo: vi.fn(), clearVideo: vi.fn(), armAudio: vi.fn(), clearAudio: vi.fn(), setCurrentStageId: vi.fn(),
  clearLayer: vi.fn(), clearAllLayers: vi.fn(),
};
const cue = (id: string, kind: Cue['kind'] = 'overlay.activate', payload: Cue['payload'] = { overlayId: id }): Cue => ({
  id, kind, payload, failurePolicy: 'continue', createdAt: '', updatedAt: '',
});
const automation = (id: string, steps: AutomationStep[] = []): Automation => ({
  id, name: id, description: '', steps, order: 0, scopeLevel: 'slide', onScopeExit: 'revert',
  loopEnabled: false, loopCount: null, createdAt: '', updatedAt: '',
});
const binding = (id: string, triggerType: TriggerBinding['triggerType'], sourceId: string | null, targetType: TriggerBinding['targetType'], targetId: string): TriggerBinding => ({
  id, triggerType, sourceId, targetType, targetId, enabled: true, config: {}, createdAt: '', updatedAt: '',
});
const state: {
  loaded: boolean; cues: Cue[]; automations: Automation[]; bindings: TriggerBinding[];
  slides: { id: string; presentationId: string | null; lyricId: string | null }[];
  liveSlide: { id: string } | null;
} = { loaded: true, cues: [], automations: [], bindings: [], slides: [], liveSlide: null };

function wrapper({ children }: { children: ReactNode }) { return <AutomationProvider>{children}</AutomationProvider>; }
function useControls() { return { ...useAutomation(), run: useAutomationRun('show'), missingRun: useAutomationRun(null) }; }

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  state.loaded = true;
  state.cues = [cue('look')];
  state.automations = [automation('show', [
    { kind: 'cue', id: 'activate', cueId: 'look' },
    { kind: 'wait', id: 'wait', durationMs: 1000 },
    { kind: 'cue', id: 'again', cueId: 'look' },
  ])];
  state.bindings = [];
  state.slides = [
    { id: 'one', presentationId: 'deck', lyricId: null },
    { id: 'two', presentationId: 'deck', lyricId: null },
    { id: 'three', presentationId: null, lyricId: 'song' },
  ];
  state.liveSlide = null;
  backend.createCue.mockImplementation(async (input) => {
    const created = { ...cue('new-cue'), ...input };
    return { ...state, cues: [...state.cues, created], upserts: { cues: [created] } };
  });
  backend.createAutomation.mockImplementation(async (input) => {
    const created = { ...automation('new-auto'), ...input };
    // Another operator's automation arrives with it, ahead of ours.
    return { ...state, automations: [...state.automations, automation('from-someone-else'), created], upserts: { automations: [created] } };
  });
  backend.updateAutomation.mockImplementation(async (input) => ({
    ...state, automations: state.automations.map((entry) => entry.id === input.id ? { ...entry, ...input } : entry),
  }));
  backend.deleteAutomation.mockResolvedValue(state);
  backend.setAutomationOrder.mockResolvedValue(state);
  backend.createTriggerBinding.mockResolvedValue(state);
  backend.deleteTriggerBinding.mockResolvedValue(state);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('automation provider persistence', () => {
  it('deduplicates existing and concurrent cues, clears failed requests, and retries', async () => {
    const { result } = renderHook(useControls, { wrapper });
    const actions = result.current.actions;
    await expect(actions.ensureCue({ kind: 'overlay.activate', payload: { overlayId: 'look' } })).resolves.toMatchObject({ id: 'look' });
    expect(backend.createCue).not.toHaveBeenCalled();
    const input = { kind: 'stage.set', payload: { stageId: 'stage' } } as const;
    const [first, second] = await Promise.all([actions.ensureCue(input), actions.ensureCue(input)]);
    expect(first).toBe(second);
    expect(backend.createCue).toHaveBeenCalledOnce();
    backend.createCue.mockResolvedValueOnce({ ...state, upserts: {} });
    await expect(actions.ensureCue(input)).rejects.toThrow('returned no cue');
    backend.createCue.mockRejectedValueOnce(new Error('offline'));
    await expect(actions.ensureCue(input)).rejects.toThrow('offline');
    await expect(actions.ensureCue(input)).resolves.toMatchObject({ kind: 'stage.set' });
    expect(backend.createCue).toHaveBeenCalledTimes(4);
  });

  it('creates, selects, duplicates, updates and removes automations', async () => {
    const { result } = renderHook(useControls, { wrapper });
    await act(async () => { expect(await result.current.actions.createAutomation()).toMatchObject({ id: 'new-auto', name: 'Untitled automation' }); });
    expect(result.current.state.currentAutomationId).toBe('new-auto');
    expect(status).toHaveBeenCalledWith('Created automation: Untitled automation');
    await act(async () => { expect(await result.current.actions.duplicateAutomation('missing')).toBeNull(); });
    await act(async () => { expect(await result.current.actions.duplicateAutomation('show')).toMatchObject({ name: 'show copy' }); });
    const copied = backend.createAutomation.mock.calls[1][0].steps as AutomationStep[];
    expect(copied).toHaveLength(3);
    expect(copied[0].id).not.toBe('activate');
    await act(async () => {
      await result.current.actions.updateAutomationFields('show', { name: 'Renamed', loopEnabled: true });
      await result.current.actions.reorderAutomation('show', 3);
      await result.current.actions.deleteAutomation('show');
    });
    expect(result.current.state.currentAutomationId).toBe('new-auto');
    act(() => result.current.actions.setCurrentAutomationId('show'));
    await act(async () => { await result.current.actions.deleteAutomation('show'); });
    expect(result.current.state.currentAutomationId).toBeNull();
    backend.createAutomation.mockResolvedValueOnce({ ...state, upserts: {} });
    await expect(result.current.actions.createAutomation()).rejects.toThrow('returned no automation');
    backend.createAutomation.mockResolvedValueOnce({ ...state, upserts: {} });
    await expect(result.current.actions.duplicateAutomation('show')).resolves.toBeNull();
    expect(backend.setAutomationOrder).toHaveBeenCalledWith('show', 3);
  });

  it('filters bindings by trigger and source, avoids duplicates, and reports removal', async () => {
    state.bindings = [
      binding('a', 'slide.activate', 'one', 'automation', 'show'),
      binding('b', 'slide.take', 'one', 'cue', 'look'),
      binding('c', 'slide.exit', 'two', 'automation', 'show'),
    ];
    const { result } = renderHook(useControls, { wrapper });
    expect(result.current.actions.getBindingsForSource('slide.take', 'one').map((entry) => entry.id)).toEqual(['b']);
    expect(result.current.actions.getBindingsForSourceTriggers(['slide.activate', 'slide.take'], 'one')).toHaveLength(2);
    expect(result.current.actions.getBindingsForAutomation('show').map((entry) => entry.id)).toEqual(['a', 'c']);
    await act(async () => {
      await result.current.actions.createBinding({ triggerType: 'slide.activate', sourceId: 'one', targetType: 'automation', targetId: 'show' });
      await result.current.actions.createBinding({ triggerType: 'app.startup', sourceId: null, targetType: 'automation', targetId: 'show' });
      await result.current.actions.deleteBinding('b');
      await result.current.actions.deleteBinding('missing');
    });
    expect(backend.createTriggerBinding).toHaveBeenCalledOnce();
    expect(status).toHaveBeenCalledWith('Attached automation: show');
    expect(status).toHaveBeenCalledWith('Removed cue: Cue');
  });
});

describe('automation provider runtime', () => {
  it('protects running automations from edits and deletion from other panels', async () => {
    const { result } = renderHook(useControls, { wrapper });
    let pending!: Promise<void>;
    act(() => { pending = result.current.actions.runAutomation('show'); });
    await act(async () => {
      await expect(result.current.actions.updateAutomationFields('show', { name: 'Changed' })).rejects.toThrow('Stop the automation');
      await expect(result.current.actions.setAutomationSteps('show', [])).rejects.toThrow('Stop the automation');
      await expect(result.current.actions.deleteAutomation('show')).rejects.toThrow('Stop the automation');
    });
    expect(backend.updateAutomation).not.toHaveBeenCalled();
    expect(backend.deleteAutomation).not.toHaveBeenCalled();
    await act(async () => {
      result.current.actions.stopAutomation('show', 'cancel');
      await pending;
      await result.current.actions.updateAutomationFields('show', { name: 'Changed' });
    });
    expect(backend.updateAutomation).toHaveBeenCalledWith({ id: 'show', name: 'Changed' });
  });

  it('stops a run when its automation is deleted from elsewhere', async () => {
    const { result, rerender } = renderHook(useControls, { wrapper });
    act(() => { void result.current.actions.runAutomation('show'); });
    state.automations = [];
    await act(async () => { rerender(); });
    expect(result.current.run).toMatchObject({ outcome: 'cancelled' });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(playback.activateOverlay).toHaveBeenCalledOnce();
  });

  it('executes cues, exposes run progress, and reverts a pending run', async () => {
    const { result } = renderHook(useControls, { wrapper });
    await result.current.actions.runCue('missing');
    await result.current.actions.runCue('look');
    expect(playback.activateOverlay).toHaveBeenCalledWith('look');
    let pending!: Promise<void>;
    act(() => { pending = result.current.actions.runAutomation('show'); });
    expect(result.current.run).toMatchObject({ outcome: null, steps: { activate: { status: 'done' }, wait: { status: 'running' } } });
    await act(async () => {
      result.current.actions.stopAutomation('show', 'revert');
      await pending;
    });
    expect(playback.clearOverlay).toHaveBeenCalledWith('look');
    expect(result.current.run).toMatchObject({ outcome: 'cancelled', steps: { wait: { status: 'stopped' } } });
    act(() => result.current.actions.clearAutomationRun('show'));
    expect(result.current.run).toBeNull();
    expect(result.current.missingRun).toBeNull();
    await result.current.actions.runAutomation('missing');
  });

  it('runs startup once after loading, handles slide triggers and exits, and removes listeners', async () => {
    state.loaded = false;
    state.bindings = [
      binding('startup', 'app.startup', null, 'cue', 'look'),
      binding('slide', 'slide.activate', 'one', 'automation', 'show'),
      binding('exit', 'slide.exit', 'one', 'cue', 'look'),
    ];
    const view = renderHook(useControls, { wrapper });
    expect(playback.activateOverlay).not.toHaveBeenCalled();
    state.loaded = true;
    view.rerender();
    expect(playback.activateOverlay).toHaveBeenCalledTimes(1);
    view.rerender();
    expect(playback.activateOverlay).toHaveBeenCalledTimes(1);
    act(() => dispatchAutomationTriggerEvent({ triggerType: 'slide.activate', sourceId: 'one' }));
    expect(view.result.current.run?.outcome).toBeNull();
    act(() => dispatchAutomationLiveSlideEvent('two'));
    await act(async () => { await Promise.resolve(); });
    expect(playback.clearOverlay).toHaveBeenCalledWith('look');
    expect(view.result.current.run?.outcome).toBe('cancelled');
    expect(playback.activateOverlay).toHaveBeenCalledTimes(3);
    view.unmount();
    dispatchAutomationTriggerEvent({ triggerType: 'slide.activate', sourceId: 'one' });
    expect(playback.activateOverlay).toHaveBeenCalledTimes(3);
  });

  it('fires exit automation when the observed live slide changes', () => {
    state.automations.push(automation('cleanup', [{ kind: 'cue', id: 'cleanup-step', cueId: 'look' }]));
    state.bindings = [binding('exit', 'slide.exit', 'one', 'automation', 'cleanup')];
    state.liveSlide = { id: 'one' };
    const view = renderHook(useControls, { wrapper });
    expect(playback.activateOverlay).not.toHaveBeenCalled();
    state.liveSlide = { id: 'two' };
    view.rerender();
    expect(playback.activateOverlay).toHaveBeenCalledWith('look');
    expect(status).toHaveBeenCalledWith('Automation ran: cleanup');
    view.rerender();
    expect(playback.activateOverlay).toHaveBeenCalledOnce();
  });

  it('reports a failed cue in the run and allows a later run to recover', async () => {
    state.cues = [{ ...cue('look'), failurePolicy: 'abort' }];
    const { result } = renderHook(useControls, { wrapper });
    playback.activateOverlay.mockImplementationOnce(() => { throw new Error('output unavailable'); });
    await act(async () => { await result.current.actions.runAutomation('show'); });
    expect(result.current.run).toMatchObject({ outcome: 'failed', steps: { activate: { status: 'failed', error: 'output unavailable' } } });
    expect(status).toHaveBeenCalledWith('Automation aborted: show');
    let pending!: Promise<void>;
    act(() => { pending = result.current.actions.runAutomation('show'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); await pending; });
    expect(result.current.run).toMatchObject({ outcome: 'finished', steps: { again: { status: 'done' } } });
  });

  it('runs the most recently saved steps immediately and cancels all active runs', async () => {
    const { result } = renderHook(useControls, { wrapper });
    await act(async () => {
      await result.current.actions.setAutomationSteps('show', [
        { kind: 'cue', id: 'new-step', cueId: 'look' },
        { kind: 'wait', id: 'delay', durationMs: 500 },
      ]);
    });
    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.actions.runAutomation('show');
      second = result.current.actions.runAutomation('show');
    });
    expect(result.current.run?.steps).toMatchObject({ 'new-step': { status: 'done' }, delay: { status: 'running' } });
    await act(async () => { result.current.actions.cancelActiveAutomations(); await Promise.all([first, second]); });
    expect(result.current.run?.outcome).toBe('cancelled');
    await act(async () => { await vi.runAllTimersAsync(); });
    expect(playback.activateOverlay).toHaveBeenCalledTimes(2);
  });
});
