import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { AUTOMATION_LIVE_SLIDE_EVENT, AUTOMATION_TRIGGER_EVENT, type Automation, type AutomationStep, type Cue, type TriggerBinding } from '@lumacast/automation';
import type { Slide } from '@lumacast/composition';
import { AutomationProvider, useAutomation, useAutomationRun } from '../../../../../../apps/cast/renderer/features/automation/automation-context';
import type { PlaybackCommandPort } from '../../../../../../apps/cast/renderer/contexts/playback/playback-context';

// Covers #222: automation reaches playback through the unified PlaybackCommandPort
// rather than bypassing the playback boundary by importing context slices directly.

const mocks = vi.hoisted(() => ({
  cast: {
    snapshot: {} as unknown,
    mutatePatch: vi.fn(),
    runOperation: vi.fn(),
    setStatusText: vi.fn(),
  },
  project: {
    cues: [] as Cue[],
    automations: [] as Automation[],
    triggerBindings: [] as TriggerBinding[],
    cuesById: new Map<string, Cue>(),
    automationsById: new Map<string, Automation>(),
    liveSlidesById: new Map<string, Slide>(),
  },
  liveSlide: null as Slide | null,
  playbackCommands: {
    activateOverlay: vi.fn(),
    clearOverlay: vi.fn(),
    clearAllOverlays: vi.fn(),
    setMediaLayerAsset: vi.fn(),
    armVideo: vi.fn(),
    clearVideo: vi.fn(),
    armAudio: vi.fn(),
    clearAudio: vi.fn(),
    setCurrentStageId: vi.fn(),
    clearLayer: vi.fn(),
    clearAllLayers: vi.fn(),
  } as PlaybackCommandPort,
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({
    snapshot: mocks.cast.snapshot,
    mutatePatch: mocks.cast.mutatePatch,
    runOperation: mocks.cast.runOperation,
    setStatusText: mocks.cast.setStatusText,
  }),
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => mocks.project,
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/playback/playback-context', () => ({
  usePlaybackCommands: () => mocks.playbackCommands,
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/slide-context', () => ({
  useSlides: () => ({ liveSlide: mocks.liveSlide }),
}));

function wrapper({ children }: { children: ReactNode }) {
  return <AutomationProvider>{children}</AutomationProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.project.cues = [];
  mocks.project.automations = [];
  mocks.project.cuesById = new Map();
  mocks.project.automationsById = new Map();
  mocks.project.triggerBindings = [];
  mocks.project.liveSlidesById = new Map();
  mocks.liveSlide = null;
});

afterEach(() => {
  cleanup();
});

function makeCue(id: string, kind: Cue['kind'], payload: Cue['payload'], failurePolicy: Cue['failurePolicy'] = 'continue'): Cue {
  const now = new Date().toISOString();
  return {
    id,
    kind,
    payload,
    failurePolicy,
    createdAt: now,
    updatedAt: now,
  };
}

// A pause before or after a cue is a wait step beside it.
function makeAutomation(id: string, name: string, parts: Array<{ cue: Cue; delayBeforeMs?: number; delayAfterMs?: number }>): Automation {
  const now = new Date().toISOString();
  const steps: AutomationStep[] = parts.flatMap(({ cue, delayBeforeMs = 0, delayAfterMs = 0 }, index) => [
    ...(delayBeforeMs > 0 ? [{ id: `wait-before-${id}-${index}`, kind: 'wait' as const, durationMs: delayBeforeMs }] : []),
    { id: `step-${id}-${index}`, kind: 'cue' as const, cueId: cue.id },
    ...(delayAfterMs > 0 ? [{ id: `wait-after-${id}-${index}`, kind: 'wait' as const, durationMs: delayAfterMs }] : []),
  ]);
  return {
    id,
    name,
    description: '',
    order: 0,
    scopeLevel: 'global',
    onScopeExit: 'none',
    loopEnabled: false,
    loopCount: null,
    steps,
    createdAt: now,
    updatedAt: now,
  };
}

describe('automation playback boundary (#222)', () => {
  it('keeps the older run available to stop after a newer run finishes', async () => {
    vi.useFakeTimers();
    try {
      const cue = makeCue('overlay', 'overlay.activate', { overlayId: 'ov-1' });
      const slow = makeAutomation('a', 'Automation', [{ cue, delayAfterMs: 1000 }]);
      mocks.project.cues = [cue];
      mocks.project.cuesById = new Map([[cue.id, cue]]);
      mocks.project.automations = [slow];
      const { result, rerender } = renderHook(() => ({
        actions: useAutomation().actions,
        run: useAutomationRun('a'),
      }), { wrapper });

      let first!: Promise<void>;
      await act(async () => { first = result.current.actions.runAutomation('a'); });
      const firstId = result.current.run?.runId;
      expect(firstId).toBeDefined();

      mocks.project.automations = [makeAutomation('a', 'Automation', [{ cue }])];
      rerender();
      await act(async () => { await result.current.actions.runAutomation('a'); });
      expect(result.current.run).toMatchObject({ runId: firstId, outcome: null });

      await act(async () => {
        result.current.actions.stopAutomation('a', 'revert');
        await first;
      });
      expect(mocks.playbackCommands.clearOverlay).toHaveBeenCalledWith('ov-1');
      expect(result.current.run).toMatchObject({ outcome: 'finished' });
      expect(result.current.run?.runId).not.toBe(firstId);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a song-scoped automation running when output enters its generated blank', async () => {
    vi.useFakeTimers();
    try {
      const cue = makeCue('video', 'video.arm', { assetId: 'video' });
      const automation = {
        ...makeAutomation('song-automation', 'Song automation', [{ cue, delayBeforeMs: 50 }]),
        scopeLevel: 'item' as const, onScopeExit: 'cancel' as const,
      };
      mocks.project.cues = [cue];
      mocks.project.cuesById = new Map([[cue.id, cue]]);
      mocks.project.automations = [automation];
      mocks.project.automationsById = new Map([[automation.id, automation]]);
      const authored = { id: 's1', presentationId: null, lyricId: 'song' } as Slide;
      const blank = { ...authored, id: 'runtime:lyric:song:blank:end', runtimeBlank: 'end' } as Slide;
      mocks.project.liveSlidesById = new Map([[authored.id, authored], [blank.id, blank]]);
      mocks.project.triggerBindings = [{
        id: 'enter', sourceId: authored.id, triggerType: 'slide.activate', targetType: 'automation', targetId: automation.id,
        config: {}, enabled: true, createdAt: '', updatedAt: '',
      }];
      mocks.liveSlide = authored;
      const view = renderHook(() => useAutomation(), { wrapper });
      act(() => {
        window.dispatchEvent(new CustomEvent(AUTOMATION_TRIGGER_EVENT, { detail: { triggerType: 'slide.activate', sourceId: authored.id } }));
      });
      mocks.liveSlide = blank;
      view.rerender();
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      expect(mocks.playbackCommands.armVideo).toHaveBeenCalledWith('video');
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs Exit cleanup before output arming and does not repeat it on Activate', () => {
    const cue = makeCue('exit-clear', 'layer.clearAll', {});
    mocks.project.cues = [cue];
    mocks.project.cuesById = new Map([[cue.id, cue]]);
    mocks.project.triggerBindings = [{
      id: 'exit', sourceId: 's1', triggerType: 'slide.exit', targetType: 'cue', targetId: cue.id,
      config: {}, enabled: true, createdAt: '', updatedAt: '',
    }];
    mocks.liveSlide = { id: 's1' } as Slide;
    const view = renderHook(() => useAutomation(), { wrapper });
    const armIncoming = vi.fn();
    act(() => {
      window.dispatchEvent(new CustomEvent(AUTOMATION_LIVE_SLIDE_EVENT, { detail: { slideId: 's2' } }));
      armIncoming();
      window.dispatchEvent(new CustomEvent(AUTOMATION_TRIGGER_EVENT, { detail: { triggerType: 'slide.activate', sourceId: 's2' } }));
    });
    expect(mocks.playbackCommands.clearAllLayers).toHaveBeenCalledTimes(1);
    expect(vi.mocked(mocks.playbackCommands.clearAllLayers).mock.invocationCallOrder[0]).toBeLessThan(armIncoming.mock.invocationCallOrder[0]);
    mocks.liveSlide = { id: 's2' } as Slide;
    view.rerender();
    expect(mocks.playbackCommands.clearAllLayers).toHaveBeenCalledTimes(1);
  });

  it('fires Exit on output changes and unarming without repeating an activation transition', () => {
    const cue = makeCue('exit', 'audio.clear', {});
    mocks.project.cues = [cue];
    mocks.project.cuesById = new Map([[cue.id, cue]]);
    mocks.project.triggerBindings = ['s1', 's2'].map((sourceId) => ({
      id: sourceId, sourceId, triggerType: 'slide.exit', targetType: 'cue', targetId: cue.id,
      config: {}, enabled: true, createdAt: '', updatedAt: '',
    }));
    mocks.liveSlide = { id: 's1' } as Slide;
    const view = renderHook(() => useAutomation(), { wrapper });
    expect(mocks.playbackCommands.clearAudio).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new CustomEvent(AUTOMATION_TRIGGER_EVENT, {
        detail: { triggerType: 'slide.activate', sourceId: 's2' },
      }));
    });
    expect(mocks.playbackCommands.clearAudio).toHaveBeenCalledTimes(1);
    mocks.liveSlide = { id: 's2' } as Slide;
    view.rerender();
    expect(mocks.playbackCommands.clearAudio).toHaveBeenCalledTimes(1);
    mocks.liveSlide = null;
    view.rerender();
    view.rerender();
    expect(mocks.playbackCommands.clearAudio).toHaveBeenCalledTimes(2);
  });

  it('routes single cue playback execution strictly through PlaybackCommandPort', async () => {
    const videoCue = makeCue('cue-v1', 'video.arm', { assetId: 'asset-video-1' });
    mocks.project.cues = [videoCue];
    mocks.project.cuesById = new Map([[videoCue.id, videoCue]]);

    const { result } = renderHook(() => useAutomation(), { wrapper });

    await act(async () => {
      await result.current.actions.runCue('cue-v1');
    });

    expect(mocks.playbackCommands.armVideo).toHaveBeenCalledWith('asset-video-1');
    expect(mocks.playbackCommands.clearVideo).not.toHaveBeenCalled();
  });

  it('routes clearAll layers and audio/overlay cues through PlaybackCommandPort', async () => {
    const audioCue = makeCue('cue-a1', 'audio.arm', { assetId: 'audio-1' });
    const clearAllCue = makeCue('cue-clear-all', 'layer.clearAll', {});
    mocks.project.cues = [audioCue, clearAllCue];
    mocks.project.cuesById = new Map([
      [audioCue.id, audioCue],
      [clearAllCue.id, clearAllCue],
    ]);

    const { result } = renderHook(() => useAutomation(), { wrapper });

    await act(async () => {
      await result.current.actions.runCue('cue-a1');
      await result.current.actions.runCue('cue-clear-all');
    });

    expect(mocks.playbackCommands.armAudio).toHaveBeenCalledWith('audio-1');
    expect(mocks.playbackCommands.clearAllLayers).toHaveBeenCalledTimes(1);
  });

  it('reverts automation-applied cue effects via PlaybackCommandPort on revert lifecycle', async () => {
    const overlayCue = makeCue('cue-o1', 'overlay.activate', { overlayId: 'ov-1' });
    const revertCue = makeCue('cue-revert', 'flow.lifecycle', { action: 'revert', target: 'automation-1' });
    const automation = makeAutomation('automation-1', 'Test Automation', [
      { cue: overlayCue },
      { cue: overlayCue, delayBeforeMs: 1000 },
    ]);

    mocks.project.cues = [overlayCue, revertCue];
    mocks.project.cuesById = new Map([
      [overlayCue.id, overlayCue],
      [revertCue.id, revertCue],
    ]);
    mocks.project.automations = [automation];
    mocks.project.automationsById = new Map([[automation.id, automation]]);

    const { result } = renderHook(() => useAutomation(), { wrapper });

    let automationPromise: Promise<void> | undefined;
    await act(async () => {
      automationPromise = result.current.actions.runAutomation('automation-1');
      // allow initial cue to execute and enter delay
      await Promise.resolve();
    });

    expect(mocks.playbackCommands.activateOverlay).toHaveBeenCalledWith('ov-1');

    await act(async () => {
      await result.current.actions.runCue('cue-revert');
      await automationPromise;
    });

    expect(mocks.playbackCommands.clearOverlay).toHaveBeenCalledWith('ov-1');
  });

  it('exposes a cancel-active-automations action that cancels runs across scopes', async () => {
    const overlayCue = makeCue('cue-o1', 'overlay.activate', { overlayId: 'ov-1' });
    const automation = makeAutomation('automation-1', 'Test Automation', [
      { cue: overlayCue, delayAfterMs: 1000 },
    ]);

    mocks.project.cues = [overlayCue];
    mocks.project.cuesById = new Map([[overlayCue.id, overlayCue]]);
    mocks.project.automations = [automation];
    mocks.project.automationsById = new Map([[automation.id, automation]]);

    const { result } = renderHook(() => useAutomation(), { wrapper });

    let automationPromise: Promise<void> | undefined;
    await act(async () => {
      automationPromise = result.current.actions.runAutomation('automation-1');
      await Promise.resolve();
    });

    expect(mocks.playbackCommands.activateOverlay).toHaveBeenCalledWith('ov-1');

    await act(async () => {
      result.current.actions.cancelActiveAutomations();
      await automationPromise;
    });

    expect(mocks.playbackCommands.clearOverlay).not.toHaveBeenCalled();
  });

  // #222 acceptance criterion: prove automation and operator writes cannot
  // interleave into an inconsistent arm state, OR document precisely why they
  // still can and what #134 must do about it. They still can — this test pins
  // that honestly rather than asserting a serialization the seam does not
  // provide.
  //
  // What the seam DID fix: automation no longer reaches around the playback
  // boundary into context slices, so there is now exactly one named write path
  // and #134 has a single place to intercept.
  //
  // What it did NOT fix: the port is a facade over the same state setters the
  // operator UI drives. `applyCueAction` is synchronous per cue, but
  // `executeCue` awaits `cancellableDelay` BETWEEN cues, so an operator write
  // lands mid-automation and is silently overwritten by the next cue. Resolution is
  // last-write-wins and neither side can observe that the other acted.
  //
  // #134 must therefore make the headless machine the single owner of arm
  // state and give it a serialized, ordered transition queue — routing both
  // writers through this port is a prerequisite, not the fix.
  it('DOCUMENTS THE REMAINING GAP (#222/#134): an operator write mid-automation is silently overwritten', async () => {
    const armed: Array<string | null> = [];
    const statefulPort = {
      ...mocks.playbackCommands,
      armVideo: vi.fn((assetId: string) => { armed.push(assetId); }),
      clearVideo: vi.fn(() => { armed.push(null); }),
    } as unknown as PlaybackCommandPort;
    const original = mocks.playbackCommands;
    mocks.playbackCommands = statefulPort;

    try {
      const armA = makeCue('cue-arm-a', 'video.arm', { assetId: 'asset-A' });
      const armB = makeCue('cue-arm-b', 'video.arm', { assetId: 'asset-B' });
      const automation = makeAutomation('automation-race', 'Race Automation', [
        { cue: armA },
        { cue: armB, delayBeforeMs: 20 },
      ]);

      mocks.project.cues = [armA, armB];
      mocks.project.cuesById = new Map([[armA.id, armA], [armB.id, armB]]);
      mocks.project.automations = [automation];
      mocks.project.automationsById = new Map([[automation.id, automation]]);

      const { result } = renderHook(() => useAutomation(), { wrapper });

      let automationPromise: Promise<void> | undefined;
      await act(async () => {
        automationPromise = result.current.actions.runAutomation('automation-race');
        await Promise.resolve();
      });

      // The automation has applied its first cue and is now awaiting the delay
      // before its second. This is the window an operator write lands in.
      expect(armed).toEqual(['asset-A']);

      await act(async () => {
        // The operator clears video through the same port the operator UI uses.
        statefulPort.clearVideo();
        await automationPromise;
      });

      // The automation's second cue ran after the operator's clear and overwrote it.
      // Nothing rejected, nothing was reported, and neither writer observed the
      // other — exactly the last-write-wins hazard #134 must remove.
      expect(armed).toEqual(['asset-A', null, 'asset-B']);
    } finally {
      mocks.playbackCommands = original;
    }
  });

  it('proves automation-context.tsx does not import direct playback slice hooks', () => {
    const filePath = path.resolve(__dirname, '../../../../../../apps/cast/renderer/features/automation/automation-context.tsx');
    const content = fs.readFileSync(filePath, 'utf8');

    const forbiddenHooks = [
      'useAudio',
      'useVideo',
      'useStagePlayback',
      'usePresentationMediaLayer',
      'usePresentationOverlayLayer',
      'usePresentationLayerActions',
      'usePresentationLayers',
      'usePresentationRenderLayer',
    ];

    for (const hook of forbiddenHooks) {
      expect(content).not.toContain(hook);
    }
    expect(content).toContain('usePlaybackCommands');
  });
});
