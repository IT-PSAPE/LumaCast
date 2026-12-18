import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  createScheduleRuntime,
  selectActiveSchedule,
  type ScheduleRuntimePorts,
  type ScheduleRuntimeCallbacks,
  type ScheduleSelectionInput,
} from '@lumacast/automation';
import type { PlaybackSchedule } from '@lumacast/automation';
import type { ItemRef } from '@lumacast/composition';

const ITEM_REF: ItemRef = { type: 'presentation', id: 'item1' };
const OTHER_REF: ItemRef = { type: 'lyric', id: 'song9' };

function makeTimingSchedule(
  overrides: Partial<PlaybackSchedule & { kind: 'slide-timing' }> = {},
): PlaybackSchedule & { kind: 'slide-timing' } {
  return {
    id: 'sched1',
    itemRef: ITEM_REF,
    enabled: true,
    kind: 'slide-timing',
    steps: [
      { slideId: 's1', durationMs: 2000 },
      { slideId: 's2', durationMs: 3000 },
      { slideId: 's3', durationMs: 1000 },
    ],
    ...overrides,
  };
}

function makeAudioSchedule(
  overrides: Partial<PlaybackSchedule & { kind: 'audio-sync' }> = {},
): PlaybackSchedule & { kind: 'audio-sync' } {
  return {
    id: 'sched2',
    itemRef: ITEM_REF,
    enabled: true,
    kind: 'audio-sync',
    audioAssetId: 'audio1',
    markers: [
      { id: 'm1', timeMs: 1000, slideId: 's1' },
      { id: 'm2', timeMs: 3000, slideId: 's2' },
      { id: 'm3', timeMs: 5000, slideId: 's3' },
    ],
    ...overrides,
  };
}

interface TestContext {
  clock: { now: () => number; advance: (ms: number) => void };
  ports: ScheduleRuntimePorts;
  callbacks: ScheduleRuntimeCallbacks;
  activateSlide: ReturnType<typeof vi.fn>;
  onSuspend: ReturnType<typeof vi.fn>;
  onResume: ReturnType<typeof vi.fn>;
  onSlideTransition: ReturnType<typeof vi.fn>;
  onSyncSuspended: ReturnType<typeof vi.fn>;
  onSyncResumed: ReturnType<typeof vi.fn>;
  audioPlaying: boolean;
  audioTime: number;
  armedAudioId: string | null;
  createRuntime: () => ReturnType<typeof createScheduleRuntime>;
}

function createTestContext(): TestContext {
  let time = 0;
  const clock = {
    now: () => time,
    advance: (ms: number) => { time += ms; },
  };

  const activateSlide = vi.fn();
  const onSuspend = vi.fn();
  const onResume = vi.fn();
  const onSlideTransition = vi.fn();
  const onSyncSuspended = vi.fn();
  const onSyncResumed = vi.fn();

  const ctx: TestContext = {
    clock,
    ports: null as unknown as ScheduleRuntimePorts,
    callbacks: { onSlideTransition, onSyncSuspended, onSyncResumed },
    activateSlide,
    onSuspend,
    onResume,
    onSlideTransition,
    onSyncSuspended,
    onSyncResumed,
    audioPlaying: false,
    audioTime: 0,
    armedAudioId: null,
    createRuntime: () => createScheduleRuntime(() => ctx.ports, () => ctx.callbacks, clock),
  };

  ctx.ports = {
    slides: { activateSlide },
    sync: { onSuspend, onResume },
    audio: {
      isPlaying: () => ctx.audioPlaying,
      getCurrentTime: () => ctx.audioTime,
      armedAudioAssetId: () => ctx.armedAudioId,
    },
  };

  return ctx;
}

describe('schedule-runtime', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = createTestContext();
  });

  describe('slide-timing', () => {
    // Advances the clock by each amount and ticks; returns the slides activated, in order.
    function drive(
      advances: number[],
      { schedule = makeTimingSchedule(), anchor }: { schedule?: PlaybackSchedule; anchor?: { liveSlideId: string } } = {},
    ): string[] {
      const rt = ctx.createRuntime();
      rt.start(schedule, anchor);
      for (const ms of advances) {
        ctx.clock.advance(ms);
        rt.tick();
      }
      return ctx.activateSlide.mock.calls.map(([ref, slideId]) => {
        expect(ref).toBe(ITEM_REF);
        return slideId;
      });
    }

    it.each<[string, number[], string[], Parameters<typeof drive>[1]?]>([
      ['transitions to the next slide when the current step expires', [2000], ['s2']],
      ['does not transition before the step duration elapses', [1999], []],
      ['transitions through all steps sequentially', [2000, 3000], ['s2', 's3']],
      ['holds on the last step without looping', [2000, 3000, 1000, 5000], ['s2', 's3']],
      ['never activates synchronously on start (safe to enable while editing)', [0], []],
      ['anchors the timer on the actual live slide instead of step zero: not early', [2999], [], { anchor: { liveSlideId: 's2' } }],
      ['anchors the timer on the actual live slide instead of step zero: fires on time', [2999, 1], ['s3'], { anchor: { liveSlideId: 's2' } }],
      ['holds when the live slide is unknown instead of pretending the first step', [10000], [], { anchor: { liveSlideId: 'deleted-slide' } }],
      // 2000 (s1) + 3000 (s2) = 5000 elapsed; lands on s3 in a single tick.
      ['catches up through multiple expired steps and fires once for the landed slide', [6000], ['s3']],
      ['does nothing for an empty step list', [10000], [], { schedule: makeTimingSchedule({ steps: [] }) }],
    ])('%s', (_title, advances, expected, options) => {
      expect(drive(advances, options)).toEqual(expected);
    });

    it('restarts the duration after a manual timed-slide action', () => {
      const rt = ctx.createRuntime();
      rt.start(makeTimingSchedule());

      ctx.clock.advance(2000);
      rt.onManualSlide();
      rt.tick();

      expect(ctx.activateSlide).not.toHaveBeenCalled();
    });

    it('timed manual slide change restarts timing from the actual live slide without suspending', () => {
      const rt = ctx.createRuntime();
      rt.start(makeTimingSchedule());

      ctx.clock.advance(1000);
      rt.onManualSlide({ liveSlideId: 's2' });
      expect(rt.isSuspended()).toBe(false);
      expect(ctx.onSuspend).not.toHaveBeenCalled();

      ctx.clock.advance(2999);
      rt.tick();
      expect(ctx.activateSlide).not.toHaveBeenCalled();

      ctx.clock.advance(1);
      rt.tick();
      expect(ctx.activateSlide).toHaveBeenCalledTimes(1);
      expect(ctx.activateSlide).toHaveBeenCalledWith(ITEM_REF, 's3');
    });

    it('timed manual change to an unknown slide holds', () => {
      const rt = ctx.createRuntime();
      rt.start(makeTimingSchedule());

      rt.onManualSlide({ liveSlideId: 'deleted-slide' });
      ctx.clock.advance(10000);
      rt.tick();

      expect(ctx.activateSlide).not.toHaveBeenCalled();
      expect(rt.isSuspended()).toBe(false);
    });
  });

  describe('audio-sync', () => {
    interface Scenario {
      armed?: string;
      markers?: Array<{ id: string; timeMs: number; slideId: string | null }>;
      /** Transport state when the schedule starts. */
      initial?: { time?: number; playing?: boolean };
    }

    // Each step sets the transport time (seconds), optionally flips play/pause, then ticks.
    // Returns the slides activated, in order.
    function drive(steps: Array<[time: number, playing?: boolean]>, scenario: Scenario = {}): string[] {
      const rt = ctx.createRuntime();
      ctx.armedAudioId = scenario.armed ?? 'audio1';
      ctx.audioPlaying = scenario.initial?.playing ?? true;
      ctx.audioTime = scenario.initial?.time ?? 0;
      rt.start(makeAudioSchedule(scenario.markers ? { markers: scenario.markers } : {}));
      for (const [time, playing] of steps) {
        ctx.audioTime = time;
        if (playing !== undefined) ctx.audioPlaying = playing;
        rt.tick();
      }
      const fired = ctx.activateSlide.mock.calls.map(([ref, slideId]) => {
        expect(ref).toBe(ITEM_REF);
        return slideId;
      });
      expect(ctx.onSlideTransition).toHaveBeenCalledTimes(fired.length);
      return fired;
    }

    const zeroMarkers = [
      { id: 'm0', timeMs: 0, slideId: 's1' },
      { id: 'm1', timeMs: 3000, slideId: 's2' },
    ];
    const unslidMarkers = [
      { id: 'm1', timeMs: 1000, slideId: null },
      { id: 'm2', timeMs: 3000, slideId: 's2' },
    ];

    it.each<[string, Array<[number, boolean?]>, string[], Scenario?]>([
      ['transitions when audio crosses a marker boundary', [[0.5], [1.5]], ['s1']],
      ['does not transition when audio is paused', [[1.5]], [], { initial: { playing: false } }],
      ['fires only the latest marker after a forward seek (skipped markers never fire)', [[0.5], [4.0]], ['s2']],
      ['re-fires the latest marker after a backward seek', [[3.5], [1.2]], ['s2', 's1']],
      // Loop wrap: transport jumps back near zero.
      ['re-fires from the top after an audio loop wrap', [[5.5], [0.2], [1.2]], ['s3', 's1']],
      ['first playing tick resolves the latest marker at/below the transport position', [[4.0], [5.5]], ['s2', 's3'], { initial: { time: 4.0 } }],
      ['first playing tick resolves a marker at zero', [[0.05]], ['s1'], { initial: { time: 0.05 }, markers: zeroMarkers }],
      ['does not refire the unchanged marker on every tick', [[1.5], [1.6], [1.7]], ['s1']],
      ['seek after playback began resolves the new destination even while paused', [[1.5], [4.0, false]], ['s1', 's2']],
      ['paused seek within the same marker region does not refire', [[1.5], [1.8, false]], ['s1']],
      ['seek before playback began does not fire while paused, then fires on play', [[4.0], [4.0, true]], ['s2'], { initial: { playing: false } }],
      ['backward seek while paused restores the latest marker', [[3.5], [1.2, false]], ['s2', 's1']],
      ['audio triggers still fire exactly once per marker', [[1.5], [1.6], [3.5], [3.6]], ['s1', 's2']],
      // Still inside marker m1's region after resuming: no refire.
      ['freezes while paused and continues without spurious fires on resume', [[1.5], [2.5, false], [2.5, true], [3.5]], ['s1', 's2']],
      ['does not transition for the wrong audio asset', [[1.5]], [], { armed: 'other-audio' }],
      ['ignores markers with no slide and keeps tracking', [[1.5], [3.5]], ['s2'], { markers: unslidMarkers }],
    ])('%s', (_title, steps, expected, scenario) => {
      expect(drive(steps, scenario)).toEqual(expected);
    });

    it('manual slide suspends audio even while paused until explicit resume', () => {
      const rt = ctx.createRuntime();
      ctx.armedAudioId = 'audio1';
      ctx.audioPlaying = false;
      rt.start(makeAudioSchedule());

      rt.onManualSlide();
      expect(rt.isSuspended()).toBe(true);

      ctx.audioPlaying = true;
      ctx.audioTime = 1.5;
      rt.tick();
      expect(ctx.activateSlide).not.toHaveBeenCalled();

      rt.resume();
      ctx.audioTime = 1.6;
      rt.tick();
      expect(ctx.activateSlide).toHaveBeenCalledTimes(1);
    });
  });

  describe('manual interruption', () => {
    it('suspends sync on manual slide activation', () => {
      const rt = ctx.createRuntime();
      rt.start(makeAudioSchedule());

      rt.onManualSlide();

      expect(ctx.onSuspend).toHaveBeenCalled();
      expect(ctx.onSyncSuspended).toHaveBeenCalled();
      expect(rt.isSuspended()).toBe(true);
    });

    it('does not suspend if already suspended', () => {
      const rt = ctx.createRuntime();
      rt.start(makeAudioSchedule());

      rt.onManualSlide();
      ctx.onSuspend.mockClear();
      ctx.onSyncSuspended.mockClear();

      rt.onManualSlide();

      expect(ctx.onSuspend).not.toHaveBeenCalled();
    });

    it('does not suspend for schedule-initiated activations', () => {
      const rt = ctx.createRuntime();
      ctx.armedAudioId = 'audio1';
      ctx.audioPlaying = true;
      ctx.callbacks.onSlideTransition = () => {
        // Mirrors the provider guard: events fired while the runtime's own
        // activation flag is set are never treated as manual.
        if (!rt.isScheduleActivation()) rt.onManualSlide();
      };
      rt.start(makeAudioSchedule());

      ctx.audioTime = 1.5;
      rt.tick();

      expect(ctx.onSuspend).not.toHaveBeenCalled();
      expect(rt.isSuspended()).toBe(false);
    });

    it('resume explicitly re-anchors the timer', () => {
      const rt = ctx.createRuntime();
      rt.start(makeTimingSchedule());

      rt.onManualSlide();
      expect(rt.isSuspended()).toBe(false);

      rt.resume({ liveSlideId: 's1' });
      expect(rt.isSuspended()).toBe(false);
      expect(ctx.onResume).toHaveBeenCalled();
      expect(ctx.onSyncResumed).toHaveBeenCalled();

      ctx.clock.advance(2000);
      rt.tick();
      expect(ctx.activateSlide).toHaveBeenCalledWith(ITEM_REF, 's2');
    });

    it('resume is a no-op without an active schedule', () => {
      const rt = ctx.createRuntime();

      rt.resume();

      expect(ctx.onResume).not.toHaveBeenCalled();
      expect(ctx.onSyncResumed).not.toHaveBeenCalled();
    });
  });

  describe('deletion / stop', () => {
    it('stops transitions after stop is called', () => {
      const rt = ctx.createRuntime();
      rt.start(makeTimingSchedule());

      ctx.clock.advance(2000);
      rt.tick();
      expect(ctx.activateSlide).toHaveBeenCalledTimes(1);

      rt.stop();
      expect(rt.getActiveSchedule()).toBeNull();
      ctx.clock.advance(3000);
      rt.tick();
      expect(ctx.activateSlide).toHaveBeenCalledTimes(1);
    });

    it('does nothing when no schedule is active', () => {
      const rt = ctx.createRuntime();

      ctx.clock.advance(5000);
      rt.tick();

      expect(ctx.activateSlide).not.toHaveBeenCalled();
    });

    it('does not start a disabled schedule', () => {
      const rt = ctx.createRuntime();
      rt.start(makeTimingSchedule({ enabled: false }));

      expect(rt.getActiveSchedule()).toBeNull();
      ctx.clock.advance(5000);
      rt.tick();

      expect(ctx.activateSlide).not.toHaveBeenCalled();
    });

    it('exposes the active schedule', () => {
      const rt = ctx.createRuntime();
      const schedule = makeTimingSchedule();
      rt.start(schedule);

      expect(rt.getActiveSchedule()).toBe(schedule);
    });
  });

  describe('isScheduleActivation', () => {
    it('returns true during a schedule-initiated callback', () => {
      let capturedIsSchedule = false;
      const rt = ctx.createRuntime();
      ctx.callbacks.onSlideTransition = () => {
        capturedIsSchedule = rt.isScheduleActivation();
      };

      ctx.armedAudioId = 'audio1';
      ctx.audioPlaying = true;
      rt.start(makeAudioSchedule());

      ctx.audioTime = 1.5;
      rt.tick();

      expect(capturedIsSchedule).toBe(true);
    });

    it('returns false outside of a callback', () => {
      const rt = ctx.createRuntime();
      rt.start(makeTimingSchedule());

      expect(rt.isScheduleActivation()).toBe(false);
    });
  });

  describe('setActiveSchedule', () => {
    it('starts a new enabled schedule', () => {
      const rt = ctx.createRuntime();
      rt.setActiveSchedule(makeTimingSchedule());

      ctx.clock.advance(2000);
      rt.tick();

      expect(ctx.activateSlide).toHaveBeenCalled();
    });

    it('stops when given null', () => {
      const rt = ctx.createRuntime();
      rt.setActiveSchedule(makeTimingSchedule());
      rt.setActiveSchedule(null);

      ctx.clock.advance(5000);
      rt.tick();

      expect(ctx.activateSlide).not.toHaveBeenCalled();
    });

    it('stops when given a disabled schedule', () => {
      const rt = ctx.createRuntime();
      rt.setActiveSchedule(makeTimingSchedule());
      rt.setActiveSchedule(makeTimingSchedule({ enabled: false }));

      ctx.clock.advance(5000);
      rt.tick();

      expect(ctx.activateSlide).not.toHaveBeenCalled();
    });

    it('replaces the running schedule (track/item change stops the old one)', () => {
      const rt = ctx.createRuntime();
      rt.setActiveSchedule(makeTimingSchedule());

      rt.setActiveSchedule(makeAudioSchedule());
      expect(rt.getActiveSchedule()?.id).toBe('sched2');

      // The old slide-timing timer is gone: advancing the clock fires nothing
      // until the audio transport drives.
      ctx.clock.advance(10000);
      rt.tick();
      expect(ctx.activateSlide).not.toHaveBeenCalled();
    });
  });

  describe('selectActiveSchedule', () => {
    function baseInput(overrides: Partial<ScheduleSelectionInput> = {}): ScheduleSelectionInput {
      return {
        schedules: [],
        outputItemRef: ITEM_REF,
        armedAudioAssetId: null,
        itemExists: () => true,
        audioAssetExists: () => true,
        ...overrides,
      };
    }

    const timing = makeTimingSchedule();
    const audioSync = makeAudioSchedule();
    const otherItemAudio = makeAudioSchedule({ itemRef: OTHER_REF });

    // [title, input overrides, expected schedule]
    it.each<[string, Partial<ScheduleSelectionInput>, PlaybackSchedule | null]>([
      ['selects the slide-timing schedule matching the output item', { schedules: [timing] }, timing],
      ['ignores slide-timing schedules for other items', { schedules: [makeTimingSchedule({ itemRef: OTHER_REF })] }, null],
      ['ignores disabled schedules', { schedules: [makeTimingSchedule({ enabled: false })] }, null],
      ['ignores slide-timing schedules with no steps', { schedules: [makeTimingSchedule({ steps: [] })] }, null],
      ['ignores schedules whose item was deleted', { schedules: [timing], itemExists: () => false }, null],
      // Selection is transport-state agnostic: pausing never swaps the track.
      ['prefers audio-sync matching the armed asset over slide-timing, even while paused', { schedules: [timing, audioSync], armedAudioAssetId: 'audio1' }, audioSync],
      ['falls back to slide-timing when the armed asset does not match', { schedules: [timing, audioSync], armedAudioAssetId: 'other-audio' }, timing],
      ['ignores audio-sync schedules whose asset was deleted', { schedules: [timing, audioSync], armedAudioAssetId: 'audio1', audioAssetExists: () => false }, timing],
      ['selects armed audio independently of the current output item', { schedules: [otherItemAudio], armedAudioAssetId: 'audio1' }, otherItemAudio],
      ['selects armed audio with initial empty output', { schedules: [audioSync], outputItemRef: null, armedAudioAssetId: 'audio1' }, audioSync],
      ['returns null with no output and no armed audio', { schedules: [timing], outputItemRef: null }, null],
      ['returns null for an empty schedule list', {}, null],
    ])('%s', (_title, overrides, expected) => {
      expect(selectActiveSchedule(baseInput(overrides))).toBe(expected);
    });
  });

  describe('final hold', () => {
    it('last timed step holds indefinitely without looping', () => {
      const rt = ctx.createRuntime();
      rt.start(makeTimingSchedule());

      ctx.clock.advance(2000);
      rt.tick();
      ctx.clock.advance(3000);
      rt.tick();
      ctx.clock.advance(1000);
      rt.tick();

      const callCount = ctx.activateSlide.mock.calls.length;

      ctx.clock.advance(100000);
      rt.tick();

      expect(ctx.activateSlide).toHaveBeenCalledTimes(callCount);
    });

    it('last audio marker holds: no transition after the final marker time', () => {
      const rt = ctx.createRuntime();
      ctx.armedAudioId = 'audio1';
      ctx.audioPlaying = true;
      rt.start(makeAudioSchedule());

      ctx.audioTime = 1.5;
      rt.tick();
      ctx.audioTime = 3.5;
      rt.tick();
      ctx.audioTime = 5.5;
      rt.tick();

      const callCount = ctx.activateSlide.mock.calls.length;

      ctx.audioTime = 6.0;
      rt.tick();
      ctx.audioTime = 7.0;
      rt.tick();

      expect(ctx.activateSlide).toHaveBeenCalledTimes(callCount);
    });
  });
});


describe('schedule updates and explicit resume', () => {
  it('preserves suspension and playhead history when an audio schedule is edited', () => {
    const ctx = createTestContext();
    const runtime = ctx.createRuntime();
    const schedule = makeAudioSchedule();
    ctx.armedAudioId = 'audio1';
    ctx.audioPlaying = true;
    ctx.audioTime = 1.5;
    runtime.start(schedule);
    runtime.tick();
    runtime.onManualSlide();
    runtime.setActiveSchedule({ ...schedule, markers: [...schedule.markers] });
    ctx.audioTime = 3.5;
    runtime.tick();
    expect(runtime.isSuspended()).toBe(true);
    expect(ctx.activateSlide).toHaveBeenCalledTimes(1);
  });
  it('explicit resume resolves the destination even while paused', () => {
    const ctx = createTestContext();
    const runtime = ctx.createRuntime();
    ctx.armedAudioId = 'audio1';
    ctx.audioTime = 3.5;
    ctx.audioPlaying = false;
    runtime.start(makeAudioSchedule());
    runtime.onManualSlide();
    runtime.resume();
    runtime.tick();
    expect(ctx.activateSlide).toHaveBeenCalledWith(ITEM_REF, 's2');
    runtime.tick();
    expect(ctx.activateSlide).toHaveBeenCalledTimes(1);
  });
  it('holds timing when the provider explicitly has no live slide', () => {
    const ctx = createTestContext();
    const runtime = ctx.createRuntime();
    runtime.start(makeTimingSchedule(), { liveSlideId: null });
    ctx.clock.advance(10000);
    runtime.tick();
    expect(ctx.activateSlide).not.toHaveBeenCalled();
  });
});


it('re-resolves the current marker after rebinding without clearing manual suspension', () => {
  const ctx = createTestContext();
  const runtime = ctx.createRuntime();
  ctx.armedAudioId = 'audio1';
  ctx.audioPlaying = true;
  ctx.audioTime = 1.5;
  const schedule = makeAudioSchedule();
  runtime.start(schedule);
  runtime.tick();
  runtime.setActiveSchedule({ ...schedule, itemRef: OTHER_REF, markers: [{ id: 'm1', timeMs: 1000, slideId: 'other-slide' }] });
  runtime.tick();
  expect(ctx.activateSlide).toHaveBeenLastCalledWith(OTHER_REF, 'other-slide');
  runtime.onManualSlide();
  runtime.setActiveSchedule(schedule);
  runtime.tick();
  expect(ctx.activateSlide).toHaveBeenCalledTimes(2);
});
