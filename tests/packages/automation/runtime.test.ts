import { describe, expect, it, vi } from 'vitest';
import { createAutomationRuntime, type Automation, type AutomationCuePerformer, type AutomationPlaybackPort, type AutomationTriggerData, type Cue, type TriggerBinding } from '@lumacast/automation';

const cue: Cue = { id: 'cue', kind: 'overlay.activate', payload: { overlayId: 'overlay' }, failurePolicy: 'abort', createdAt: '', updatedAt: '' };
const automation: Automation = {
  id: 'auto', name: 'Show', description: '', order: 0, scopeLevel: 'slide', onScopeExit: 'revert',
  loopEnabled: false, loopCount: null, createdAt: '', updatedAt: '',
  steps: [{ id: 'start', kind: 'cue', cueId: 'cue' }, { id: 'wait', kind: 'wait', durationMs: 100 },
    { id: 'end', kind: 'cue', cueId: 'cue' }],
};

function setup() {
  const playback: AutomationPlaybackPort = {
    activateOverlay: vi.fn(), clearOverlay: vi.fn(), clearAllOverlays: vi.fn(),
    setMediaLayerAsset: vi.fn(), armVideo: vi.fn(), clearVideo: vi.fn(),
    armAudio: vi.fn(), clearAudio: vi.fn(), setCurrentStageId: vi.fn(), clearLayer: vi.fn(), clearAllLayers: vi.fn(),
  };
  const clock = { now: () => 1000, setTimeout: vi.fn((_callback: () => void, _ms: number) => 7), clearTimeout: vi.fn() };
  const onProgress = vi.fn();
  const onStatusText = vi.fn();
  const perform = vi.fn<AutomationCuePerformer>(async () => undefined);
  return { playback, clock, onProgress, onStatusText, perform, runtime: createAutomationRuntime(() => ({ playback, clock, onProgress, onStatusText, perform })) };
}

describe('automation events', () => {
  it('tells of runs, cues and triggers as automation, and of nothing for a trigger nobody uses', async () => {
    const record = vi.fn();
    const { playback, clock, perform } = setup();
    const runtime = createAutomationRuntime(() => ({ playback, clock, perform, observability: { record } }));
    const told = () => record.mock.calls.splice(0).map(([category, message, details, level]) => {
      expect(category).toBe('automation');
      return [message, details.name ?? details.cue ?? details.trigger, level].filter(Boolean).join(', ');
    });
    const binding: TriggerBinding = { id: 'binding', triggerType: 'slide.take', sourceId: 'one', targetType: 'automation', targetId: 'auto', enabled: true } as TriggerBinding;
    const data: AutomationTriggerData = { triggerBindings: [binding], resolveCue: () => cue, resolveAutomation: () => automation, resolveItemRef: () => null };
    runtime.fireTrigger('slide.take', 'other', data);
    expect(told()).toEqual([]);
    runtime.fireTrigger('slide.take', 'one', data);
    expect(told()).toEqual(['Trigger fired, Slide is taken', 'Automation started, Show', 'Cue ran, Activate overlay']);
    runtime.handleScopeChange('two', () => null);
    await vi.waitFor(() => expect(record).toHaveBeenCalled());
    expect(told()).toEqual(['Automation cancelled, Show']);
    perform.mockRejectedValue(new Error('gone'));
    await runtime.startAutomationRun({ ...automation, steps: [{ id: 'timer', kind: 'cue', cueId: 'timer' }] },
      () => ({ ...cue, kind: 'timer.start', payload: { timerId: 'timer' } } as Cue), { scope: 'global', boundContextId: null, onScopeExit: 'none' });
    expect(told()).toEqual(['Automation started, Show', 'Cue failed, Start timer, error', 'Automation stopped by an error, Show, warn']);
  });
});

describe('automation runs', () => {
  it('clears audio and layers without expiring the slide-scoped run that issued the cue', async () => {
    const { runtime, playback, clock } = setup();
    const clearAll: Cue = { ...cue, id: 'clear', kind: 'layer.clearAll', payload: {} };
    const sequence: Automation = { ...automation, steps: [
      { id: 'clear', kind: 'cue', cueId: 'clear' },
      { id: 'wait', kind: 'wait', durationMs: 100 },
      { id: 'after', kind: 'cue', cueId: 'cue' },
    ] };
    const done = runtime.startAutomationRun(sequence, (id) => id === 'clear' ? clearAll : cue, {
      scope: 'slide', boundContextId: 'one', onScopeExit: 'cancel',
    });

    expect(playback.clearAudio).toHaveBeenCalledTimes(1);
    expect(playback.clearAllLayers).toHaveBeenCalledTimes(1);
    expect(runtime.runs.size).toBe(1);
    const resume = clock.setTimeout.mock.calls[0]?.[0] as (() => void) | undefined;
    expect(resume).toBeDefined();
    resume?.();
    await done;
    expect(playback.activateOverlay).toHaveBeenCalledWith('overlay');
    expect(runtime.runs.size).toBe(0);
  });

  it('reverts applied cues and wakes waits when the slide scope exits', async () => {
    const { runtime, playback, clock, onProgress } = setup();
    const done = runtime.startAutomationRun(automation, () => cue, { scope: 'slide', boundContextId: 'one', onScopeExit: 'revert' });
    runtime.handleScopeChange('two', () => null);
    await done;
    expect(playback.activateOverlay).toHaveBeenCalledTimes(1);
    expect(playback.clearOverlay).toHaveBeenCalledWith('overlay');
    expect(clock.clearTimeout).toHaveBeenCalledWith(7);
    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'ended', outcome: 'cancelled' }));
    expect(runtime.runs.size).toBe(0);
  });

  describe('that have ended', () => {
    const short: Automation = { ...automation, steps: [{ id: 'start', kind: 'cue', cueId: 'cue' }] };
    const onSlide = { scope: 'slide', boundContextId: 'one', onScopeExit: 'revert' } as const;

    it('are undone once when their slide is left, however often they ran', async () => {
      const { runtime, playback } = setup();
      await runtime.startAutomationRun(short, () => cue, onSlide);
      await runtime.startAutomationRun(short, () => cue, onSlide);
      expect(runtime.runs.size).toBe(0);
      runtime.handleScopeChange('one', () => null);
      expect(playback.clearOverlay).not.toHaveBeenCalled();
      runtime.handleScopeChange('two', () => null);
      runtime.handleScopeChange('three', () => null);
      expect(playback.clearOverlay).toHaveBeenCalledExactlyOnceWith('overlay');
    });

    it('are undone when a later cue stopped them', async () => {
      const { runtime, playback, perform } = setup();
      perform.mockRejectedValue(new Error('gone'));
      const failing: Automation = { ...short, steps: [...short.steps, { id: 'timer', kind: 'cue', cueId: 'timer' }] };
      const timer: Cue = { ...cue, id: 'timer', kind: 'timer.start', payload: { timerId: 'sermon' } };
      await runtime.startAutomationRun(failing, (id) => (id === 'timer' ? timer : cue), onSlide);
      runtime.handleScopeChange('two', () => null);
      expect(playback.clearOverlay).toHaveBeenCalledExactlyOnceWith('overlay');
    });

    it('stay as they are after Cancel, or when they do not revert', async () => {
      const { runtime, playback } = setup();
      await runtime.startAutomationRun(short, () => cue, onSlide);
      runtime.applyLifecycle('cancel', 'auto', null);
      await runtime.startAutomationRun(short, () => cue, { ...onSlide, onScopeExit: 'cancel' });
      await runtime.startAutomationRun(short, () => cue, { scope: 'global', boundContextId: null, onScopeExit: 'revert' });
      runtime.handleScopeChange('two', () => null);
      expect(playback.clearOverlay).not.toHaveBeenCalled();
    });
  });

  it('aborts all parallel waits when a cue fails', async () => {
    const { runtime, playback, clock, onProgress } = setup();
    vi.mocked(playback.activateOverlay).mockImplementation(() => { throw new Error('offline'); });
    const parallel: Automation = { ...automation, steps: [{ id: 'parallel', kind: 'parallel', branches: [
      { id: 'a', steps: [{ id: 'wait', kind: 'wait', durationMs: 100 }] },
      { id: 'b', steps: [{ id: 'cue', kind: 'cue', cueId: 'cue' }] },
    ] }] };
    await runtime.startAutomationRun(parallel, () => cue, { scope: 'global', boundContextId: null, onScopeExit: 'none' });
    expect(clock.clearTimeout).toHaveBeenCalledWith(7);
    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'ended', outcome: 'failed' }));
  });
});

describe('cues that go past playback', () => {
  const timer: Cue = { ...cue, id: 'timer', kind: 'timer.start', payload: { timerId: 'sermon' }, failurePolicy: 'continue' };
  const goLive: Cue = { ...cue, id: 'live', kind: 'output.start', payload: { output: 'youtube' }, failurePolicy: 'continue' };
  const cues: Record<string, Cue> = { cue, timer, live: goLive };
  const flow: Automation = { ...automation, steps: ['timer', 'live', 'cue'].map((id) => ({ id: `${id}-step`, kind: 'cue', cueId: id })) };
  const everywhere = { scope: 'global', boundContextId: null, onScopeExit: 'none' } as const;
  const steps = (onProgress: ReturnType<typeof vi.fn>) => onProgress.mock.calls.map(([event]) => (event.type === 'step' ? `${event.stepId} ${event.status}` : event.outcome ?? event.type));

  it('waits for each one, and goes on past a failure while saying what it was', async () => {
    const { runtime, playback, perform, onProgress, onStatusText } = setup();
    perform.mockImplementation(async ({ kind }) => { if (kind === 'output.start') throw new Error('YouTube has to be set up first'); });
    const done = runtime.startAutomationRun(flow, (id) => cues[id], everywhere);
    expect(perform).toHaveBeenCalledExactlyOnceWith(timer);
    await done;
    expect(steps(onProgress)).toEqual(['started', 'timer-step running', 'timer-step done', 'live-step running', 'live-step failed', 'cue-step done', 'finished']);
    expect(playback.activateOverlay).toHaveBeenCalledOnce();
    expect(onStatusText).toHaveBeenLastCalledWith('Automation ran: Show. YouTube has to be set up first');
  });

  it('shows where it stopped when a failure has to stop the run', async () => {
    const { runtime, playback, perform, onProgress } = setup();
    perform.mockRejectedValue(new Error('gone'));
    await runtime.startAutomationRun(flow, (id) => ({ ...cues[id]!, failurePolicy: 'abort' }), everywhere);
    expect(steps(onProgress)).toEqual(['started', 'timer-step running', 'timer-step failed', 'failed']);
    expect(playback.activateOverlay).not.toHaveBeenCalled();
  });

  it('ends at once when it is reverted, undoes the timer and leaves the stream alone', async () => {
    const { runtime, perform, onProgress } = setup();
    perform.mockImplementation(({ kind }) => (kind === 'output.start' ? new Promise(() => undefined) : Promise.resolve()));
    const done = runtime.startAutomationRun(flow, (id) => cues[id], { scope: 'slide', boundContextId: 'one', onScopeExit: 'revert' });
    await vi.waitFor(() => expect(perform).toHaveBeenCalledTimes(2));
    runtime.handleScopeChange('two', () => null);
    await done;
    expect(perform.mock.calls.map(([{ kind }]) => kind)).toEqual(['timer.start', 'output.start', 'timer.reset']);
    expect(steps(onProgress).at(-1)).toBe('cancelled');
  });

  it('tells the operator when a cue on its own fails', async () => {
    const { runtime, perform, onStatusText } = setup();
    perform.mockRejectedValue(new Error('The timer is gone'));
    await runtime.runCue({ ...timer, failurePolicy: 'abort' });
    expect(onStatusText).toHaveBeenCalledExactlyOnceWith('The timer is gone');
  });
});

describe('triggers', () => {
  const binding = (overrides: Partial<TriggerBinding>): TriggerBinding => ({
    id: 'binding', triggerType: 'slide.activate', sourceId: 'one', targetType: 'cue', targetId: 'cue', config: {}, enabled: true, createdAt: '', updatedAt: '', ...overrides,
  });
  const data = (...triggerBindings: TriggerBinding[]): AutomationTriggerData => ({
    triggerBindings,
    resolveCue: (id) => ({ ...cue, id, payload: { overlayId: id } }),
    resolveAutomation: () => ({ ...automation, scopeLevel: 'item' }),
    resolveItemRef: (slideId) => (slideId === 'other' ? { type: 'lyric', id: 'song' } : { type: 'presentation', id: 'deck' }),
  });
  const shown = (playback: AutomationPlaybackPort) => vi.mocked(playback.activateOverlay).mock.calls.map(([id]) => id);

  it('sees an item go live and leave once, however many of its slides are shown', () => {
    const { runtime, playback } = setup();
    const bindings = data(
      binding({ id: 'a', triggerType: 'item.live', sourceId: 'deck', targetId: 'deck-live' }),
      binding({ id: 'b', triggerType: 'item.exit', sourceId: 'deck', targetId: 'deck-left' }),
      binding({ id: 'c', triggerType: 'item.live', sourceId: 'song', targetId: 'song-live' }),
    );
    for (const slide of ['one', 'two', 'two', 'other']) {
      runtime.setLiveSlide(slide, bindings);
      runtime.fireTrigger('slide.activate', slide, bindings);
    }
    expect(shown(playback)).toEqual(['deck-live', 'deck-left', 'song-live']);
    runtime.setLiveSlide(null, bindings);
    runtime.fireTrigger('slide.activate', 'one', bindings);
    expect(shown(playback)).toEqual(['deck-live', 'deck-left', 'song-live', 'deck-live']);
  });

  it('ties an automation started by an item to that item', () => {
    const { runtime } = setup();
    const bindings = data(binding({ triggerType: 'item.live', sourceId: 'deck', targetType: 'automation', targetId: 'auto' }));
    runtime.setLiveSlide('one', bindings);
    runtime.fireTrigger('slide.activate', 'one', bindings);
    expect(runtime.runs.size).toBe(1);
    runtime.setLiveSlide('two', bindings);
    expect(runtime.runs.size).toBe(1);
    runtime.setLiveSlide('other', bindings);
    expect(runtime.runs.size).toBe(0);
  });

  it('fires only the binding whose settings were met', () => {
    const { runtime, playback } = setup();
    const bindings = data(
      binding({ id: 'one', triggerType: 'clock.time', sourceId: null, targetId: 'at one' }),
      binding({ id: 'two', triggerType: 'clock.time', sourceId: null, targetId: 'at two' }),
      binding({ id: 'off', triggerType: 'clock.time', sourceId: null, targetId: 'off', enabled: false }),
    );
    runtime.fireTrigger('clock.time', null, bindings, 'two');
    runtime.fireTrigger('clock.time', null, bindings, 'off');
    expect(shown(playback)).toEqual(['at two']);
  });

  it('holds back a trigger that keeps setting itself off, and lets it go again later', () => {
    const { runtime, playback, onStatusText, clock } = setup();
    const bindings = data(binding({ triggerType: 'overlay.shown', sourceId: 'cue' }));
    vi.mocked(playback.activateOverlay).mockImplementation(() => runtime.fireTrigger('overlay.shown', 'cue', bindings));
    runtime.fireTrigger('overlay.shown', 'cue', bindings);
    expect(playback.activateOverlay).toHaveBeenCalledTimes(8);
    expect(onStatusText).toHaveBeenCalledWith('Stopped a cue: its trigger kept setting itself off');
    vi.mocked(playback.activateOverlay).mockReset();
    clock.now = () => 7000;
    runtime.fireTrigger('overlay.shown', 'cue', bindings);
    expect(playback.activateOverlay).toHaveBeenCalledOnce();
  });
});
