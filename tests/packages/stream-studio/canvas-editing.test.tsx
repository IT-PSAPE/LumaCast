// @vitest-environment jsdom
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultProject } from '@lumacast/stream-model';
import { buildCanvasMenuEntries } from '../../../packages/stream-studio/src/application/canvas-menu';
import { CanvasTextEditor } from '../../../packages/stream-studio/src/application/canvas-text-editor';
import { useOperatorLock } from '../../../packages/stream-studio/src/application/operator-lock';
import { fitMonitors } from '../../../packages/stream-studio/src/application/monitor-stage';
import { useProgramHost } from '../../../packages/stream-studio/src/application/program-host';
import { SelectionFrames, type SelectionHandles } from '../../../packages/stream-studio/src/application/selection-frames';
import { hitTestSources } from '../../../packages/stream-studio/src/canvas/hit-test';
import { createSource } from '../../../packages/stream-studio/src/shared/source-factory';

const output = { width: 1920, height: 1080 };
const source = (kind: 'color' | 'text', id: string) => createSource(kind, createDefaultProject().output, id, { id, transform: { x: 192, y: 108, width: 960, height: 540, rotation: 0 } });
const rect = { x: 192, y: 108, width: 960, height: 540 };
const handles: SelectionHandles = { transform: { ...rect, rotation: 90 }, sourceId: 'a', rotateSide: 'top', canCrop: true, cropping: false };

afterEach(cleanup);

it('puts the handles on one box, turned with it, and outlines the other sources', () => {
  const frames = [{ source: source('color', 'a'), rect }, { source: source('color', 'b'), rect }];
  const { container, rerender } = render(<SelectionFrames frames={frames} output={output} handles={handles} modifierLabel="Ctrl" />);
  expect(container.querySelectorAll('.selection-frame')).toHaveLength(2);
  const box = container.querySelector<HTMLElement>('[data-selection-box]')!;
  expect(box.style).toMatchObject({ left: '10%', top: '10%', width: '50%', height: '50%', transform: 'rotate(90deg)' });
  const handle = (name: string) => box.querySelector<HTMLElement>(`[data-resize-handle="${name}"]`)!;
  // Turned by a quarter, the top edge is on the right.
  expect(handle('n').style.cursor).toBe('ew-resize');
  expect(handle('nw').style.cursor).toBe('nesw-resize');
  expect(handle('se').title).not.toContain('Shift');
  expect(handle('e').title).toContain('Shift: preserve aspect');
  expect(box.querySelector('[data-rotate-handle="top"]')).not.toBeNull();
  rerender(<SelectionFrames frames={frames} output={output} handles={{ ...handles, cropping: true }} modifierLabel="Ctrl" />);
  expect(container.querySelector('[data-rotate-handle]')).toBeNull();
  expect(container.querySelector('.cropping [data-resize-handle]')?.getAttribute('title')).toContain('Drag to crop');
});

it('types into text over the canvas, keeps its keys to itself and hands the focus back', () => {
  const onChange = vi.fn();
  const onCancel = vi.fn();
  const onDone = vi.fn();
  const onStage = vi.fn();
  render(<div className="stage-surface" data-testid="stage" tabIndex={-1} onKeyDown={onStage} onPointerDown={onStage} onDoubleClick={onStage}>
    <CanvasTextEditor source={{ ...source('text', 'title'), text: 'Welcome' }} style={{}} scale={0.5} isDarwin={false} onChange={onChange} onCancel={onCancel} onDone={onDone} />
  </div>);
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Text of title' });
  expect(document.activeElement).toBe(input);
  expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe('Welcome');
  expect(input.style.fontSize).toBe('24px');
  fireEvent.change(input, { target: { value: 'Welcome home' } });
  expect(onChange).toHaveBeenCalledExactlyOnceWith('Welcome home');
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.keyDown(input, { key: 'Delete' });
  fireEvent.pointerDown(input);
  fireEvent.pointerDown(input.parentElement!);
  fireEvent.doubleClick(input);
  expect(document.activeElement).toBe(input);
  expect(onDone).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
  expect(onDone).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(screen.getByTestId('stage'));
  expect(onCancel).not.toHaveBeenCalled();
  input.focus();
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onStage).not.toHaveBeenCalled();
});

it('ignores the Enter that opened the text for as long as it is held', () => {
  render(<CanvasTextEditor source={{ ...source('text', 'title'), text: 'Welcome' }} style={{}} scale={1} isDarwin={false} onChange={vi.fn()} onCancel={vi.fn()} onDone={vi.fn()} />);
  const input = screen.getByRole('textbox');
  // `fireEvent` returns false when the key would do nothing.
  expect(fireEvent.keyDown(input, { key: 'Enter', repeat: true })).toBe(false);
  expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true);
  expect(fireEvent.keyDown(input, { key: 'Enter', repeat: true })).toBe(true);
});

it('tells an operator who holds the controls on a drag over Program, not on passing over it', () => {
  const setActionError = vi.fn();
  const { result } = renderHook(() => useOperatorLock({ reason: 'Ana runs Stream', setProjectValue: vi.fn(), setActionError }));
  const features = { sources: { handleStagePointerMove: vi.fn() } } as unknown as Parameters<typeof result.current.protect>[0];
  const { sources } = result.current.protect(features, false);
  const move = (buttons: number) => sources.handleStagePointerMove({ buttons } as Parameters<typeof sources.handleStagePointerMove>[0]);
  move(0);
  expect(setActionError).not.toHaveBeenCalled();
  move(1);
  expect(setActionError).toHaveBeenCalledExactlyOnceWith('Ana runs Stream');
  expect(features.sources.handleStagePointerMove).not.toHaveBeenCalled();
});

it('offers only what the selection allows in the right-click menu', () => {
  const sources = (ids: string[]) => ({
    selectedSourceIds: ids, selectedSource: ids.length ? source('color', ids[0]!) : null, canGroupSelectedSources: ids.length > 1,
    canCutSelectedSource: ids.length > 0, sourceClipboardAvailable: false, orderSelectedSources: vi.fn(), alignSelectedSources: vi.fn(),
  }) as unknown as Parameters<typeof buildCanvasMenuEntries>[0];
  const disabled = (ids: string[], movable = ids.length) => buildCanvasMenuEntries(sources(ids), movable, false)
    .flatMap((entry) => 'id' in entry && entry.disabled ? [entry.label] : []);
  expect(disabled([])).toEqual(['Select', 'Bring to front', 'Bring forward', 'Send backward', 'Send to back', 'Copy', 'Cut', 'Paste', 'Duplicate', 'Group', 'Ungroup', 'Align', 'Distribute', 'Delete']);
  expect(disabled(['a'])).toEqual(['Select', 'Paste', 'Group', 'Ungroup', 'Distribute']);
  expect(disabled(['a', 'b', 'c'])).toEqual(['Select', 'Paste', 'Ungroup']);
  // A locked source does not move, so it does not count.
  expect(disabled(['a', 'b', 'c'], 2)).toContain('Distribute');
});

it('lists every source under the pointer from front to back, and marks the selected one', () => {
  const at = (id: string, x = 0) => ({ ...source('color', id), transform: { x, y: 0, width: 100, height: 100 } });
  const group = { ...at('group'), kind: 'group' as const, children: [at('child')] };
  const scene = { id: 'scene', name: 'Scene', sources: [at('back'), at('aside', 500), group, { ...at('hidden'), visible: false }] };
  const hits = hitTestSources(scene, 50, 50);
  expect(hits.map(({ id }) => id)).toEqual(['child', 'group', 'back']);
  const selectSource = vi.fn();
  const entries = buildCanvasMenuEntries({ selectedSourceIds: ['group'], selectedSource: null, selectSource } as unknown as Parameters<typeof buildCanvasMenuEntries>[0], 0, false, hits);
  const { children } = entries[0] as unknown as { children: { checked: boolean; onSelect: () => void }[] };
  expect(children.map(({ checked }) => checked)).toEqual([false, true, false]);
  children[2]!.onSelect();
  expect(selectSource).toHaveBeenCalledExactlyOnceWith('back');
});

it('keeps the monitors side by side, however tall the room for them is', () => {
  const [short, tall] = [300, 900].map((clientHeight) => fitMonitors({ clientWidth: 1036, clientHeight }, output, true));
  expect(short!.width).toBeLessThanOrEqual(500);
  expect(tall!.width).toBe(500);
  expect(fitMonitors({ clientWidth: 1036, clientHeight: 900 }, output, false).width).toBe(1000);
});

it('gives the Program canvas back to the monitor that lent it', () => {
  const { result } = renderHook(() => useProgramHost());
  const [parking, monitor, picture] = [document.createElement('div'), document.createElement('div'), document.createElement('div')];
  result.current.parkingRef(parking);
  const leaveMonitor = result.current.attach(monitor);
  const leavePicture = result.current.attach(picture);
  expect(result.current.element.parentElement).toBe(picture);
  leavePicture();
  expect(result.current.element.parentElement).toBe(monitor);
  leaveMonitor();
  expect(result.current.element.parentElement).toBe(parking);
});
