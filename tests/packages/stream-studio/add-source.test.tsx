// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { createRef, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultProject, type ImportedPresentation, type PresentationProgress, type StreamSource } from '@lumacast/stream-model';
import { actionNotificationTone } from '../../../packages/stream-studio/src/action-notifications';
import { AddSourcePane } from '../../../packages/stream-studio/src/application/add-source-pane';
import { WorkbenchProvider, type WorkbenchContextValue } from '../../../packages/stream-studio/src/application/workbench-context';
import { AddSourceDialog } from '../../../packages/stream-studio/src/docks/sources-dock-menus';
import type { AddSourceMenuActions } from '../../../packages/stream-studio/src/docks/sources-dock-model';
import { useSourceCreation } from '../../../packages/stream-studio/src/features/sources/use-source-creation';
import { createSource } from '../../../packages/stream-studio/src/shared/source-factory';

type Attempt = { name: string; running?: unknown[]; signal: AbortSignal; show: (picture: string | null) => void };
/** Stills being taken. Like the real ones, each ends when it is shown or stopped. */
const taking = vi.hoisted(() => ({ attempts: [] as Attempt[] }));
const take = vi.hoisted(() => (name: string, signal: AbortSignal, running?: unknown[]) => new Promise((resolve) => {
  taking.attempts.push({ name, signal, running, show: resolve });
  signal.addEventListener('abort', () => resolve(null));
}));
vi.mock('../../../packages/stream-studio/src/output/ndi-still', () => ({ takeNdiStill: (_api: unknown, sender: { name: string }, signal: AbortSignal) => take(sender.name, signal) }));
// The capture feature's index also loads the audio mixer, which needs a real browser.
vi.mock('../../../packages/stream-studio/src/features/capture', async () => ({
  ...await import('../../../packages/stream-studio/src/features/capture/helpers'),
  takeCameraStill: (device: { label: string }, running: Iterable<unknown>, signal: AbortSignal) => take(device.label, signal, [...running]),
}));

afterEach(async () => {
  cleanup();
  // The queues outlive a pane, so let the last ones close.
  await vi.waitFor(() => expect(taking.attempts.every(({ signal }) => signal.aborted)).toBe(true));
  taking.attempts.length = 0;
});

const project = createDefaultProject('win32');
const camera = createSource('ndi', project.output, 'Stage camera', { ndiSourceName: 'STUDIO (Stage)' });
const logo = createSource('image', project.output, 'Logo');

function Dialog({ workbench }: { workbench: object }) {
  const [open, setOpen] = useState(true);
  const menu = {
    renderPane: ((type, existing) => <AddSourcePane type={type} existing={existing} />) satisfies AddSourceMenuActions['renderPane'],
    desktopAudioMode: 'unavailable', applicationAudioSupported: false, referenceableScenes: [], project,
    reusableSources: [camera, logo].map((source) => ({ source, sceneName: 'Scene 1' })), onReuseSource: vi.fn(),
  } as unknown as AddSourceMenuActions;
  return <WorkbenchProvider value={workbench as WorkbenchContextValue}>
    <AddSourceDialog open={open} onOpenChange={setOpen} triggerRef={createRef()} menu={menu} />
  </WorkbenchProvider>;
}

it('chooses an NDI sender in the dialog that is already open, below the senders already added', async () => {
  const addToActiveScene = vi.fn();
  const discover = vi.fn(async () => [{ name: 'STUDIO (Balcony)' }]);
  render(<Dialog workbench={{ working: false, api: { ndi: { discover } }, features: { sources: { addToActiveScene } }, runtime: { project } }} />);
  const dialog = screen.getByRole('dialog');

  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'NDI Source' })); });

  expect(screen.getAllByRole('dialog')).toEqual([dialog]);
  expect(within(dialog).queryByText('Logo')).toBeNull();
  const existing = within(within(dialog).getByRole('region', { name: 'Existing' })).getByText('Stage camera');
  const found = within(within(dialog).getByRole('region', { name: 'Available' })).getByText('STUDIO (Balcony)');
  expect(existing.compareDocumentPosition(found) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(found);
  expect(addToActiveScene).toHaveBeenCalledWith(expect.objectContaining({ kind: 'ndi', ndiSourceName: 'STUDIO (Balcony)' }));
});

it('says so when the NDI search fails or finds nothing', async () => {
  const discover = vi.fn<() => Promise<object[]>>().mockRejectedValueOnce(new Error('The runtime is missing.')).mockResolvedValue([]);
  render(<Dialog workbench={{ working: false, api: { ndi: { discover } }, features: { sources: {} }, runtime: { project } }} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'NDI Source' })); });
  expect(screen.getByRole('alert').textContent).toContain('The runtime is missing.');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })); });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('No NDI senders were found on this network.')).toBeTruthy();
});

const openPane = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const picture = (name: string) => within(screen.getByRole('button', { name })).queryByRole('presentation')?.getAttribute('src') ?? null;
const names = () => taking.attempts.map(({ name }) => name);

it('shows what each NDI sender sends, two at a time, and marks one that sends nothing', async () => {
  const addToActiveScene = vi.fn();
  const discover = vi.fn(async () => ['A', 'B', 'C'].map((name) => ({ name: `STUDIO (${name})` })));
  render(<Dialog workbench={{ working: false, api: { ndi: { discover } }, features: { sources: { addToActiveScene } }, runtime: { project } }} />);
  await openPane('NDI Source');
  expect(names()).toEqual(['STUDIO (A)', 'STUDIO (B)']);
  // Loading is only drawn, so a screen reader does not hear it from every tile.
  expect(within(screen.getByRole('region', { name: 'Available' })).queryByRole('status')).toBeNull();
  await act(async () => { taking.attempts[0]!.show('data:a'); taking.attempts[1]!.show(null); });
  expect(picture('STUDIO (A)')).toBe('data:a');
  expect(screen.getByRole('button', { name: 'STUDIO (B)' }).textContent).toContain('No picture');
  expect(names()).toEqual(['STUDIO (A)', 'STUDIO (B)', 'STUDIO (C)']);
  fireEvent.click(screen.getByRole('button', { name: 'STUDIO (B)' }));
  fireEvent.click(screen.getByRole('button', { name: 'STUDIO (C)' }));
  expect(addToActiveScene.mock.calls.map(([source]) => source.ndiSourceName)).toEqual(['STUDIO (B)', 'STUDIO (C)']);
});

it('stops the NDI pictures on Refresh, for another type and when the dialog closes', async () => {
  let finish!: (senders: object[]) => void;
  const discover = vi.fn().mockResolvedValueOnce([{ name: 'STUDIO (A)' }, { name: 'STUDIO (B)' }])
    .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })).mockResolvedValue([{ name: 'STUDIO (B)' }]);
  render(<Dialog workbench={{ working: false, api: { ndi: { discover } }, features: { sources: {} }, runtime: { project } }} />);
  await openPane('NDI Source');
  await act(async () => { taking.attempts[0]!.show('data:a'); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh' })); });
  expect(taking.attempts[1]!.signal.aborted).toBe(true);
  expect(picture('STUDIO (A)')).toBeNull();
  expect(taking.attempts).toHaveLength(2);
  await act(async () => { finish([{ name: 'STUDIO (A)' }]); });
  expect(names()).toEqual(['STUDIO (A)', 'STUDIO (B)', 'STUDIO (A)']);

  await openPane('Image');
  expect(taking.attempts[2]!.signal.aborted).toBe(true);
  await openPane('NDI Source');
  expect(taking.attempts[3]).toMatchObject({ name: 'STUDIO (B)', signal: { aborted: false } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close dialog' })); });
  expect(taking.attempts[3]!.signal.aborted).toBe(true);
  expect(taking.attempts).toHaveLength(4);
});

function deviceCapture(kind: 'camera' | 'microphone') {
  const running = {};
  return { running, capture: {
    openInputDevicePicker: vi.fn(async () => undefined), setInputDevicePicker: vi.fn(), inputDevicePicker: kind, chooseInputDevice: vi.fn(async () => undefined),
    inputDeviceOptions: { camera: [{ deviceId: '1', label: 'Stage' }, { deviceId: '2', label: 'Balcony' }], microphone: [{ deviceId: '3', label: 'Pulpit' }] },
    cameraAudioEnabled: false, runtimes: { current: new Map([['source', running]]) },
  } };
}

it('shows cameras one at a time, and frees the camera before a source opens it', async () => {
  const { capture, running } = deviceCapture('camera');
  capture.chooseInputDevice.mockImplementation(async () => { expect(taking.attempts[1]!.signal.aborted).toBe(true); });
  render(<Dialog workbench={{ working: false, api: {}, features: { capture, sources: {} }, runtime: { project } }} />);
  await openPane('Video Capture Device');
  expect(names()).toEqual(['Stage']);
  expect(taking.attempts[0]!.running).toEqual([running]);
  await act(async () => { taking.attempts[0]!.show('data:stage'); });
  expect(picture('Stage')).toBe('data:stage');
  expect(names()).toEqual(['Stage', 'Balcony']);

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Balcony' })); });
  expect(capture.chooseInputDevice).toHaveBeenCalledExactlyOnceWith(capture.inputDeviceOptions.camera[1]);
  // The choice was refused and the pane is still open: only the missing picture is taken again.
  expect(names()).toEqual(['Stage', 'Balcony', 'Balcony']);
  expect(picture('Stage')).toBe('data:stage');
});

it('lists microphones without opening them', async () => {
  const { capture } = deviceCapture('microphone');
  render(<Dialog workbench={{ working: false, api: {}, features: { capture, sources: {} }, runtime: { project } }} />);
  await openPane('Audio Input Capture');
  expect(screen.getByRole('button', { name: 'Pulpit' }).textContent).toBe('Pulpit');
  expect(taking.attempts).toEqual([]);
});

it('ends a device search when another type is chosen', async () => {
  const capture = { openInputDevicePicker: vi.fn(async () => undefined), setInputDevicePicker: vi.fn(), inputDevicePicker: null };
  render(<Dialog workbench={{ working: false, api: {}, features: { capture, sources: {} }, runtime: { project } }} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Video Capture Device' })); });
  expect(capture.openInputDevicePicker).toHaveBeenCalledWith('camera');
  expect(capture.setInputDevicePicker).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Image' }));
  expect(capture.setInputDevicePicker).toHaveBeenCalledWith(null);
});

it('follows a presentation import and names the slides that lost a visual', async () => {
  let report!: (progress: PresentationProgress) => void;
  let finish!: (presentation: ImportedPresentation) => void;
  const stop = vi.fn();
  const setSourceMenuOpen = vi.fn();
  const setActionError = vi.fn();
  const added: StreamSource[] = [];
  const params = {
    api: {
      onPresentationProgress: (listener: typeof report) => { report = listener; return stop; },
      importPresentation: () => new Promise<ImportedPresentation>((resolve) => { finish = resolve; }),
    },
    project, projectRef: { current: project }, workspaceKey: 'show', allSources: [], activeScene: project.scenes[0], working: false, setWorking: vi.fn(), setActionError,
    setProjectValue: (update: (current: typeof project) => typeof project) => { added.push(...update(project).scenes[0]!.sources); },
  };
  const { result } = renderHook(() => useSourceCreation(params as never, { selectSource: vi.fn() }, vi.fn(), setSourceMenuOpen));
  expect(result.current.presentationProgress).toBeNull();

  let imported!: Promise<void>;
  act(() => { imported = result.current.addPresentation(); });
  act(() => report({ done: 2, total: 4 }));
  expect(result.current.presentationProgress).toEqual({ done: 2, total: 4 });
  expect(setSourceMenuOpen).not.toHaveBeenCalled();

  const slides = [1, 2, 3, 4].map((slide) => ({ assetId: `${slide}`, assetExtension: 'png' as const, name: `Slide ${slide}` }));
  await act(async () => { finish({ name: 'Sunday', slides, incompleteSlides: [2, 4] }); await imported; });
  expect(added).toContainEqual(expect.objectContaining({ kind: 'presentation', name: 'Sunday' }));
  expect(setSourceMenuOpen).toHaveBeenCalledWith(false);
  expect(result.current.presentationProgress).toBeNull();
  expect(stop).toHaveBeenCalledOnce();
  const notice = setActionError.mock.lastCall![0] as string;
  expect(notice).toContain('slides 2, 4');
  expect(actionNotificationTone(notice)).toBe('warning');
});
