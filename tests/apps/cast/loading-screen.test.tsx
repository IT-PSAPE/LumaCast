// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppSnapshot } from '@lumacast/protocol';
import { LoadingScreenBridge } from '../../../apps/cast/renderer/application/loading-screen-bridge';
import { useAppStore } from '../../../apps/cast/renderer/contexts/app-store';
import { ErrorBoundary } from '../../../apps/cast/renderer/components/feedback/error-boundary';
import { advanceLoadingScreen, dismissLoadingScreen } from '../../../apps/cast/renderer/runtime/loading-screen';

const read = (file: string) => readFileSync(path.resolve('apps/cast/renderer', file), 'utf8');
const page = new DOMParser().parseFromString(read('index.html'), 'text/html');
const viewScript = read('public/view.js');
let screen: HTMLElement;
let endFade: () => void;

beforeEach(() => {
  screen = document.importNode(page.getElementById('loading-screen')!, true);
  document.body.prepend(screen);
  // jsdom draws no transitions.
  screen.getAnimations = () => [{ finished: new Promise((resolve) => { endFade = () => resolve({} as Animation); }) } as Animation];
  useAppStore.setState({ snapshot: null, snapshotLoadError: null, isLoadingSnapshot: true });
});
afterEach(() => { cleanup(); screen.remove(); vi.restoreAllMocks(); });

it('shows in the workbench window and never in an NDI output', () => {
  const root = document.documentElement;
  const open = (address: string) => {
    delete root.dataset.view;
    window.history.replaceState(null, '', address);
    // The page's own first script, which decides before anything is painted.
    new Function(viewScript)();
    return root.dataset.view;
  };
  expect(open('/?view=ndi-output&output=Audience')).toBeUndefined();
  expect(open('/')).toBe('workbench');
  delete root.dataset.view;

  expect(screen.classList.contains('hidden')).toBe(true);
  expect(screen.classList.contains('in-data-[view=workbench]:flex')).toBe(true);
  // Before the stylesheet and without `defer`, or the first paint comes first. Inline, the page's policy would block it.
  const [first] = page.head.querySelectorAll('script, link[rel="stylesheet"]');
  expect(first!.outerHTML).toBe('<script src="/view.js"></script>');
  expect(page.querySelector('style, script:not([src])')).toBeNull();
  expect(screen.querySelector('[role="progressbar"]')!.getAttribute('aria-label')).toBe('Loading LumaCast');
});

it('stays until the workbench is on the page, then fades and is gone', async () => {
  render(<LoadingScreenBridge />);
  expect(screen.dataset.step).toBeUndefined();
  act(() => { useAppStore.setState({ snapshot: {} as AppSnapshot }); });
  expect(screen.dataset.step).toBe('done');
  expect(screen.isConnected).toBe(true);
  await act(async () => { endFade(); });
  expect(screen.isConnected).toBe(false);
});

it('makes way for a project that cannot be opened, but not for one still being read', () => {
  useAppStore.setState({ snapshotLoadError: 'Earlier failure' });
  render(<LoadingScreenBridge />);
  expect(screen.dataset.step).toBeUndefined();
  act(() => { useAppStore.setState({ snapshotLoadError: 'Database unavailable', isLoadingSnapshot: false }); });
  expect(screen.dataset.step).toBe('done');
});

it('makes way for the error page', () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const Broken = () => { throw new Error('Broken provider'); };
  render(<ErrorBoundary><Broken /></ErrorBoundary>);
  expect(screen.dataset.step).toBe('done');
});

it('only moves forward, and does nothing on a page without one', () => {
  advanceLoadingScreen();
  expect(screen.dataset.step).toBe('project');
  dismissLoadingScreen();
  advanceLoadingScreen();
  expect(screen.dataset.step).toBe('done');
  screen.remove();
  expect(() => { advanceLoadingScreen(); dismissLoadingScreen(); }).not.toThrow();
});

it('keeps the window controls dark for as long as it covers the window', async () => {
  vi.resetModules();
  const fresh = await import('../../../apps/cast/renderer/runtime/loading-screen');
  const recolour = vi.fn();
  void fresh.loadingScreenLeaving().then(recolour);
  fresh.advanceLoadingScreen();
  await Promise.resolve();
  expect(recolour).not.toHaveBeenCalled();
  fresh.dismissLoadingScreen();
  await Promise.resolve();
  expect(recolour).toHaveBeenCalledOnce();

  // Later theme changes, and windows without a loading screen, wait for nothing.
  screen.remove();
  await expect(fresh.loadingScreenLeaving()).resolves.toBeUndefined();
});
