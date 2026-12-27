import { describe, expect, it, vi } from 'vitest';
import { clockTriggers, outputTriggers, sceneTriggers, seeOutputs, seeTimers, timerTriggers, triggerProblem, watchMinutes, type SeenOutputs, type StreamOutputState, type TriggerBinding } from '@lumacast/automation';
import type { Timer, TimerRunState } from '@lumacast/composition';

const binding = (overrides: Partial<TriggerBinding>): TriggerBinding => ({
  id: 'binding', triggerType: 'clock.time', sourceId: null, targetType: 'automation', targetId: 'auto', config: {}, enabled: true, createdAt: '', updatedAt: '', ...overrides,
});

describe('the clock', () => {
  const at = (time: string, days: number[], id = time) => binding({ id, config: { time, days } });

  it('fires what is set for this minute on this day', () => {
    // A Sunday.
    const minute = new Date(2026, 0, 4, 13, 0);
    const fired = clockTriggers([at('13:00', [0], 'sunday'), at('13:00', [1, 2, 3], 'weekday'), at('13:01', [0]), at('nonsense', [0]), at('13:00', [])], minute);
    expect(fired).toEqual([{ triggerType: 'clock.time', sourceId: null, bindingId: 'sunday' }]);
  });

  it('calls once at the start of each minute, and never for one it slept through', () => {
    vi.useFakeTimers({ now: new Date(2026, 0, 4, 12, 59, 30) });
    const clock = { now: () => Date.now(), setTimeout: (run: () => void, ms: number) => setTimeout(run, ms) as unknown as number, clearTimeout: (handle: number) => clearTimeout(handle) };
    const seen: string[] = [];
    const stop = watchMinutes(clock, (minute) => seen.push(`${minute.getHours()}:${minute.getMinutes()}`));
    vi.advanceTimersByTime(29_999);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(60_001);
    expect(seen).toEqual(['13:0', '13:1']);
    // Asleep for an hour and a bit: the clock moves and timers do not.
    vi.setSystemTime(new Date(2026, 0, 4, 14, 10, 20));
    vi.advanceTimersByTime(60_000);
    expect(seen).toEqual(['13:0', '13:1', '14:11']);
    // Set back a little by the time server: the same minute does not come twice.
    vi.setSystemTime(new Date(2026, 0, 4, 14, 10, 59));
    vi.advanceTimersByTime(1_000);
    expect(seen).toEqual(['13:0', '13:1', '14:11']);
    stop();
    vi.advanceTimersByTime(600_000);
    expect(seen).toHaveLength(3);
    vi.useRealTimers();
  });
});

describe('timers', () => {
  const START = new Date(2026, 0, 4, 9, 0).getTime();
  const countdown: Timer = {
    id: 'down', name: 'Timer', kind: 'countdown', durationSeconds: 60, targetTime: null, elapsedStartSeconds: 0, elapsedEndSeconds: null,
    allowOverrun: false, format: 'mm:ss', thresholds: [], order: 0, createdAt: '', updatedAt: '',
  };
  const running = (startedAtMs: number, accumulatedMs = 0): TimerRunState => ({ status: 'running', startedAtMs, accumulatedMs });
  const idle: TimerRunState = { status: 'idle', startedAtMs: null, accumulatedMs: 0 };
  const paused = (accumulatedMs: number): TimerRunState => ({ status: 'paused', startedAtMs: null, accumulatedMs });
  const reach = (seconds: number, sourceId = 'down') => binding({ id: `at ${seconds}`, triggerType: 'timer.reached', sourceId, config: { seconds } });
  const names = (fired: ReturnType<typeof timerTriggers>) => fired.map((event) => event.bindingId ?? event.triggerType);

  /** What fires at each moment, given what the timer was doing then. */
  function follow(timer: Timer, bindings: TriggerBinding[], ...moments: [number, TimerRunState][]) {
    let before = seeTimers([timer], {}, START);
    return moments.map(([seconds, run]) => {
      // Looked at all along, not only at the moments that matter.
      const lastRun = before.timers.get(timer.id)!.run;
      before = seeTimers([timer], { [timer.id]: lastRun }, Math.max(before.atMs, START + seconds * 1000 - 1000));
      const now = seeTimers([timer], { [timer.id]: run }, START + seconds * 1000);
      const fired = names(timerTriggers(bindings, before, now));
      before = now;
      return fired;
    });
  }

  it('starts, passes a time and ends once each', () => {
    expect(follow(countdown, [reach(30), reach(0), reach(60)], [0, running(START)], [29.7, running(START)], [30.2, running(START)], [31, running(START)], [60.1, running(START)], [61, running(START)]))
      .toEqual([['timer.started', 'at 60'], [], ['at 30'], [], ['at 0', 'timer.ended'], []]);
  });

  it('does not call carrying on a start, and does not pass a time while paused', () => {
    expect(follow(countdown, [reach(30)], [0, running(START)], [10, paused(10_000)], [100, running(START + 100_000, 10_000)], [120.5, running(START + 100_000, 10_000)], [122, idle], [123, running(START + 123_000)]))
      .toEqual([['timer.started'], [], [], ['at 30'], [], ['timer.started']]);
  });

  it('starts again when it is restarted without a reset', () => {
    expect(follow(countdown, [], [0, running(START)], [20, running(START + 20_000)])).toEqual([['timer.started'], ['timer.started']]);
  });

  it('counts up on a stopwatch', () => {
    const elapsed: Timer = { ...countdown, id: 'up', kind: 'elapsed' };
    expect(follow(elapsed, [reach(5, 'up')], [0, running(START)], [4, running(START)], [5.1, running(START)], [6, running(START)])).toEqual([['timer.started'], [], ['at 5'], []]);
  });

  it('follows a countdown to a time of day, which nobody starts', () => {
    const toTime: Timer = { ...countdown, kind: 'countdown-to-time', targetTime: '09:01' };
    const [first, half, end, after] = follow(toTime, [reach(30)], [1, idle], [30, idle], [60, idle], [62, idle]);
    expect([first, half, after]).toEqual([[], ['at 30'], []]);
    expect(end).toEqual(['timer.ended']);
  });

  it('says nothing about a timer it had not seen before', () => {
    expect(timerTriggers([], seeTimers([], {}, START), seeTimers([countdown], { down: running(START) }, START + 1000))).toEqual([]);
  });

  it('does not fire late for what it slept through, or when a countdown is set to a time gone by', () => {
    const toTime: Timer = { ...countdown, kind: 'countdown-to-time', targetTime: '09:01' };
    const before = seeTimers([toTime], {}, START);
    expect(timerTriggers([reach(30)], before, seeTimers([toTime], {}, START + 3_600_000))).toEqual([]);
    expect(timerTriggers([], before, seeTimers([{ ...toTime, targetTime: '08:00' }], {}, START + 100))).toEqual([]);
    // Started after a long while of nobody touching it.
    expect(names(timerTriggers([], seeTimers([countdown], {}, START), seeTimers([countdown], { down: running(START + 3_600_000) }, START + 3_600_000)))).toEqual(['timer.started']);
  });
});

describe('Stream', () => {
  const OFF: SeenOutputs['states'] = { youtube: 'off', zoom: 'off', recording: 'off', replay: 'off' };
  function follow(id: keyof typeof OFF, ...states: StreamOutputState[]) {
    let before = seeOutputs(null, OFF);
    return states.map((state) => {
      const now = seeOutputs(before, { ...OFF, [id]: state });
      const fired = outputTriggers(before, now).map((event) => `${event.sourceId} ${event.triggerType.slice('output.'.length)}`);
      before = now;
      return fired;
    });
  }

  it('starts once the stream is really on, and stays live through a reconnect', () => {
    expect(follow('youtube', 'starting', 'on', 'starting', 'on', 'off')).toEqual([[], ['youtube started', 'stream started'], [], [], ['youtube stopped', 'stream stopped']]);
  });

  it('tells a failed start from a stream that broke, and a paused recording from a stopped one', () => {
    expect(follow('zoom', 'starting', 'error', 'error', 'off')).toEqual([[], ['zoom failed', 'stream failed'], [], []]);
    expect(follow('zoom', 'on', 'error')[1]).toEqual(['zoom stopped', 'zoom failed', 'stream stopped', 'stream failed']);
    expect(follow('recording', 'on', 'paused', 'on', 'off')).toEqual([['recording started'], [], [], ['recording stopped']]);
  });

  it('counts several services as one stream', () => {
    const one = seeOutputs(null, { ...OFF, youtube: 'on' });
    const two = seeOutputs(one, { ...OFF, youtube: 'on', zoom: 'on' });
    expect(outputTriggers(one, two).map(({ sourceId }) => sourceId)).toEqual(['zoom']);
    expect(outputTriggers(two, one).map(({ sourceId }) => sourceId)).toEqual(['zoom']);
  });

  it('still opens a trigger made for an output Stream no longer has', () => {
    expect(triggerProblem('output.started', 'ndi', {})).toBeNull();
    expect(triggerProblem('output.started', 'fax', {})).toMatch(/sourceId must be one of \[stream, youtube, zoom, recording, replay\]/);
  });

  it('finds a scene by its name when its id came from another computer', () => {
    const scenes = [{ id: 'a', name: 'Wide' }, { id: 'b', name: 'Close up' }];
    const scene = (id: string, sourceId: string, name: string) => binding({ id, triggerType: 'scene.live', sourceId, config: { name } });
    const bindings = [scene('by id', 'b', 'Old name'), scene('by name', 'elsewhere', 'Close up'), scene('other', 'a', 'Close up')];
    expect(sceneTriggers(bindings, scenes, 'b').map(({ bindingId }) => bindingId)).toEqual(['by id', 'by name']);
  });
});

describe('what a trigger needs', () => {
  it('names what is missing, and leaves slide triggers alone', () => {
    expect(triggerProblem('slide.take', null, {})).toBeNull();
    expect(triggerProblem('app.startup', null, {})).toBeNull();
    expect(triggerProblem('clock.time', null, { time: '13:00', days: [0, 6] })).toBeNull();
    for (const config of [{}, { time: '1pm', days: [0] }, { time: '13:00', days: [] }, { time: '13:00', days: [7] }, { time: '13:00', days: [1, 1] }]) {
      expect(triggerProblem('clock.time', null, config)).toMatch(/HH:mm/);
    }
    expect(triggerProblem('timer.reached', 'timer', {})).toMatch(/seconds/);
    expect(triggerProblem('timer.reached', 'timer', { seconds: 0 })).toBeNull();
    expect(triggerProblem('timer.ended', null, {})).toMatch(/sourceId/);
    expect(triggerProblem('page.opened', 'stream', {})).toBeNull();
    expect(triggerProblem('page.opened', 'settings', {})).toMatch(/show, stream/);
    expect(triggerProblem('output.started', 'stream', {})).toBeNull();
    expect(triggerProblem('output.started', 'twitch', {})).toMatch(/youtube/);
  });
});
