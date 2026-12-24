// @vitest-environment jsdom
import type { QualityCurve } from '@lumacast/media-model';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileInfo, RecastApi } from '../../../apps/recast/shared/api';
import { choose, editFile, firstState, openFiles, type State } from '../../../apps/recast/renderer/store';
import { useSizes, type Sizes } from '../../../apps/recast/renderer/use-sizes';

const video: FileInfo = { id: 'v', name: 'v.mov', bytes: 1e9, extension: 'mov', kind: 'video', width: 1000, height: 500, duration: 100, hasAudio: false, playable: true };
const picture: FileInfo = { id: 'p', name: 'p.jpg', bytes: 1e7, extension: 'jpg', kind: 'picture', width: 1000, height: 500, playable: false };
const curve = { points: [{ level: 18, bitsPerSecond: 8e6, score: 99 }, { level: 40, bitsPerSecond: 1e6, score: 50 }] } as QualityCurve;
const open = (file: FileInfo) => openFiles(firstState, { files: [file], alreadyOpen: [] }).state;

let root: Root;
let sizes: Sizes;
const api = { curve: vi.fn(async () => curve), measure: vi.fn(async (_id: string, _edit: unknown, { quality }: { quality: number }) => quality * 1000) };
function Probe({ state }: { state: State }) { sizes = useSizes(state, api as unknown as RecastApi); return null; }
const show = (state: State) => act(() => root.render(<Probe state={state} />));
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(3000); });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  root = createRoot(document.createElement('div'));
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); });

describe('the sizes in the bar', () => {
  it('are measured again after a crop, with the old number in place', async () => {
    const state = open(video);
    show(state);
    await settle();
    const before = sizes.total;
    expect(sizes).toMatchObject({ measuring: false, total: expect.any(Number) as number });
    show(editFile(state, 'v', { crop: { x: 0, y: 0, width: 500, height: 500 } }));
    expect(sizes).toMatchObject({ measuring: true, total: before });
  });
  it('are not out of date when nothing new has to be measured', async () => {
    const state = open(video);
    show(state);
    await settle();
    const cropped = editFile(state, 'v', { crop: { x: 0, y: 0, width: 500, height: 500 } });
    show(cropped);
    show(state);
    expect(sizes.measuring).toBe(false);
  });
  it('stay while the end is before the start', async () => {
    const state = open(video);
    show(state);
    await settle();
    const before = sizes;
    api.curve.mockClear();
    show(editFile(state, 'v', { start: 50, end: 10 }));
    await settle();
    expect(sizes).toEqual(before);
    expect(api.curve).not.toHaveBeenCalled();
  });
  it('cover what Export will save, not what is saved already', async () => {
    const both = openFiles(firstState, { files: [video, { ...video, id: 'w', duration: 300 }], alreadyOpen: [] }).state;
    const after = (state: State): State => ({ ...state, items: state.items.map((item) => ({ ...item, saved: item.file.id === 'v' })) });
    show(both);
    await settle();
    const all = sizes.total!;
    show(after(both));
    expect(sizes.total).toBeCloseTo(all * 0.75, -3);
    show(after(choose(both, { totalBytes: 80e6 })));
    expect(sizes.total).toBeCloseTo(60e6, -3);
  });
  it('know when a typed size is more than the best quality needs', async () => {
    const state = choose(open(video), { totalBytes: 500e9 });
    show(state);
    await settle();
    expect(sizes.overBest).toBe(true);
    show(choose(state, { totalBytes: 50e6 }));
    expect(sizes.overBest).toBe(false);
  });
  it('know it for pictures too, and have the size at best quality at once', async () => {
    const state = choose(open(picture), { totalBytes: 500e9 });
    show(state);
    await settle();
    expect(sizes.overBest).toBe(true);
    show(choose(state, { quality: 100 }));
    expect(sizes).toMatchObject({ total: 100_000, quality: 100, overBest: false });
  });
});
