import { describe, expect, it, vi } from 'vitest';
import { createAutomationRuntime, type Automation, type AutomationPlaybackPort, type Cue } from '@lumacast/automation';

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
  return { playback, clock, onProgress, runtime: createAutomationRuntime(() => ({ playback, clock, onProgress })) };
}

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
