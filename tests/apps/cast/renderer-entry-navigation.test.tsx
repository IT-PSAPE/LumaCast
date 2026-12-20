// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CastRepository } from '@lumacast/persistence-sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// The app owns media playback, but this navigation test never starts audio capture.
vi.mock('../../../apps/cast/renderer/runtime/ndi-audio-capture', () => ({
  addNdiAudioElement: () => undefined,
  removeNdiAudioElement: () => undefined,
  retainNdiAudioElement: () => ({
    setMonitorEnabled: () => undefined,
    isCaptureConnected: () => false,
    release: () => undefined,
  }),
  setNdiAudioEnabledOutputs: () => undefined,
  getActiveNdiAudioContext: () => null,
  openProgramAudioFeed: async () => null,
}));

let repository: CastRepository;
let dataDirectory: string;
const hadGetAnimations = 'getAnimations' in Element.prototype;
if (!hadGetAnimations) {
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, value: () => [] });
}

beforeEach(() => {
  dataDirectory = mkdtempSync(path.join(tmpdir(), 'lumacast-renderer-test-'));
  repository = new CastRepository({
    dbPath: ':memory:', userDataPath: dataDirectory, documentsPath: dataDirectory, seed: false,
  });
  window.localStorage.clear();
  vi.stubGlobal('matchMedia', vi.fn(() => ({
    matches: false, media: '', onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  })));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    // Konva needs a drawing context even for an empty stage. Navigation does
    // not inspect pixels, so the browser's drawing operations can be inert.
    const noop = () => undefined;
    return {
      canvas: this, scale: noop, setTransform: noop, transform: noop,
      clearRect: noop, save: noop, restore: noop, translate: noop,
      beginPath: noop, closePath: noop, rect: noop, clip: noop,
      fillRect: noop, strokeRect: noop, drawImage: noop,
      measureText: (text: string) => ({ width: text.length * 8 }),
      getImageData: () => ({ data: new Uint8ClampedArray(4) }),
      putImageData: noop,
    } as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  repository.close();
  rmSync(dataDirectory, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, 'castApi');
});

afterAll(() => {
  if (!hadGetAnimations) Reflect.deleteProperty(Element.prototype, 'getAnimations');
});

function fileEvent(type: string, types: string[]) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { types } });
  fireEvent(window, event);
  return event;
}

function installBridge() {
  const outputs = ['audience', 'stage', 'aux-1', 'aux-2'];
  const getSnapshot = vi.fn(async () => repository.getSnapshot());
  const api: Record<string, unknown> = {
    platform: 'darwin',
    getSnapshot,
    getNdiDiagnostics: async () => null,
    getNdiOutputState: async () => Object.fromEntries(outputs.map((name) => [name, false])),
    getNdiOutputConfigs: async () => Object.fromEntries(outputs.map((name) => [name, { senderName: name, withAlpha: false }])),
    agentListThreads: async () => [],
    obsGetSystemMetrics: async () => null,
    updateAppMenuState: async () => undefined,
    createPlaylist: async (name: string) => repository.createPlaylist(name),
    renamePlaylist: async (id: string, name: string) => repository.renamePlaylist(id, name),
  };
  const bridge = new Proxy(api, {
    get: (target, key) => typeof key === 'string' && key.startsWith('on')
      ? () => () => undefined
      : Reflect.get(target, key),
  });
  Reflect.set(window, 'castApi', bridge);
  return { api, getSnapshot };
}

async function openExtraEditor(toolbar: ReturnType<typeof within>, name: string, emptyState: string) {
  fireEvent.click(toolbar.getByRole('button', { name: 'More views' }));
  const menu = await waitFor(() => {
    const element = document.querySelector<HTMLElement>('[role="menu"]');
    expect(element).not.toBeNull();
    return element!;
  });
  fireEvent.click(within(menu).getByRole('menuitem', { name }));
  await waitFor(() => {
    const editor = document.querySelector('[data-ui-region="editor-layout"]');
    expect(editor?.textContent).toContain(emptyState);
  }, { timeout: 15000 });
}

it('recovers startup, creates a playlist, and navigates the workbench', async () => {
  repository.createPlaylist('Existing playlist');
  const { api, getSnapshot } = installBridge();
  api.platform = 'win32';
  api.setWindowTheme = vi.fn(async () => undefined);
  getSnapshot.mockRejectedValueOnce(new Error('Database is unavailable'));
  const originalError = console.error;
  const errorLog = vi.spyOn(console, 'error').mockImplementation((message, ...args) => {
    if (message !== '[AppStore] Failed to load snapshot:') originalError(message, ...args);
  });
  const { App } = await import('../../../apps/cast/renderer/App');
  const { unmount } = render(<App />);

  expect(await screen.findByText('LumaCast could not load its project data.')).toBeTruthy();
  expect(screen.getByText('Database is unavailable')).toBeTruthy();
  expect(errorLog).toHaveBeenCalledWith('[AppStore] Failed to load snapshot:', expect.any(Error));
  fireEvent.click(screen.getByRole('button', { name: 'Retry startup' }));
  expect(await screen.findByText('Existing playlist')).toBeTruthy();
  expect(fileEvent('dragover', ['Files']).defaultPrevented).toBe(true);
  expect(fileEvent('drop', ['Files']).defaultPrevented).toBe(true);
  expect(fileEvent('dragover', ['text/plain']).defaultPrevented).toBe(false);
  expect(fileEvent('drop', []).defaultPrevented).toBe(false);
  const dragWithoutData = new Event('dragover', { cancelable: true });
  const dropWithoutData = new Event('drop', { cancelable: true });
  fireEvent(window, dragWithoutData);
  fireEvent(window, dropWithoutData);
  expect(dragWithoutData.defaultPrevented).toBe(false);
  expect(dropWithoutData.defaultPrevented).toBe(false);

  const newPlaylist = await screen.findByRole('button', { name: 'New playlist' }, { timeout: 15000 });
  fireEvent.click(newPlaylist);
  const name = await screen.findByRole('textbox', { name: 'Name' });
  fireEvent.change(name, { target: { value: 'Sunday service' } });
  fireEvent.keyDown(name, { key: 'Enter' });
  await waitFor(() => expect(repository.getSnapshot().playlists.map((playlist) => playlist.name)).toEqual(['Existing playlist', 'Sunday service']));

  const toolbar = within(document.querySelector('[data-ui-region="app-toolbar"]') as HTMLElement);
  fireEvent.click(toolbar.getByRole('button', { name: 'Edit' }));
  expect((await screen.findAllByText('No item selected', {}, { timeout: 15000 })).length).toBeGreaterThan(0);

  fireEvent.click(toolbar.getByRole('button', { name: 'Settings' }));
  expect(await screen.findByRole('heading', { name: 'Settings' }, { timeout: 15000 })).toBeTruthy();
  fireEvent.click(await screen.findByRole('radio', { name: 'Light' }));
  await waitFor(() => expect(api.setWindowTheme).toHaveBeenLastCalledWith('light'));
  fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
  await waitFor(() => expect(api.setWindowTheme).toHaveBeenLastCalledWith('dark'));
  fireEvent.click(toolbar.getByRole('button', { name: 'Show' }));
  expect(await screen.findByRole('button', { name: 'New playlist' }, { timeout: 15000 })).toBeTruthy();
  expect(screen.getByText('Sunday service')).toBeTruthy();

  await openExtraEditor(toolbar, 'Overlay', 'No overlays yet');
  await openExtraEditor(toolbar, 'Themes', 'No themes yet.');
  await openExtraEditor(toolbar, 'Stage', 'No stages yet');
  await openExtraEditor(toolbar, 'Automations', 'No automations yet');
  fireEvent.click(toolbar.getByRole('button', { name: 'Show' }));
  expect(await screen.findByRole('button', { name: 'New playlist' }, { timeout: 15000 })).toBeTruthy();
  expect(errorLog).toHaveBeenCalledTimes(1);
  unmount();
  expect(fileEvent('drop', ['Files']).defaultPrevented).toBe(false);
}, 90000);

it('contains an unexpected provider failure and reloads through the recovery bridge', async () => {
  const { api } = installBridge();
  const reloadRenderer = vi.fn();
  api.reloadRenderer = reloadRenderer;
  const { App } = await import('../../../apps/cast/renderer/App');
  const error = new Error('Theme service unavailable');
  vi.mocked(window.matchMedia).mockImplementation(() => { throw error; });
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);

  render(<App />);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByText('Theme service unavailable')).toBeTruthy();
  expect(errorLog).toHaveBeenCalledWith('[ErrorBoundary]', error, expect.any(String));
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
  expect(reloadRenderer).toHaveBeenCalledOnce();
}, 90000);
