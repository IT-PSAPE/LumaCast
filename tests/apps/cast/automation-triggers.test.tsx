// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AutomationTriggerEventDetail, TriggerBinding } from '@lumacast/automation';
import type { Timer, TimerRunState } from '@lumacast/composition';
import type { StreamShortcutProfile } from '@lumacast/stream-model';
import type { StudioLiveState } from '@lumacast/stream-studio';
import { AutomationTriggers } from '../../../apps/cast/renderer/features/automation/automation-triggers';
import { useStreamControl } from '../../../apps/cast/renderer/contexts/stream-control';
import { useNativeShortcuts } from '../../../apps/cast/renderer/runtime/native-shortcuts';
import { AUTOMATION_TRIGGER_EVENT } from '../../../apps/cast/renderer/utils/automation-events';

const sermon = {
  id: 'sermon', name: 'Sermon', kind: 'countdown', durationSeconds: 60, targetTime: null, elapsedStartSeconds: 0, elapsedEndSeconds: null, allowOverrun: false,
  format: 'mm:ss', thresholds: [], order: 0, createdAt: '', updatedAt: '',
} as unknown as Timer;
const app = {
  triggerBindings: [] as TriggerBinding[], timers: [sermon], runStates: {} as Record<string, TimerRunState>, readings: {} as object, activeOverlayIds: [] as string[], workbenchMode: 'show',
};
vi.mock('../../../apps/cast/renderer/contexts/use-project-content', () => ({ useProjectContent: () => app }));
vi.mock('../../../apps/cast/renderer/contexts/timers/timers-context', () => ({ useTimers: () => app }));
vi.mock('../../../apps/cast/renderer/contexts/playback/playback-context', () => ({ usePresentationOverlayLayer: () => app }));
vi.mock('../../../apps/cast/renderer/contexts/workbench-context', () => ({ useWorkbench: () => ({ state: app }) }));

const binding = (id: string, triggerType: TriggerBinding['triggerType'], sourceId: string | null, config: TriggerBinding['config'] = {}): TriggerBinding => ({
  id, triggerType, sourceId, targetType: 'automation', targetId: 'show', config, enabled: true, createdAt: '', updatedAt: '',
});
const off = { youtube: 'off', zoom: 'off', custom: 'off', recording: 'off', replay: 'off', ndi: 'off' } as const;
const studio = (change: Partial<StudioLiveState> = {}): StudioLiveState => ({ collectionId: 'c', programSceneId: 'wide', channels: off, destinationsReady: true, ...change });

let fired: AutomationTriggerEventDetail[] = [];
const listen = (event: Event) => { fired.push((event as CustomEvent<AutomationTriggerEventDetail>).detail); };
const take = () => { const seen = fired; fired = []; return seen; };

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 0, 4, 12, 59, 30) });
  Object.assign(app, { triggerBindings: [], timers: [sermon], runStates: {}, readings: {}, activeOverlayIds: [], workbenchMode: 'show' });
  useStreamControl.setState({ run: null, live: null });
  useNativeShortcuts.setState({ profile: { scenes: [{ id: 'wide', name: 'Wide' }, { id: 'close', name: 'Close' }] } as unknown as StreamShortcutProfile });
  fired = [];
  window.addEventListener(AUTOMATION_TRIGGER_EVENT, listen);
});
afterEach(() => { cleanup(); window.removeEventListener(AUTOMATION_TRIGGER_EVENT, listen); vi.useRealTimers(); });

function mount() {
  const view = render(<AutomationTriggers />, { wrapper: StrictMode });
  return (change: Partial<typeof app>) => { Object.assign(app, change); view.rerender(<AutomationTriggers />); };
}

it('fires at one o\'clock on the chosen day, once, and not for a trigger that was removed', () => {
  app.triggerBindings = [binding('one', 'clock.time', null, { time: '13:00', days: [0] }), binding('monday', 'clock.time', null, { time: '13:00', days: [1] })];
  const update = mount();
  act(() => { vi.advanceTimersByTime(29_000); });
  expect(take()).toEqual([]);
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(take()).toEqual([{ triggerType: 'clock.time', sourceId: null, bindingId: 'one' }]);
  update({ triggerBindings: [] });
  act(() => { vi.advanceTimersByTime(7 * 24 * 60 * 60_000); });
  expect(take()).toEqual([]);
});

it('follows a timer from its start to its end', () => {
  app.triggerBindings = [binding('ten', 'timer.reached', 'sermon', { seconds: 10 })];
  const update = mount();
  update({ runStates: { sermon: { status: 'running', startedAtMs: Date.now(), accumulatedMs: 0 } } });
  expect(take()).toEqual([{ triggerType: 'timer.started', sourceId: 'sermon' }]);
  const secondsLater = (count: number) => { for (let second = 0; second < count; second += 1) { vi.setSystemTime(Date.now() + 1_000); update({ readings: {} }); } };
  secondsLater(49);
  expect(take()).toEqual([]);
  secondsLater(2);
  expect(take()).toEqual([{ triggerType: 'timer.reached', sourceId: 'sermon', bindingId: 'ten' }]);
  secondsLater(12);
  expect(take()).toEqual([{ triggerType: 'timer.ended', sourceId: 'sermon' }]);
});

it('says which overlays and pages appear, but not what was there at launch', () => {
  app.activeOverlayIds = ['logo'];
  const update = mount();
  expect(take()).toEqual([]);
  update({ activeOverlayIds: ['title'] });
  expect(take()).toEqual([{ triggerType: 'overlay.shown', sourceId: 'title' }, { triggerType: 'overlay.hidden', sourceId: 'logo' }]);
  update({ workbenchMode: 'settings' });
  expect(take()).toEqual([]);
  update({ workbenchMode: 'stream' });
  expect(take()).toEqual([{ triggerType: 'page.opened', sourceId: 'stream' }]);
});

it('follows Stream from when it loads, and leaves out a change of collection', () => {
  app.triggerBindings = [binding('wide', 'scene.live', 'wide', { name: 'Wide' }), binding('close', 'scene.live', 'close', { name: 'Close' })];
  mount();
  const say = (live: StudioLiveState | null) => act(() => useStreamControl.setState({ live }));
  say(studio({ channels: { ...off, ndi: 'on' } }));
  expect(take()).toEqual([]);
  say(studio({ programSceneId: 'close', channels: { ...off, ndi: 'on', youtube: 'on' } }));
  expect(take()).toEqual([
    { triggerType: 'output.started', sourceId: 'youtube' }, { triggerType: 'output.started', sourceId: 'stream' },
    { triggerType: 'scene.live', sourceId: 'close', bindingId: 'close' },
  ]);
  say(studio({ collectionId: 'other', programSceneId: 'wide', channels: { ...off, youtube: 'on' } }));
  expect(take()).toEqual([{ triggerType: 'output.stopped', sourceId: 'ndi' }]);
  say(null);
  say(studio());
  expect(take()).toEqual([]);
});
