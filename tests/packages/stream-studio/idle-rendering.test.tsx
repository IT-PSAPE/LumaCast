// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProject, type StreamAPI, type StreamWorkspace } from '@lumacast/stream-model';
import { useLiveFigures } from '../../../packages/stream-studio/src/application/live-figures';
import { StreamStudioProvider } from '../../../packages/stream-studio/src/application/stream-studio-provider';
import { useStreamStudio } from '../../../packages/stream-studio/src/application/stream-studio-context';
import { useWorkbenchContext } from '../../../packages/stream-studio/src/application/workbench-context';
import { createMeterLevels, useMeterLevel, useMeteredSourceIds, type MeterLevelStore } from '../../../packages/stream-studio/src/audio/meter-levels';
import { createSource } from '../../../packages/stream-studio/src/shared/source-factory';
import { AudioMeter } from '../../../packages/ui/src/meter';

const composition = vi.hoisted(() => ({ props: [] as Record<string, unknown>[] }));
vi.mock('../../../packages/stream-studio/src/canvas/canvas-composition', () => ({
  CanvasComposition: (props: Record<string, unknown>) => { composition.props.push(props); return null; },
}));
vi.mock('../../../packages/stream-studio/src/audio/audio-mixer', () => ({ AudioMixerEngine: class {} }));
vi.mock('../../../packages/stream-studio/src/application/app-dialogs', () => ({ AppDialogs: () => null }));

beforeEach(() => {
  vi.useFakeTimers();
  composition.props = [];
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: Object.assign(new EventTarget(), { enumerateDevices: () => Promise.resolve([]) }) });
});
afterEach(() => { cleanup(); vi.useRealTimers(); Reflect.deleteProperty(navigator, 'mediaDevices'); });

const level = (value: number) => ({ left: value, right: value });

function studioApi(project: StreamWorkspace['project']): StreamAPI {
  const workspace = {
    activeCollectionId: 'c', collections: [{ id: 'c', name: 'C' }], activeProfileId: 'p', profiles: [{ id: 'p', name: 'P' }], project,
  } as unknown as StreamWorkspace;
  const known: Record<string, unknown> = {
    platform: 'darwin', ndi: undefined,
    loadProject: () => Promise.resolve(workspace),
    getRuntimeStats: () => Promise.resolve({ cpuPercent: 1, memoryMb: 2, diskFreeBytes: 3, recordingBytes: 4 }),
  };
  return new Proxy(known, {
    get: (target, key) => key in target ? target[key as string]
      // Nothing else answers: subscriptions stay silent and requests stay pending.
      : typeof key === 'string' && key.startsWith('on') ? () => () => undefined : () => new Promise(() => undefined),
  }) as unknown as StreamAPI;
}

it('renders only the figures while the clock, stats and meters tick', async () => {
  const project = createDefaultProject('darwin');
  const text = createSource('text', project.output, 'Title');
  project.scenes[0]!.sources = [text];
  const renders = { workbench: 0, figures: 0, meter: 0 };
  let levels: MeterLevelStore | undefined;
  let runtimeId = '';
  let showError: (message: string) => void = () => undefined;
  function Workbench() {
    const { features, runtime, actions } = useWorkbenchContext();
    renders.workbench += 1;
    showError = actions.setActionError;
    levels = features.capture.meterLevels as MeterLevelStore;
    runtimeId = runtime.runtimeDraftProject.scenes[0]!.sources[0]!.id;
    return <><Figures /><Meter /></>;
  }
  function Figures() {
    renders.figures += 1;
    return <output>{useLiveFigures().clockNow}</output>;
  }
  function Meter() {
    renders.meter += 1;
    return <span data-testid="level">{useMeterLevel(useWorkbenchContext().runtime.editorMeterLevels, text.id)?.left ?? 'none'}</span>;
  }
  function Shell() { return useStreamStudio().ready ? <Workbench /> : null; }

  render(<StreamStudioProvider api={studioApi(project)}><Shell /></StreamStudioProvider>);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(renders.workbench).toBeGreaterThan(0);

  const before = { ...renders, compositions: composition.props.length };
  // One `act` per tick: a longer one would fold the ticks into a single render.
  for (let tick = 0; tick < 10; tick += 1) await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  expect(renders.figures - before.figures).toBeGreaterThanOrEqual(10);
  for (let step = 1; step <= 10; step += 1) act(() => levels!.update(() => ({ [runtimeId]: level(step / 10) })));
  expect(screen.getByTestId('level').textContent).toBe('1');
  expect(renders.meter - before.meter).toBe(10);
  expect(renders.workbench).toBe(before.workbench);
  expect(composition.props.length).toBe(before.compositions);

  // When the provider does render, for a reason that is not an edit, the composition must not restart.
  const last = composition.props.at(-1)!;
  act(() => showError('Something happened'));
  expect(composition.props.length).toBeGreaterThan(before.compositions);
  const next = composition.props.at(-1)!;
  for (const key of ['scene', 'videoElements', 'imageElements', 'outgoingProject', 'outgoingScene', 'transition', 'sending']) expect(next[key]).toBe(last[key]);
  expect((next.project as { scenes: unknown }).scenes).toBe((last.project as { scenes: unknown }).scenes);
});

it('separates which sources have a meter from how loud they are', () => {
  const levels = createMeterLevels({ a: level(0) });
  let renders = 0;
  function Presence() { renders += 1; return <p>{[...useMeteredSourceIds(levels)].join(',')}</p>; }
  expect(levels.observed()).toBe(false);
  const view = render(<Presence />);
  expect(levels.observed()).toBe(true);
  act(() => levels.update(() => ({ a: level(0.5) })));
  expect(renders).toBe(1);
  act(() => levels.update((current) => ({ ...current, b: level(0) })));
  expect(view.container.textContent).toBe('a,b');
  expect(renders).toBe(2);
  view.unmount();
  expect(levels.observed()).toBe(false);
});

it('keeps a held peak still without rendering, then lets it fall', () => {
  const frame = vi.spyOn(window, 'requestAnimationFrame');
  const meter = (value: number) => <AudioMeter value={value} min={-60} max={0} peakHold label="Level" />;
  const view = render(meter(-6));
  view.rerender(meter(-40));
  act(() => { vi.advanceTimersByTime(100); });
  const held = view.container.innerHTML;
  frame.mockClear();
  act(() => { vi.advanceTimersByTime(1200); });
  expect(frame).not.toHaveBeenCalled();
  expect(view.container.innerHTML).toBe(held);
  act(() => { vi.advanceTimersByTime(600); });
  expect(frame).toHaveBeenCalled();
  expect(view.container.innerHTML).not.toBe(held);
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});
