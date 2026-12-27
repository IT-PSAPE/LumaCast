// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Toaster, useToast, type ToastOptions } from '@lumacast/ui';

const { toast, dismiss, dismissAll } = useToast();
const show = (...options: ToastOptions[]) => act(() => { for (const option of options) toast(option); });
/** In steps, because a notification that is dismissed on time takes another moment to leave. */
const wait = (ms: number) => { for (let left = ms; left > 0; left -= 500) act(() => { vi.advanceTimersByTime(Math.min(left, 500)); }); };
const region = () => screen.getByRole('region', { name: 'Notifications' });
const toastNamed = (title: string) => screen.getByText(title).closest<HTMLElement>('[aria-atomic]')!;
const inSight = (title: string) => toastNamed(title).style.opacity === '1';
const reachable = (title: string) => !toastNamed(title).hasAttribute('inert');

beforeEach(() => {
  vi.useFakeTimers();
  render(<Toaster />);
});
afterEach(() => {
  act(dismissAll);
  act(() => { vi.runAllTimers(); });
  vi.restoreAllMocks();
  cleanup();
  vi.useRealTimers();
});

it('piles up to three, with only the front one in use until the pile is pointed at', () => {
  show({ title: 'One' }, { title: 'Two' }, { title: 'Three' });
  wait(50);
  expect(['One', 'Two', 'Three'].map(inSight)).toEqual([true, true, true]);
  expect(['One', 'Two', 'Three'].map(reachable)).toEqual([false, false, true]);
  fireEvent.mouseEnter(region());
  expect(['One', 'Two', 'Three'].map(reachable)).toEqual([true, true, true]);
  fireEvent.mouseLeave(region());
  expect(['One', 'Two', 'Three'].map(reachable)).toEqual([false, false, true]);
});

it('lets the oldest go when a fourth arrives', () => {
  show({ title: 'One' }, { title: 'Two' }, { title: 'Three' });
  wait(50);
  show({ title: 'Four' });
  expect(inSight('One')).toBe(false);
  wait(400);
  expect(screen.queryByText('One')).toBeNull();
  expect(['Two', 'Three', 'Four'].map(inSight)).toEqual([true, true, true]);
});

it('never drops one that waits for an answer, and brings it back once there is room', () => {
  show({ title: 'Failed', tone: 'error' }, { title: 'One' }, { title: 'Two' }, { title: 'Three' });
  wait(400);
  expect(screen.queryByText('One')).toBeNull();
  expect(inSight('Failed')).toBe(true);

  show({ title: 'Failed again', tone: 'error' }, { title: 'And again', tone: 'error' }, { title: 'And once more', tone: 'error' });
  wait(400);
  expect(inSight('Failed')).toBe(false);
  expect(reachable('Failed')).toBe(false);
  act(() => screen.getAllByRole('button', { name: 'Dismiss' }).find((button) => !button.closest('[inert]'))!.click());
  expect(inSight('Failed')).toBe(true);
});

it('keeps every notification while one of them has to be dismissed', () => {
  show({ title: 'Saved' }, { id: 'stays', title: 'Failed', tone: 'error' }, { title: 'Copied' });
  wait(60_000);
  expect(screen.getByText('Saved')).toBeTruthy();
  expect(screen.getByText('Copied')).toBeTruthy();
  act(() => dismiss('stays'));
  wait(4_900);
  expect(screen.getByText('Saved')).toBeTruthy();
  wait(1_000);
  expect(region().childElementCount).toBe(0);
});

it('leaves by itself, but not while it is pointed at', () => {
  show({ title: 'Saved' });
  wait(4_000);
  fireEvent.mouseEnter(region());
  wait(60_000);
  expect(screen.getByText('Saved')).toBeTruthy();
  fireEvent.mouseLeave(region());
  wait(1_500);
  expect(region().childElementCount).toBe(0);
});

it('starts the next pile closed after the last one went away under the pointer', () => {
  show({ title: 'Failed', tone: 'error' });
  fireEvent.mouseEnter(region());
  act(() => screen.getByRole('button', { name: 'Dismiss' }).click());
  wait(400);
  show({ title: 'Next' }, { title: 'Last' });
  expect(reachable('Next')).toBe(false);
});

it('hands the keyboard on to the next notification when one is dismissed', () => {
  // jsdom takes the click() below for a pointer.
  const matches = Element.prototype.matches;
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector) {
    return selector === ':focus-visible' ? this === document.activeElement : matches.call(this, selector);
  });
  show({ title: 'Older', tone: 'error' }, { title: 'Newer', tone: 'error' });
  wait(50);
  const button = (title: string) => within(toastNamed(title)).getByRole('button', { name: 'Dismiss' });
  act(() => button('Newer').focus());
  expect(reachable('Older')).toBe(true);
  act(() => button('Newer').click());
  wait(400);
  expect(document.activeElement).toBe(button('Older'));
  act(() => button('Older').click());
  wait(400);
  expect(region().childElementCount).toBe(0);
});

it('brings a failure that happens again to the front, but updates progress where it lies', () => {
  show({ id: 'output', title: 'Lost the connection', tone: 'error' }, { id: 'import', title: 'Importing 1 of 2', duration: null }, { title: 'Saved' });
  show({ id: 'import', title: 'Importing 2 of 2', duration: null });
  expect(reachable('Saved')).toBe(true);
  show({ id: 'output', title: 'Stream key refused', tone: 'error' });
  expect(reachable('Stream key refused')).toBe(true);
  expect(reachable('Saved')).toBe(false);
});

it('keeps what an action reports under its own id', () => {
  show({ id: 'recording', title: 'Not ready', tone: 'error', action: { label: 'Retry', onClick: () => toast({ id: 'recording', title: 'Still not ready', tone: 'error' }) } });
  act(() => screen.getByRole('button', { name: 'Retry' }).click());
  wait(400);
  expect(screen.getByText('Still not ready')).toBeTruthy();
});

it('replaces a notification with the same id where it stands', () => {
  show({ id: 'import', title: 'Importing', duration: null }, { title: 'Saved' });
  show({ id: 'import', title: 'Imported' });
  expect(screen.queryByText('Importing')).toBeNull();
  expect(region().childElementCount).toBe(2);
  wait(6_000);
  expect(region().childElementCount).toBe(0);
});
