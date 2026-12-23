// @vitest-environment jsdom
import { Suspense, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { lazyAhead, loadPartsAhead } from '../../../apps/cast/renderer/utils/lazy-ahead';

let idle: Array<() => void>;
beforeEach(() => {
  idle = [];
  vi.stubGlobal('requestIdleCallback', (callback: () => void) => idle.push(callback));
  vi.stubGlobal('cancelIdleCallback', (handle: number) => { idle[handle - 1] = () => undefined; });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const runIdle = () => act(async () => { idle.shift()?.(); });
const show = (Part: React.ComponentType<{ name: string }>) => render(<Suspense fallback="waiting"><Part name="one" /></Suspense>);
function Counter({ name }: { name: string }) {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{name} {count}</button>;
}

it('fetches one part at a time while idle and then shows each without a gap', async () => {
  const first = vi.fn(async () => Counter);
  const second = vi.fn(async () => Counter);
  const First = lazyAhead(first);
  lazyAhead(second);
  loadPartsAhead();
  expect(first).not.toHaveBeenCalled();
  await runIdle();
  expect([first.mock.calls.length, second.mock.calls.length]).toEqual([1, 0]);
  show(First);
  expect(screen.getByText('one 0')).toBeTruthy();
  await runIdle();
  expect(second).toHaveBeenCalledOnce();
  expect(idle).toEqual([]);
});

it('can be shown before it was fetched, and keeps what is in it once it has been', async () => {
  const Part = lazyAhead(async () => Counter);
  const view = show(Part);
  expect(screen.getByText('waiting')).toBeTruthy();
  fireEvent.click(await screen.findByText('one 0'));
  loadPartsAhead();
  await runIdle();
  view.rerender(<Suspense fallback="waiting"><Part name="two" /></Suspense>);
  expect(screen.getByText('two 1')).toBeTruthy();
});

it('goes on after a part that could not be fetched, and fetches that one again when it is shown', async () => {
  const broken = vi.fn(async () => Counter).mockRejectedValueOnce(new Error('gone'));
  const next = vi.fn(async () => Counter);
  const Broken = lazyAhead(broken);
  lazyAhead(next);
  loadPartsAhead();
  await runIdle();
  await runIdle();
  expect(next).toHaveBeenCalledOnce();
  show(Broken);
  expect(await screen.findByText('one 0')).toBeTruthy();
  expect(broken).toHaveBeenCalledTimes(2);
});

it('stops when asked and picks up where it left off', async () => {
  const load = vi.fn(async () => Counter);
  lazyAhead(load);
  loadPartsAhead()();
  await runIdle();
  expect(load).not.toHaveBeenCalled();
  loadPartsAhead();
  await runIdle();
  expect(load).toHaveBeenCalledOnce();
});
