// @vitest-environment jsdom
import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const bootstrap = vi.hoisted(() => ({
  roots: [] as import('react-dom/client').Root[],
}));

// Keep the entry point's real React root and storage migration. The two
// rendered surfaces are isolated from their independent app and GPU runtimes.
vi.mock('react-dom/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom/client')>();
  return {
    ...actual,
    createRoot: (...args: Parameters<typeof actual.createRoot>) => {
      const root = actual.createRoot(...args);
      bootstrap.roots.push(root);
      return root;
    },
  };
});
vi.mock('../../../apps/cast/renderer/App', () => ({
  App: () => <div>Workbench mounted</div>,
}));
vi.mock('../../../apps/cast/renderer/output/ndi-gpu-view', () => ({
  NdiGpuView: () => <div>NDI output mounted</div>,
}));

let removeEntryListeners: () => void;

beforeEach(() => {
  vi.resetModules();
  document.body.innerHTML = '<div id="root"></div>';
  document.body.removeAttribute('style');
  document.documentElement.removeAttribute('style');
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  const addListener = vi.spyOn(window, 'addEventListener');
  removeEntryListeners = () => {
    for (const [type, listener] of addListener.mock.calls) {
      if (type === 'error' || type === 'unhandledrejection') {
        window.removeEventListener(type, listener);
      }
    }
  };
});

afterEach(() => {
  act(() => { for (const root of bootstrap.roots.splice(0)) root.unmount(); });
  removeEntryListeners();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  document.body.removeAttribute('style');
  document.documentElement.removeAttribute('style');
  window.history.replaceState(null, '', '/');
  localStorage.clear();
}, 30000);

it('migrates legacy preferences, removes orphaned keys, and mounts the workbench', async () => {
  localStorage.setItem('recast.workbench-mode.v1', 'show');
  localStorage.setItem('recast.drawer-view-modes.v1', 'old');
  localStorage.setItem('lumacast.drawer-view-modes.v1', 'new');
  localStorage.setItem('lumacast.bin.activeCollection.deck', 'old');
  localStorage.setItem('lumacast.library-panel-view.v1', 'old');
  localStorage.setItem('unrelated', 'keep');

  await act(async () => { await import('../../../apps/cast/renderer/main'); });
  expect(await screen.findByText('Workbench mounted', {}, { timeout: 15000 })).toBeTruthy();
  expect(localStorage.getItem('lumacast.workbench-mode.v1')).toBeNull();
  expect(localStorage.getItem('lumacast.drawer-view-modes.v1')).toBe('new');
  expect(localStorage.getItem('recast.workbench-mode.v1')).toBeNull();
  expect(localStorage.getItem('recast.drawer-view-modes.v1')).toBeNull();
  expect(localStorage.getItem('lumacast.bin.activeCollection.deck')).toBeNull();
  expect(localStorage.getItem('lumacast.library-panel-view.v1')).toBeNull();
  expect(localStorage.getItem('unrelated')).toBe('keep');
}, 30000);

it('mounts a transparent NDI output without changing workbench preferences', async () => {
  window.history.replaceState(null, '', '/?view=ndi-output');
  localStorage.setItem('recast.workbench-mode.v1', 'show');

  await act(async () => { await import('../../../apps/cast/renderer/main'); });
  expect(await screen.findByText('NDI output mounted', {}, { timeout: 15000 })).toBeTruthy();
  expect(screen.queryByText('Workbench mounted')).toBeNull();
  expect(document.documentElement.style.background).toBe('transparent');
  expect(document.body.style.background).toBe('transparent');
  expect(document.getElementById('root')?.style.background).toBe('transparent');
  expect(document.body.style.margin).toBe('0px');
  expect(document.body.style.overflow).toBe('hidden');
  expect(localStorage.getItem('recast.workbench-mode.v1')).toBe('show');
}, 30000);

it('moves the loading screen on once the app has loaded, and gives up on it after ten seconds', async () => {
  document.body.insertAdjacentHTML('afterbegin', '<div id="loading-screen"></div>');
  const loadingScreen = document.getElementById('loading-screen')!;
  loadingScreen.getAnimations = () => [];
  const later = vi.spyOn(window, 'setTimeout');
  await act(async () => { await import('../../../apps/cast/renderer/main'); });
  expect(await screen.findByText('Workbench mounted', {}, { timeout: 15000 })).toBeTruthy();
  expect(loadingScreen.dataset.step).toBe('project');

  const giveUp = later.mock.calls.find(([, delay]) => delay === 10_000)![0] as () => void;
  await act(async () => { giveUp(); });
  expect(loadingScreen.isConnected).toBe(false);
}, 30000);

it('leaves nobody behind the loading screen when the app cannot be loaded', async () => {
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  document.body.insertAdjacentHTML('afterbegin', '<div id="loading-screen"></div>');
  const loadingScreen = document.getElementById('loading-screen')!;
  loadingScreen.getAnimations = () => [];
  vi.doMock('../../../apps/cast/renderer/App', () => { throw new Error('App missing'); });
  try {
    await act(async () => { await import('../../../apps/cast/renderer/main'); });
    await vi.waitFor(() => { expect(loadingScreen.isConnected).toBe(false); }, { timeout: 15000 });
    expect(errorLog).toHaveBeenCalledWith('[Renderer start]', expect.any(Error));
  } finally {
    vi.doMock('../../../apps/cast/renderer/App', () => ({ App: () => <div>Workbench mounted</div> }));
  }
}, 30000);

it('reports uncaught renderer errors and rejected promises', async () => {
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await act(async () => { await import('../../../apps/cast/renderer/main'); });
  expect(await screen.findByText('Workbench mounted', {}, { timeout: 15000 })).toBeTruthy();

  const error = new Error('Renderer failed');
  window.dispatchEvent(new ErrorEvent('error', { error }));
  const rejection = new Event('unhandledrejection');
  Object.defineProperty(rejection, 'reason', { value: 'Rejected work' });
  window.dispatchEvent(rejection);
  expect(errorLog).toHaveBeenCalledWith('[Global error]', error);
  expect(errorLog).toHaveBeenCalledWith('[Unhandled rejection]', 'Rejected work');
}, 30000);
