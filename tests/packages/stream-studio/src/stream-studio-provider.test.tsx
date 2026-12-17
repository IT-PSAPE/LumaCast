import { useEffect } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@lumacast/ui';
import { createDefaultProject } from '@lumacast/stream-model';
import { MonitorFrame, MonitorStage, PreviewMonitor, ProgramMonitor } from '../../../../packages/stream-studio/src/application/monitor-stage';
import { StreamStudioProvider } from '../../../../packages/stream-studio/src/application/stream-studio-provider';
import { useStreamStudio, type StreamStudioContextValue } from '../../../../packages/stream-studio/src/application/stream-studio-context';
import { useWorkbenchContext, type WorkbenchContextValue } from '../../../../packages/stream-studio/src/application/workbench-context';
import { useStreamApplicationMenu } from '../../../../packages/stream-studio/src/application/use-stream-application-menu';
import { useStreamShortcuts } from '../../../../packages/stream-studio/src/application/use-stream-shortcuts';
import { createFakeStreamApi, fakeWorkspace, stubStudioBrowser } from './support/fake-stream-api';

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('@lumacast/ui', async (importOriginal) => ({ ...(await importOriginal<typeof import('@lumacast/ui')>()), useToast: () => ({ toast }) }));

// The real mixer needs a browser audio stack; nothing here starts audio.
vi.mock('../../../../packages/stream-studio/src/audio/audio-mixer', () => ({ AudioMixerEngine: class {}, AUDIO_TRACKS: [1, 2, 3, 4, 5, 6] }));

/** One recording 2D context per canvas, so a test can count how often a given canvas is painted. */
const contexts = new WeakMap<HTMLCanvasElement, { fillRect: ReturnType<typeof vi.fn> }>();

function fakeContext(canvas: HTMLCanvasElement) {
  let context = contexts.get(canvas);
  if (!context) {
    const store: Record<string, unknown> = { fillRect: vi.fn() };
    context = new Proxy(store, {
      get: (target, key: string) => (key in target ? target[key] : (target[key] = vi.fn())),
      set: (target, key: string, value) => { target[key] = value; return true; },
    }) as unknown as { fillRect: ReturnType<typeof vi.fn> };
    contexts.set(canvas, context);
  }
  return context;
}

beforeEach(() => {
  stubStudioBrowser();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) { return fakeContext(this) as never; });
});
afterEach(() => { cleanup(); toast.mockClear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const settle = (ms = 80) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

interface Harness { studio: StreamStudioContextValue; workbench: WorkbenchContextValue | null }
let harness: Harness | null = null;

function Capture({ showMonitor }: { showMonitor: boolean }) {
  const studio = useStreamStudio();
  let workbench: WorkbenchContextValue | null = null;
  try { workbench = useWorkbenchContext(); } catch { /* not loaded yet */ }
  harness = { studio, workbench };
  return <>
    <span>{studio.ready ? 'ready' : 'loading'}</span>
    {studio.ready && showMonitor && <MonitorFrame view="studio"><PreviewMonitor /><ProgramMonitor /></MonitorFrame>}
  </>;
}

function mount(showMonitor: boolean, api = createFakeStreamApi().api) {
  const tree = (show: boolean) => <TooltipProvider><StreamStudioProvider api={api}><Capture showMonitor={show} /></StreamStudioProvider></TooltipProvider>;
  const view = render(tree(showMonitor));
  return { ...view, setMonitor: (show: boolean) => view.rerender(tree(show)) };
}

describe('StreamStudioProvider', () => {
  it('loads the project and becomes ready', async () => {
    mount(false);
    expect(screen.getByText('loading')).toBeTruthy();
    await settle(20);
    expect(screen.getByText('ready')).toBeTruthy();
  });

  it('keeps the Program canvas element and its ref while monitors come and go, and keeps painting it', async () => {
    const { setMonitor } = mount(false);
    await settle();
    const { programCanvasRef } = harness!.studio;
    const canvas = programCanvasRef.current!;
    expect(canvas).toBeInstanceOf(HTMLCanvasElement);

    const paints = () => contexts.get(canvas)!.fillRect.mock.calls.length;
    const paintsDuring = async () => { const before = paints(); await settle(); return paints() - before; };

    // No monitor yet: parked off-screen, still painting.
    expect(canvas.closest('.program-offscreen')).not.toBeNull();
    expect(await paintsDuring()).toBeGreaterThan(0);

    setMonitor(true);
    await settle(10);
    expect(canvas.closest('.program-slot')).not.toBeNull();
    expect(canvas.closest('.program-offscreen')).toBeNull();
    expect(harness!.studio.programCanvasRef.current).toBe(canvas);
    expect(await paintsDuring()).toBeGreaterThan(0);

    setMonitor(false);
    await settle(10);
    expect(canvas.closest('.program-offscreen')).not.toBeNull();
    expect(canvas.closest('.program-slot')).toBeNull();
    expect(harness!.studio.programCanvasRef.current).toBe(canvas);
    expect(await paintsDuring()).toBeGreaterThan(0);

    setMonitor(true);
    await settle(10);
    expect(canvas.closest('.program-slot')).not.toBeNull();
    expect(harness!.studio.programCanvasRef.current).toBe(canvas);
    expect(await paintsDuring()).toBeGreaterThan(0);
  });

  it('draws the Program canvas at the full output size whichever place it is in', async () => {
    const { setMonitor } = mount(false);
    await settle();
    const canvas = harness!.studio.programCanvasRef.current!;
    const output = harness!.workbench!.runtime.project.output;
    expect([canvas.width, canvas.height]).toEqual([output.width, output.height]);
    setMonitor(true);
    await settle();
    expect([canvas.width, canvas.height]).toEqual([output.width, output.height]);
  });

  it('keeps the projector Preview canvas painting when the monitor unmounts and returns', async () => {
    const captureDescriptor = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'captureStream');
    const stop = vi.fn();
    const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
    const capture = vi.fn(function (this: HTMLCanvasElement, _frameRate: number) { return stream; });
    Object.defineProperty(HTMLCanvasElement.prototype, 'captureStream', { configurable: true, value: capture });
    const popup = { document: document.implementation.createHTMLDocument(), closed: false, focus: vi.fn(), close: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    try {
      const { setMonitor } = mount(true);
      await settle();
      const monitorCanvas = document.querySelector('.stage-surface canvas');
      act(() => harness!.workbench!.features.multiview.openProjector('preview'));
      const outputCanvas = capture.mock.instances[0]!;
      const { width, height } = harness!.workbench!.runtime.project.output;
      expect(outputCanvas).not.toBe(monitorCanvas);
      expect(outputCanvas.closest('.program-offscreen')).not.toBeNull();
      expect([outputCanvas.width, outputCanvas.height]).toEqual([width, height]);
      const paints = () => contexts.get(outputCanvas)!.fillRect.mock.calls.length;
      await settle();
      const before = paints();

      setMonitor(false);
      await settle();
      expect(outputCanvas.isConnected).toBe(true);
      expect(paints()).toBeGreaterThan(before);
      setMonitor(true);
      await settle();
      expect(outputCanvas.isConnected).toBe(true);
      expect(capture).toHaveBeenCalledOnce();
      expect(stop).not.toHaveBeenCalled();

      act(() => harness!.workbench!.features.scenes.toggleStudioMode());
      await settle(20);
      expect(outputCanvas.isConnected).toBe(false);
      expect(stop).toHaveBeenCalledOnce();
    } finally {
      if (captureDescriptor) Object.defineProperty(HTMLCanvasElement.prototype, 'captureStream', captureDescriptor);
      else Reflect.deleteProperty(HTMLCanvasElement.prototype, 'captureStream');
    }
  });

  it('starts a new project in Studio Mode and follows the stored choice', async () => {
    expect(createDefaultProject('win32').studioMode).toBe(true);
    const stored = { ...createDefaultProject('win32'), studioMode: true };
    const { api } = createFakeStreamApi({ loadProject: async () => fakeWorkspace(stored) });
    mount(false, api);
    await settle();
    expect(harness!.workbench!.runtime.project.studioMode).toBe(true);
    act(() => harness!.workbench!.features.scenes.toggleStudioMode());
    await settle();
    expect(harness!.workbench!.runtime.project.studioMode).toBe(false);
  });

  it('puts a new scene into the active playlist and keeps playlist edits in the project', async () => {
    mount(false);
    await settle();
    const first = harness!.workbench!.runtime.project.scenes[0]!;
    act(() => { harness!.workbench!.features.playlists.addPlaylist('Show'); });
    await settle(10);
    const playlistId = harness!.workbench!.features.playlists.activePlaylistId;
    expect(harness!.workbench!.features.playlists.activePlaylist.name).toBe('Show');
    act(() => harness!.workbench!.features.scenes.addScene());
    await settle(10);
    const added = harness!.workbench!.runtime.project.scenes[1]!;
    expect(harness!.workbench!.features.playlists.activePlaylist.sceneIds).toEqual([added.id]);
    expect(harness!.workbench!.features.playlists.playlists.find((playlist) => playlist.name === 'Playlist 1')?.sceneIds).toEqual([first.id]);
    act(() => harness!.workbench!.features.scenes.deleteScenes([added.id]));
    await settle(10);
    expect(harness!.workbench!.features.playlists.playlists).toHaveLength(2);
    expect(harness!.workbench!.features.playlists.activePlaylistId).toBe(playlistId);
    expect(harness!.workbench!.features.playlists.activePlaylist.sceneIds).toEqual([]);
  });
});

describe('useStreamShortcuts', () => {
  function Shortcuts({ enabled }: { enabled: boolean }) {
    useStreamShortcuts({ enabled });
    return null;
  }
  function Frame({ enabled }: { enabled: boolean }) {
    return <TooltipProvider><StreamStudioProvider api={createFakeStreamApi().api}><Capture showMonitor={false} /><Shortcuts enabled={enabled} /></StreamStudioProvider></TooltipProvider>;
  }

  it('handles window shortcuts only while a shell has enabled them', async () => {
    const view = render(<Frame enabled />);
    await settle(20);
    const handled = new KeyboardEvent('keydown', { code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(handled);
    expect(handled.defaultPrevented).toBe(true);

    view.rerender(<Frame enabled={false} />);
    const ignored = new KeyboardEvent('keydown', { code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(ignored);
    expect(ignored.defaultPrevented).toBe(false);
  });

  it('is off when no shell has asked for it', async () => {
    render(<TooltipProvider><StreamStudioProvider api={createFakeStreamApi().api}><Capture showMonitor={false} /></StreamStudioProvider></TooltipProvider>);
    await settle(20);
    const event = new KeyboardEvent('keydown', { code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});

describe('monitor views', () => {
  function Views({ view }: { view: 'studio' | 'program' | 'preview' }) {
    const studio = useStreamStudio();
    return studio.ready ? <MonitorStage view={view} /> : null;
  }
  const mountView = (view: 'studio' | 'program' | 'preview') => render(<TooltipProvider><StreamStudioProvider api={createFakeStreamApi().api}><Views view={view} /></StreamStudioProvider></TooltipProvider>);

  it('shows Preview and Program together in the studio view, with the Program controls', async () => {
    mountView('studio');
    await settle();
    expect(screen.getByText('PREVIEW')).toBeTruthy();
    expect(screen.getByText('PROGRAM')).toBeTruthy();
    expect(screen.getByTestId('stage-toolbar')).toBeTruthy();
    expect(document.querySelector('.monitor-stage.studio')).not.toBeNull();
  });

  it('shows Program alone in the program view, where the live scene is edited', async () => {
    mountView('program');
    await settle();
    expect(screen.queryByText('PREVIEW')).toBeNull();
    expect(screen.getByText('PROGRAM')).toBeTruthy();
    expect(document.querySelector('.monitor-stage.studio')).toBeNull();
  });

  it('shows Preview alone and large in the preview view, without Program or its controls, leaving the Program canvas running', async () => {
    mountView('preview');
    await settle();
    expect(screen.getByText('PREVIEW')).toBeTruthy();
    expect(screen.queryByText('PROGRAM')).toBeNull();
    expect(screen.queryByTestId('stage-toolbar')).toBeNull();
    expect(document.querySelector('.monitor-stage.studio')).toBeNull();
    expect(document.querySelector('.program-offscreen canvas')).not.toBeNull();
  });
});

describe('useStreamApplicationMenu', () => {
  function MenuShell({ enabled }: { enabled: boolean }) {
    useStreamApplicationMenu({ enabled });
    return null;
  }

  it('installs the native menu only for a shell that asks for it', async () => {
    const without = createFakeStreamApi({ platform: 'darwin' });
    render(<TooltipProvider><StreamStudioProvider api={without.api}><Capture showMonitor={false} /></StreamStudioProvider></TooltipProvider>);
    await settle(150);
    expect(without.calls.get('setApplicationMenu')).toBeUndefined();
    expect(harness!.studio.appMenus.length).toBeGreaterThan(0);
    cleanup();

    const withMenu = createFakeStreamApi({ platform: 'darwin' });
    render(<TooltipProvider><StreamStudioProvider api={withMenu.api}><MenuShell enabled /></StreamStudioProvider></TooltipProvider>);
    await settle(150);
    expect(withMenu.calls.get('setApplicationMenu')).toHaveBeenCalled();
    cleanup();

    const disabled = createFakeStreamApi({ platform: 'darwin' });
    render(<TooltipProvider><StreamStudioProvider api={disabled.api}><MenuShell enabled={false} /></StreamStudioProvider></TooltipProvider>);
    await settle(150);
    expect(disabled.calls.get('setApplicationMenu')).toBeUndefined();
  });
});

describe('runtime stats polling', () => {
  function Consumer({ listed }: { listed: boolean }) {
    return listed ? <Listed /> : null;
  }
  function Listed() {
    const { registerChannelList } = useStreamStudio();
    useEffect(() => registerChannelList(), [registerChannelList]);
    return null;
  }
  function mountPolling(polling: 'always' | 'on-demand' | undefined) {
    const getRuntimeStats = vi.fn(async () => ({ cpuPercent: 3, memoryMb: 128, diskFreeBytes: null, recordingBytes: null }));
    const { api } = createFakeStreamApi({ getRuntimeStats });
    const tree = (listed: boolean) => <TooltipProvider><StreamStudioProvider api={api} runtimeStatsPolling={polling}><Consumer listed={listed} /></StreamStudioProvider></TooltipProvider>;
    const view = render(tree(false));
    return { getRuntimeStats, setListed: (listed: boolean) => view.rerender(tree(listed)) };
  }

  it('polls for as long as the provider is mounted by default', async () => {
    const { getRuntimeStats } = mountPolling(undefined);
    await settle(30);
    expect(getRuntimeStats).toHaveBeenCalled();
  });

  it('on demand, does not poll until a channel list is mounted, then polls, then stops again', async () => {
    const { getRuntimeStats, setListed } = mountPolling('on-demand');
    await settle(30);
    expect(getRuntimeStats).not.toHaveBeenCalled();

    setListed(true);
    await settle(30);
    expect(getRuntimeStats).toHaveBeenCalledTimes(1);

    setListed(false);
    await settle(30);
    const after = getRuntimeStats.mock.calls.length;
    await settle(30);
    expect(getRuntimeStats).toHaveBeenCalledTimes(after);
  });
});

describe('output failure notifications', () => {
  function Listed() {
    const { registerChannelList } = useStreamStudio();
    useEffect(() => registerChannelList(), [registerChannelList]);
    return null;
  }

  function mountWithSuppress(listed: boolean) {
    let emit: ((status: { outputId: string; state: 'error'; message: string }) => void) | undefined;
    const { api } = createFakeStreamApi({ onStreamStatus: (listener: typeof emit) => { emit = listener; return () => undefined; } });
    const suppress = vi.fn((outputId: string) => outputId === 'custom');
    const tree = (show: boolean) => <TooltipProvider><StreamStudioProvider api={api} suppressOutputErrorNotification={suppress}>{show ? <Listed /> : null}</StreamStudioProvider></TooltipProvider>;
    const view = render(tree(listed));
    return { emit: (message: string) => act(() => emit?.({ outputId: 'custom', state: 'error', message })), setListed: (show: boolean) => view.rerender(tree(show)) };
  }

  it('raises the notification while no channel list is mounted, even if the app would suppress it', async () => {
    const { emit } = mountWithSuppress(false);
    await settle(30);
    emit('Server refused the stream.');
    await settle(30);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'Server refused the stream.' }));
  });

  it('leaves the failure to the card while a channel list is mounted', async () => {
    const { emit, setListed } = mountWithSuppress(true);
    await settle(30);
    emit('Card shows this one.');
    await settle(30);
    expect(toast).not.toHaveBeenCalled();

    setListed(false);
    await settle(30);
    emit('Raised again once the list is gone.');
    await settle(30);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'Raised again once the list is gone.' }));
  });
});
