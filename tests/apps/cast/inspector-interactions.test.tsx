// @vitest-environment jsdom
import { useCallback, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaAsset, SlideBackground, SlideElement, SlideElementPayload } from '@lumacast/composition';
import type { ElementUpdateInput } from '@lumacast/protocol';
import { useElementInspectorSync } from '../../../apps/cast/renderer/contexts/element/use-element-inspector-sync';
import { ElementInspector } from '../../../apps/cast/renderer/features/inspector/element-inspector';
import { BackgroundControls } from '../../../apps/cast/renderer/features/inspector/background-controls';

let canvas: Record<string, unknown>;
let assets: MediaAsset[];
const createTimer = vi.fn();
vi.mock('@renderer/components/overlays/media-thumbnail', () => ({ MediaThumbnail: ({ asset }: { asset: MediaAsset }) => <span>{asset.type} preview</span> }));
vi.mock('@renderer/contexts/canvas/canvas-context', () => ({
  useElements: () => canvas,
  useRenderScenes: () => ({ editScene: { width: 1920, height: 1080 } }),
}));
vi.mock('@renderer/contexts/use-project-content', () => ({ useProjectContent: () => ({ mediaAssets: assets }) }));
vi.mock('@renderer/contexts/timers/timers-context', () => ({
  useTimers: () => ({ timers: [{ id: 'timer', name: 'Countdown' }], readings: { timer: { text: '02:30' } }, createTimer }),
}));

const text: SlideElement = {
  id: 'text', slideId: 'slide', type: 'text', x: 10, y: 20, width: 200, height: 100,
  rotation: 15, opacity: 0.5, zIndex: 0, layer: 'content', createdAt: '', updatedAt: '',
  payload: { text: 'Hello', fontFamily: 'Arial', fontSize: 30, color: '#ffffff', alignment: 'left' },
};
const shape: SlideElement = {
  ...text, id: 'shape', type: 'shape', x: 80, y: 50, opacity: 1,
  payload: { fillColor: '#123456', borderColor: '#ffffff', borderWidth: 2, borderRadius: 0 },
};
const image: SlideElement = { ...text, id: 'image', type: 'image', payload: { src: 'cast-media://image' } };
const video: SlideElement = {
  ...text, id: 'video', type: 'video',
  payload: { src: 'cast-media://video', autoplay: false, loop: false, muted: true, playbackRate: 1.5 },
};

const actions = {
  alignSelection: vi.fn(async () => {}), distributeSelection: vi.fn(async () => {}),
  nudgeSelection: vi.fn(async () => {}), groupSelection: vi.fn(async () => {}),
  ungroupSelection: vi.fn(async () => {}), duplicateSelection: vi.fn(async () => {}),
  deleteSelected: vi.fn(async () => {}), importMedia: vi.fn(async () => {}),
};
const writes = vi.fn();
let changeSelection: (ids: string[]) => void;

function InspectorHarness({ initial, ids = [initial[0].id], textLink = 'overlay' }: {
  initial: SlideElement[]; ids?: string[]; textLink?: 'overlay' | 'stage';
}) {
  const [elements, setElements] = useState(initial);
  const [selectedIds, setSelectedIds] = useState(ids);
  changeSelection = setSelectedIds;
  const [draftElements, setDraftElements] = useState<Record<string, Partial<SlideElement>>>({});
  const save = useCallback(async (update: ElementUpdateInput) => {
    writes(update);
    setElements((current) => current.map((element) => element.id === update.id ? { ...element, ...update } : element));
  }, []);
  const inspector = useElementInspectorSync({
    selectedElementId: selectedIds[0] ?? null, sourceKey: 'slide',
    isMultiSelection: selectedIds.length > 1, baseElements: elements,
    isCanvasInteracting: false, draftElements, setDraftElements, saveElementUpdate: save,
  });
  canvas = {
    ...actions, ...inspector, selectedElementIds: selectedIds,
    selectedElement: elements.find((element) => element.id === selectedIds[0]) ?? null,
    effectiveElements: elements.map((element) => ({ ...element, ...draftElements[element.id] })),
    commitElementUpdates: async (updates: Array<Partial<SlideElement>>) => {
      writes(updates);
      setElements((current) => current.map((element) => ({ ...element, ...updates.find((update) => update.id === element.id) })));
    },
  };
  return <ElementInspector textLink={textLink}><p>No selection</p></ElementInspector>;
}

async function choose(label: string, option: string) {
  fireEvent.keyDown(screen.getByRole('combobox', { name: label }), { key: 'ArrowDown' });
  const row = await screen.findByRole('option', { name: option });
  fireEvent.pointerDown(row);
  fireEvent.click(row);
}
function field(label: string, value: string) {
  const input = screen.getByRole('spinbutton', { name: label });
  fireEvent.change(input, { target: { value } });
}
function colorField(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}
function sectionColor(section: string, value: string) {
  const group = screen.getByRole('group', { name: section });
  colorField(within(group).getByRole('textbox', { name: 'Color' }), value);
}
beforeEach(() => {
  Object.defineProperty(window, 'queryLocalFonts', { configurable: true, value: async () => [] });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  assets = [];
  vi.clearAllMocks();
  createTimer.mockResolvedValue(null);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('element property panel', () => {
  it('edits text, geometry, formatting and visual styles through the inspector draft', async () => {
    render(<InspectorHarness initial={[text]} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Text content' }), { target: { value: 'Updated' } });
    field('X', '35');
    field('Width', '300');
    fireEvent.click(screen.getByRole('button', { name: 'Lock aspect ratio' }));
    field('Height', '200');
    field('Rotation', '45');
    fireEvent.click(screen.getByRole('button', { name: 'Reset rotation' }));
    field('Opacity', '150');
    field('Radius', '-4');
    fireEvent.click(screen.getByRole('button', { name: 'Flip horizontally' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Align right' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    fireEvent.click(screen.getByRole('button', { name: 'Italic' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Auto-fit' }));
    field('Maximum font size', '55');
    field('Line height', '0.2');
    field('Letter spacing', '-2');
    await choose('Case', 'Uppercase');
    await waitFor(() => expect(writes.mock.calls.at(-1)?.[0]).toMatchObject({
      id: 'text', x: 1320, y: 20, width: 600, height: 200, rotation: 0, opacity: 1,
      payload: { text: 'Updated', weight: '700', italic: true, autoFit: true, autoFitMaxFontSize: 55,
        lineHeight: 0.6, letterSpacing: -2, caseTransform: 'uppercase', flipX: true, borderRadius: 0 },
    }));
  }, 20000);

  it('links live values, handles cancelled timer creation, and selects a created timer', async () => {
    render(<InspectorHarness initial={[text]} />);
    await choose('Link to', 'Timer');
    expect(screen.getByRole('combobox', { name: 'Timer' }).textContent).toContain('Choose a timer');
    fireEvent.click(screen.getByRole('button', { name: 'New timer' }));
    await act(async () => {});
    expect(createTimer).toHaveBeenCalledTimes(1);
    await choose('Timer', 'Countdown');
    expect(screen.getByText('02:30')).toBeTruthy();
    createTimer.mockResolvedValueOnce({ id: 'new-timer' });
    fireEvent.click(screen.getByRole('button', { name: 'New timer' }));
    await act(async () => {});
    await waitFor(() => expect(writes.mock.calls.at(-1)?.[0]).toMatchObject({ payload: { binding: { kind: 'timer', timerId: 'new-timer' } } }));
    await choose('Link to', 'Clock (system time)');
    await choose('Format', '24-hour with seconds (13:23:45)');
    await waitFor(() => expect(writes.mock.calls.at(-1)?.[0]).toMatchObject({ payload: { binding: { kind: 'clock', clockFormat: '24h-seconds' } } }));
    await choose('Link to', 'Slide notes');
    expect(screen.getByText(/This element will display the live value/)).toBeTruthy();
    await choose('Link to', 'None (static text)');
    await waitFor(() => expect(writes.mock.calls.at(-1)?.[0]).toMatchObject({ payload: { binding: undefined } }));
  }, 30000);

  it('edits image fit and video playback and preserves source media', async () => {
    const view = render(<InspectorHarness initial={[image, video]} />);
    await choose('Fit', 'Fill / Stretch');
    await waitFor(() => expect(writes.mock.calls.at(-1)?.[0]).toMatchObject({ id: 'image', payload: { src: 'cast-media://image', fit: 'fill' } }));
    act(() => changeSelection(['video']));
    expect(view.container.querySelector('video')?.getAttribute('src')).toBe('cast-media://video');
    await choose('Fit', 'Cover');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Autoplay' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Loop' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mute' }));
    const speed = screen.getByRole('spinbutton', { name: 'Speed' });
    fireEvent.change(speed, { target: { value: '20' } });
    await waitFor(() => expect(writes.mock.calls.at(-1)?.[0]).toMatchObject({
      id: 'video', payload: { src: 'cast-media://video', fit: 'cover', autoplay: true, loop: true, muted: false, playbackRate: 4 },
    }));
  }, 30000);

  it('groups and aligns editable selections while respecting locks and mixed opacity', () => {
    const locked = { ...shape, id: 'locked', payload: { ...shape.payload, locked: true } as SlideElementPayload };
    render(<InspectorHarness initial={[text, shape, locked]} ids={['text', 'shape', 'locked']} />);
    expect(screen.getByText('3 selected')).toBeTruthy();
    expect(screen.getByText('1 locked')).toBeTruthy();
    expect(screen.getByRole('spinbutton', { name: 'Opacity' }).getAttribute('placeholder')).toBe('Mixed');
    fireEvent.click(screen.getByRole('button', { name: 'Align left' }));
    expect(actions.alignSelection).toHaveBeenCalledWith('left', 'selection');
    expect((screen.getByRole('button', { name: 'Horizontally' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Group' }));
    expect(actions.groupSelection).toHaveBeenCalled();
    field('Opacity', '200');
    fireEvent.blur(screen.getByRole('spinbutton', { name: 'Opacity' }));
    expect(writes).toHaveBeenCalledWith([{ id: 'text', opacity: 1 }]);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(actions.deleteSelected).toHaveBeenCalled();
  });

  it('links text to the stage message only where a stage is being designed', async () => {
    const { unmount } = render(<InspectorHarness initial={[text]} />);
    fireEvent.click(screen.getByRole('combobox', { name: 'Link to' }));
    expect(await screen.findByRole('option', { name: 'Timer' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Stage message' })).toBeNull();
    unmount();
    render(<InspectorHarness initial={[text]} textLink="stage" />);
    await choose('Link to', 'Stage message');
    await waitFor(() => expect(writes.mock.calls.at(-1)?.[0]).toMatchObject({ payload: { binding: { kind: 'stage-message' } } }));
  });
});

const media = (id: string, type: MediaAsset['type']): MediaAsset => ({
  id, type, name: id, src: `cast-media://${id}`, width: 1920, height: 1080,
  duration: null, codec: null, order: 0, createdAt: '', updatedAt: '',
});

function BackgroundHarness() {
  const [background, setBackground] = useState<SlideBackground | null>(null);
  return <BackgroundControls title="Background" background={background} onChange={setBackground} />;
}

describe('background controls', () => {
  it('edits gradient stops with limits and switches between gradient kinds', async () => {
    render(<BackgroundHarness />);
    await choose('Type', 'Gradient');
    expect((screen.getAllByRole('button', { name: 'Remove stop' })[0] as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Add stop' }));
    const position = screen.getByRole('spinbutton', { name: 'Gradient stop 3 position' });
    fireEvent.change(position, { target: { value: '150' } });
    expect((position as HTMLInputElement).value).toBe('100');
    await choose('Gradient type', 'Radial');
    expect(screen.queryByRole('spinbutton', { name: 'Gradient angle' })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove stop' })[2]);
    expect(screen.queryByRole('spinbutton', { name: 'Gradient stop 3 position' })).toBeNull();
    await choose('Gradient type', 'Linear');
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Gradient angle' }), { target: { value: '45' } });
    expect((screen.getByRole('spinbutton', { name: 'Gradient angle' }) as HTMLInputElement).value).toBe('45');
    await choose('Type', 'Solid color');
    expect(screen.getByRole('textbox', { name: /Color/ })).toBeTruthy();
    await choose('Type', 'None');
    expect(screen.queryByRole('textbox', { name: /Color/ })).toBeNull();
  }, 30000);

  it('filters media, cancels replacement, preserves fit and selects video', async () => {
    assets = [media('Logo', 'image'), media('Backdrop', 'image'), media('Loop', 'video'), media('Song', 'audio')];
    render(<BackgroundHarness />);
    await choose('Type', 'Image');
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Loop' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Logo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add (1)' }));
    await choose('Fit', 'Fill / Stretch');
    fireEvent.click(screen.getByRole('button', { name: 'Replace image…' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('combobox', { name: 'Fit' }).textContent).toContain('Fill / Stretch');
    fireEvent.click(screen.getByRole('button', { name: 'Replace image…' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Backdrop' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add (1)' }));
    expect(screen.getByRole('combobox', { name: 'Fit' }).textContent).toContain('Fill / Stretch');
    await choose('Type', 'Video');
    fireEvent.click(await screen.findByRole('button', { name: 'Loop' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add (1)' }));
    expect(screen.getByRole('combobox', { name: 'Fit' }).textContent).toContain('Contain');
    await choose('Type', 'None');
    expect(screen.queryByRole('button', { name: 'Replace video…' })).toBeNull();
  }, 25000);

  it('keeps the background unchanged when an empty media picker is cancelled', async () => {
    render(<BackgroundHarness />);
    await choose('Type', 'Image');
    expect(await screen.findByText(/No images in the project yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('combobox', { name: 'Type' }).textContent).toContain('None');
  }, 12000);
});

it('does not attach a newly created timer to a different selection', async () => {
  let finish!: (value: { id: string }) => void;
  createTimer.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const second: SlideElement = { ...text, id: 'second', payload: { ...text.payload, text: 'Second' } as SlideElementPayload };
  render(<InspectorHarness initial={[text, second]} />);
  await choose('Link to', 'Timer');
  fireEvent.click(screen.getByRole('button', { name: 'New timer' }));
  act(() => changeSelection(['second']));
  await act(async () => { finish({ id: 'created' }); });
  expect((screen.getByRole('textbox', { name: 'Text content' }) as HTMLTextAreaElement).value).toBe('Second');
  expect(screen.getByRole('combobox', { name: 'Link to' }).textContent).toContain('None');
}, 30000);

it('keeps edits made while a timer is being created', async () => {
  let finish!: (value: { id: string }) => void;
  createTimer.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  render(<InspectorHarness initial={[text]} />);
  await choose('Link to', 'Timer');
  fireEvent.click(screen.getByRole('button', { name: 'New timer' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Text content' }), { target: { value: 'Edited during creation' } });
  await act(async () => { finish({ id: 'created' }); });
  expect((screen.getByRole('textbox', { name: 'Text content' }) as HTMLTextAreaElement).value).toBe('Edited during creation');
  await waitFor(() => expect(writes.mock.calls.at(-1)?.[0]).toMatchObject({
    payload: { text: 'Edited during creation', binding: { kind: 'timer', timerId: 'created' } },
  }));
}, 30000);

it('keeps a changed text link when timer creation finishes', async () => {
  let finish!: (value: { id: string }) => void;
  createTimer.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  render(<InspectorHarness initial={[text]} />);
  await choose('Link to', 'Timer');
  fireEvent.click(screen.getByRole('button', { name: 'New timer' }));
  await choose('Link to', 'Clock (system time)');
  await act(async () => { finish({ id: 'created' }); });
  expect(screen.getByRole('combobox', { name: 'Link to' }).textContent).toContain('Clock');
  await waitFor(() => expect(writes.mock.calls.at(-1)?.[0]).toMatchObject({ payload: { binding: { kind: 'clock' } } }));
}, 30000);

it('keeps the link available for retry when timer creation fails', async () => {
  createTimer.mockRejectedValueOnce(new Error('Write failed'));
  render(<InspectorHarness initial={[text]} />);
  await choose('Link to', 'Timer');
  fireEvent.click(screen.getByRole('button', { name: 'New timer' }));
  await act(async () => {});
  expect(screen.getByRole('combobox', { name: 'Timer' }).textContent).toContain('Choose a timer');
  expect((screen.getByRole('button', { name: 'New timer' }) as HTMLButtonElement).disabled).toBe(false);
}, 30000);

it('applies shape alignment, dimensions, outline and shadow changes', async () => {
  render(<InspectorHarness initial={[shape]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Align bottom' }));
  fireEvent.click(screen.getByRole('button', { name: 'Align center' }));
  field('Width', '0');
  field('Height', '0');
  field('Y', '50');
  fireEvent.click(screen.getByRole('button', { name: 'Flip vertically' }));
  await choose('Outline position', 'Outside');
  field('Outline width', '-2');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Drop shadow' }));
  field('Shadow blur', '-3');
  await waitFor(() => expect(writes.mock.calls.at(-1)?.[0]).toMatchObject({
    id: 'shape', y: 50, width: 1, height: 1,
    payload: { flipY: true, strokePosition: 'outside', strokeWidth: 0, shadowEnabled: true, shadowBlur: 0 },
  }));
}, 30000);

it('formats text with font, alignment, case and style controls', async () => {
  render(<InspectorHarness initial={[text]} />);
  await choose('Font family', 'Georgia');
  await choose('Font weight', '500');
  field('Font size', '42');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Auto-fit' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Auto-fit' }));
  fireEvent.click(screen.getByRole('button', { name: 'Underline' }));
  fireEvent.click(screen.getByRole('button', { name: 'Strikethrough' }));
  fireEvent.click(screen.getAllByRole('button', { name: 'Align bottom' })[1]);
  fireEvent.click(screen.getAllByRole('button', { name: 'Justify text' })[0]);
  await choose('Case', 'Sentence');
  await waitFor(() => expect(writes.mock.calls.at(-1)?.[0]).toMatchObject({
    payload: { fontFamily: 'Georgia', weight: '500', fontSize: 42, autoFit: false,
      underline: true, strikethrough: true, verticalAlign: 'bottom', alignment: 'justify', caseTransform: 'sentence' },
  }));
}, 30000);

it('moves a multi-selection and exposes ungroup and distribution for eligible objects', () => {
  const group: SlideElement = { ...shape, id: 'group', type: 'group', payload: { children: [] } };
  render(<InspectorHarness initial={[text, shape, group]} ids={['text', 'shape', 'group']} />);
  const x = screen.getByRole('spinbutton', { name: 'Selection X' });
  fireEvent.change(x, { target: { value: '40' } });
  fireEvent.blur(x);
  expect(actions.nudgeSelection).toHaveBeenCalledWith(30, 0);
  const y = screen.getByRole('spinbutton', { name: 'Selection Y' });
  fireEvent.change(y, { target: { value: '30' } });
  fireEvent.blur(y);
  expect(actions.nudgeSelection).toHaveBeenCalledWith(0, 10);
  fireEvent.click(screen.getByRole('button', { name: 'Vertically' }));
  expect(actions.distributeSelection).toHaveBeenCalledWith('vertical');
  fireEvent.click(screen.getByRole('button', { name: 'Ungroup' }));
  expect(actions.ungroupSelection).toHaveBeenCalledWith('group');
  fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
  expect(actions.duplicateSelection).toHaveBeenCalled();
}, 30000);

it('edits shape fill, outline and shadow colors and offsets', async () => {
  render(<InspectorHarness initial={[shape]} />);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Fill' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Fill' }));
  sectionColor('Fill', '#aabbcc');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Outline' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Outline' }));
  sectionColor('Outline', '#112233');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Drop shadow' }));
  sectionColor('Drop shadow', '#334455');
  field('Shadow X offset', '-12');
  field('Shadow Y offset', '14');
  fireEvent.click(screen.getByRole('button', { name: 'Align left' }));
  fireEvent.click(screen.getByRole('button', { name: 'Align top' }));
  fireEvent.click(screen.getByRole('button', { name: 'Align middle' }));
  await waitFor(() => expect(writes.mock.calls.at(-1)?.[0]).toMatchObject({
    id: 'shape', x: 0, y: 490,
    payload: { fillEnabled: true, fillColor: '#aabbcc', strokeEnabled: true, strokeColor: '#112233',
      shadowEnabled: true, shadowColor: '#33445599', shadowOffsetX: -12, shadowOffsetY: 14 },
  }));
}, 20000);

it('keeps letter styling separate from the text box style', async () => {
  render(<InspectorHarness initial={[text]} />);
  sectionColor('Text', '#abcdef');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Outline' }));
  sectionColor('Outline', '#123abc');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Drop shadow' }));
  sectionColor('Drop shadow', '#456def');
  field('Shadow X offset', '3');
  field('Shadow Y offset', '7');
  await waitFor(() => expect(writes.mock.calls.at(-1)?.[0]).toMatchObject({
    id: 'text', payload: { color: '#abcdef', textStrokeEnabled: true, textStrokeColor: '#123abc',
      textShadowEnabled: true, textShadowColor: '#456def99', textShadowOffsetX: 3, textShadowOffsetY: 7 },
  }));
}, 20000);

it('aligns editable selections and ignores unchanged or empty opacity', async () => {
  const other = { ...shape, id: 'other' };
  const third = { ...shape, id: 'third' };
  render(<InspectorHarness initial={[shape, other, third]} ids={['shape', 'other', 'third']} />);
  for (const [label, direction] of [
    ['Align left', 'left'], ['Align center', 'centerX'], ['Align right', 'right'],
    ['Align top', 'top'], ['Align middle', 'centerY'], ['Align bottom', 'bottom'],
  ]) {
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(actions.alignSelection).toHaveBeenLastCalledWith(direction, 'selection');
  }
  fireEvent.click(screen.getByRole('button', { name: 'Horizontally' }));
  expect(actions.distributeSelection).toHaveBeenCalledWith('horizontal');
  const opacity = screen.getByRole('spinbutton', { name: 'Opacity' });
  fireEvent.blur(opacity);
  expect(writes).not.toHaveBeenCalled();
  fireEvent.change(opacity, { target: { value: '' } });
  fireEvent.blur(opacity);
  expect(writes).not.toHaveBeenCalled();
  fireEvent.change(opacity, { target: { value: '-10' } });
  fireEvent.blur(opacity);
  await waitFor(() => expect(writes).toHaveBeenCalledWith([
    { id: 'shape', opacity: 0 }, { id: 'other', opacity: 0 }, { id: 'third', opacity: 0 },
  ]));
}, 20000);

it('disables transforms and appearance for an entirely locked selection', () => {
  const locked = { ...shape, payload: { ...shape.payload, locked: true } as SlideElementPayload };
  const other = { ...locked, id: 'other' };
  render(<InspectorHarness initial={[locked, other]} ids={['shape', 'other']} />);
  expect(screen.getByText('2 locked')).toBeTruthy();
  for (const label of ['Selection X', 'Selection Y', 'Opacity']) {
    expect((screen.getByRole('spinbutton', { name: label }) as HTMLInputElement).disabled).toBe(true);
  }
  expect((screen.getByRole('button', { name: 'Group' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Align left' }) as HTMLButtonElement).disabled).toBe(true);
});

it('preserves the aspect ratio when resizing from the width field', async () => {
  render(<InspectorHarness initial={[shape]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Lock aspect ratio' }));
  field('Width', '300');
  expect((screen.getByRole('spinbutton', { name: 'Height' }) as HTMLInputElement).value).toBe('150');
  await waitFor(() => expect(writes.mock.calls.at(-1)?.[0]).toMatchObject({
    id: 'shape', width: 300, height: 150,
  }));
}, 20000);

it('allows selection commands to be retried after a failed save', async () => {
  render(<InspectorHarness initial={[text, shape]} ids={['text', 'shape']} />);
  actions.alignSelection.mockRejectedValueOnce(new Error('Alignment failed'));
  actions.groupSelection.mockRejectedValueOnce(new Error('Grouping failed'));
  actions.nudgeSelection.mockRejectedValueOnce(new Error('Move failed'));
  fireEvent.click(screen.getByRole('button', { name: 'Align right' }));
  fireEvent.click(screen.getByRole('button', { name: 'Group' }));
  const x = screen.getByRole('spinbutton', { name: 'Selection X' });
  fireEvent.change(x, { target: { value: '40' } });
  fireEvent.blur(x);
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: 'Align right' }));
  fireEvent.click(screen.getByRole('button', { name: 'Group' }));
  expect(actions.alignSelection).toHaveBeenCalledTimes(2);
  expect(actions.groupSelection).toHaveBeenCalledTimes(2);
  expect(actions.nudgeSelection).toHaveBeenCalledWith(30, 0);
}, 20000);

it('commits background colors and retries a failed media import', async () => {
  render(<BackgroundHarness />);
  await choose('Type', 'Solid color');
  colorField(screen.getByRole('textbox', { name: 'Color' }), '#abcdef');
  expect((screen.getByRole('textbox', { name: 'Color' }) as HTMLInputElement).value).toBe('#abcdefff');
  await choose('Type', 'Gradient');
  colorField(screen.getByRole('textbox', { name: 'Gradient stop 1 color' }), '#123456');
  expect((screen.getByRole('textbox', { name: 'Gradient stop 1 color' }) as HTMLInputElement).value).toBe('#123456ff');
  await choose('Type', 'Image');
  fireEvent.click(await screen.findByRole('button', { name: 'Upload' }));
  const upload = await screen.findByText('Drop images here');
  const file = new File(['image'], 'picture.png', { type: 'image/png' });
  actions.importMedia.mockRejectedValueOnce(new Error('Import failed'));
  fireEvent.drop(upload, { dataTransfer: { files: [file] } });
  expect(await screen.findByText('Import failed')).toBeTruthy();
  fireEvent.drop(upload, { dataTransfer: { files: [file] } });
  await waitFor(() => expect(actions.importMedia).toHaveBeenLastCalledWith([file], 'image', { rejectOnNoImports: true }));
  await waitFor(() => expect(screen.queryByText('Import failed')).toBeNull());
}, 25000);
