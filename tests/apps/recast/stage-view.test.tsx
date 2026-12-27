// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Choices, FileInfo, RecastApi } from '../../../apps/recast/shared/api';
import type { StageProps } from '../../../apps/recast/renderer/stage-contract';
import { Stage } from '../../../apps/recast/renderer/stage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let api: { [Name in 'picture' | 'strip' | 'wave' | 'page' | 'table' | 'mediaUrl']: ReturnType<typeof vi.fn> };
const video: Choices = {
  kind: 'video', format: 'mp4', quality: 70, codec: 'h264', encodeSpeed: 'balanced', evenLoudness: false, colour: 'standard', keepSubtitles: true, keepDetails: false,
};
const camera: FileInfo = { id: 'a', name: 'old.avi', bytes: 10, extension: 'avi', kind: 'video', width: 640, height: 360, duration: 100, playable: false };

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  // jsdom has no animations, which the scroll area asks about.
  Element.prototype.getAnimations ??= () => [];
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500);
  api = {
    picture: vi.fn(async () => 'data:,picture'), strip: vi.fn(async () => null), wave: vi.fn(async () => null),
    page: vi.fn(async () => 'data:,page'), table: vi.fn(async () => null), mediaUrl: vi.fn(() => 'recast-media://preview/a'),
  };
  window.recast = api as unknown as RecastApi;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function show(props: Partial<StageProps>) {
  const all: StageProps = {
    file: camera, edit: {}, choices: video, locked: false, opening: false, ratio: null, onEdit: vi.fn(), onRatioCleared: vi.fn(), onProblemAction: vi.fn(), ...props,
  };
  await act(async () => { root.render(<Stage {...all} />); });
  return all;
}
const button = (name: string) => [...host.querySelectorAll('button')].find((each) => each.textContent === name || each.getAttribute('aria-label') === name)!;
const slider = (name: string) => host.querySelector<HTMLElement>(`[role=slider][aria-label="${name}"]`);
const press = (target: EventTarget, key: string, options: KeyboardEventInit = {}) => act(async () => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
});

describe('a video in the stage', () => {
  it('says why it stays still, and turns Play off', async () => {
    await show({});
    expect(host.textContent).toContain('Recast can’t play AVI, so this picture stays still');
    expect(button('Play').disabled).toBe(true);
    expect(host.textContent).toContain('0:01:40.0 kept');
  });

  it('says so when there is no picture at all, and keeps the times', async () => {
    api.picture.mockResolvedValue(null);
    await show({});
    expect(host.textContent).toContain('No preview for this video');
    expect(host.querySelector('[aria-label="Start time"]')).not.toBeNull();
  });

  it('moves a handle with the keys and shows that moment', async () => {
    const { onEdit } = await show({ edit: { start: 10, end: 50 } });
    await press(slider('Start')!, 'ArrowRight', { shiftKey: true });
    expect(onEdit).toHaveBeenLastCalledWith({ start: 11, end: 50 });
    expect(api.picture).toHaveBeenLastCalledWith('a', expect.any(Number), 11);
    await press(slider('End')!, 'End');
    expect(onEdit).toHaveBeenLastCalledWith({ start: 10, end: undefined });
  });

  it('marks an end before the start', async () => {
    await show({ edit: { start: 50, end: 10 } });
    expect(host.textContent).toContain('Set the end after the start');
    expect(host.querySelector('[aria-label="End time"]')!.getAttribute('aria-invalid')).toBe('true');
    expect(host.querySelector('[aria-label="Start time"]')!.getAttribute('aria-invalid')).toBeNull();
  });

  it('sets the ends with I and O, but not while typing', async () => {
    const { onEdit } = await show({ edit: { start: 10 } });
    await press(slider('Playhead')!, 'ArrowRight', { shiftKey: true });
    await press(document.body, 'i');
    expect(onEdit).toHaveBeenLastCalledWith({ start: 11, end: undefined });
    vi.mocked(onEdit).mockClear();
    await press(host.querySelector('[aria-label="Start time"]')!, 'i');
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('cuts out the middle: split, split, remove, and back again', async () => {
    let edit: StageProps['edit'] = {};
    const onEdit = vi.fn((change: StageProps['edit']) => { edit = { ...edit, ...change }; });
    const press1s = async (times: number) => { for (let index = 0; index < times; index += 1) await press(slider('Playhead')!, 'ArrowRight', { shiftKey: true }); };
    const click = async (name: string) => { await act(async () => button(name).click()); await show({ edit, onEdit }); };
    await show({ edit, onEdit });
    expect(button('Split').disabled).toBe(true);
    expect(button('Remove Part').disabled).toBe(true);
    await press1s(3);
    await click('Split');
    expect(button('Joined')).toBeDefined();
    expect(button('Remove Split')).toBeDefined();
    await press1s(2);
    await press(document.body, 's');
    await show({ edit, onEdit });
    // What lies between the two is what was meant, though the playhead touches the part after it as well.
    expect(slider('Part 2 start')!.tabIndex).toBe(0);
    await press(document.body, 'Delete');
    await show({ edit, onEdit });
    expect(edit.cuts).toEqual([{ start: 3, end: 5 }]);
    expect(host.textContent).toContain('0:01:38.0 kept');
    // The keyboard is not left on the handle of another part.
    expect(document.activeElement).toBe(slider('Playhead'));
    // Held down or pressed again, it takes nothing else.
    await press(document.body, 'Delete');
    expect(edit.cuts).toEqual([{ start: 3, end: 5 }]);
    await click('Put Back');
    expect(edit.cuts).toEqual([{ start: 3, end: 3 }, { start: 5, end: 5 }]);
    await click('Separate');
    expect(edit.separate).toBe(true);
  });

  it('keeps to one part while its time is typed, and stops at the next', async () => {
    const edit = { cuts: [{ start: 20, end: 30 }] };
    const { onEdit } = await show({ edit });
    const field = host.querySelector<HTMLInputElement>('[aria-label="End time"]')!;
    expect(field.value).toBe('0:00:20.0');
    await act(async () => {
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '25');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press(field, 'Enter');
    expect(onEdit).toHaveBeenLastCalledWith({ cuts: [{ start: 25, end: 30 }] });
    await press(slider('Playhead')!, 'PageDown');
    await press(slider('Part 1 end')!, 'ArrowLeft', { shiftKey: true });
    expect(onEdit).toHaveBeenLastCalledWith({ cuts: [{ start: 19, end: 30 }] });
  });

  it('says so when a start is typed past the end of its part', async () => {
    const edit = { cuts: [{ start: 20, end: 30 }] };
    const { onEdit } = await show({ edit });
    const field = host.querySelector<HTMLInputElement>('[aria-label="Start time"]')!;
    await act(async () => {
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '25');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press(field, 'Enter');
    expect(onEdit).toHaveBeenLastCalledWith({ start: 25, cuts: [{ start: 20, end: 30 }] });
    await show({ edit: { ...edit, start: 25 }, onEdit });
    expect(host.textContent).toContain('Set the end after the start');
    expect(host.querySelector<HTMLInputElement>('[aria-label="End time"]')!.disabled).toBe(false);
    expect(button('Split').disabled).toBe(true);
  });

  it('keeps the keyboard out of the row of files after S, also where nothing can be split', async () => {
    await show({});
    await press(document.body, 's');
    expect(document.activeElement).toBe(slider('Playhead'));
  });

  it('stays on the part whose end was just set', async () => {
    const onEdit = vi.fn();
    await show({ onEdit });
    await press(slider('Playhead')!, 'ArrowRight', { shiftKey: true });
    await press(document.body, 'o');
    await show({ edit: { end: 1 }, onEdit });
    expect(button('Remove Part')).toBeDefined();
    expect(button('Put Back')).toBeUndefined();
  });

  it('has no parts for a sound', async () => {
    await show({ file: { ...camera, kind: 'sound', extension: 'ape' } });
    expect(button('Split')).toBeUndefined();
  });

  it('changes nothing while an export runs', async () => {
    const { onEdit } = await show({ locked: true });
    await press(document.body, 'o');
    await press(slider('Start')!, 'ArrowRight');
    expect(onEdit).not.toHaveBeenCalled();
    expect(button('Set Start').disabled).toBe(true);
  });

  it('shows only the shading of a crop while an export runs', async () => {
    const crop = { x: 100, y: 50, width: 200, height: 100 };
    await show({ edit: { crop }, locked: true });
    expect(host.querySelector('button[aria-label^="Crop,"]')).toBeNull();
    expect(host.querySelector('[data-crop-shade]')).not.toBeNull();
    await show({ edit: {}, locked: true });
    expect(host.querySelector('[data-crop-shade]')).toBeNull();
    await show({ edit: { crop } });
    expect(host.querySelector('button[aria-label^="Crop,"]')).not.toBeNull();
  });

  it('plays with Space from the row of files, and leaves other buttons theirs', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockReturnValue(undefined);
    await show({ file: { ...camera, playable: true } });
    const tile = host.appendChild(document.createElement('button'));
    await press(tile, ' ');
    expect(play).not.toHaveBeenCalled();
    tile.setAttribute('aria-current', 'true');
    const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    await act(async () => { tile.dispatchEvent(event); });
    expect(play).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);
  });

  it('shows the pictures of the timeline as they come', async () => {
    const answers: ((strip: { frames: string[] } | null) => void)[] = [];
    api.strip.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    vi.useFakeTimers();
    await show({});
    await act(async () => { vi.advanceTimersByTime(1); });
    const drawn = () => new Set([...host.querySelectorAll('img[alt=""]')].map((image) => image.getAttribute('src'))).size;
    expect(answers).toHaveLength(2);
    await act(async () => answers[0]!({ frames: ['data:,one'] }));
    expect(drawn()).toBe(1);
    await act(async () => answers[1]!({ frames: ['data:,two'] }));
    expect(drawn()).toBe(2);
    expect(answers).toHaveLength(4);
  });

  it('asks again for pictures and sound that could not be read, also while an export runs', async () => {
    vi.useFakeTimers();
    const file = { ...camera, hasAudio: true };
    await show({ file, locked: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(host.querySelectorAll('img[alt=""]')).toHaveLength(0);
    api.strip.mockResolvedValue({ frames: ['data:,film'] });
    api.wave.mockResolvedValue({ peaks: [1, 1] });
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(host.querySelectorAll('img[alt=""]').length).toBeGreaterThan(5);
    const asked = api.strip.mock.calls.length;
    await show({ file, locked: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(api.strip).toHaveBeenCalledTimes(asked);
    expect(api.wave).toHaveBeenCalledTimes(2);
  });

  it('crops in source pixels, whichever way the picture is turned', async () => {
    const crop = { x: 100, y: 50, width: 200, height: 100 };
    const { onEdit, onRatioCleared } = await show({ edit: { crop, rotation: 90 }, ratio: 2 });
    const frame = host.querySelector('button[aria-label^="Crop,"]')!;
    // Down on a picture turned clockwise is to the right in the source.
    await press(frame, 'ArrowDown');
    expect(onEdit).toHaveBeenLastCalledWith({ crop: { ...crop, x: 101 } });
    await press(frame, 'Delete');
    expect(onEdit).toHaveBeenLastCalledWith({ crop: undefined });
    expect(onRatioCleared).toHaveBeenCalled();
  });

  it('has nothing to crop when only the sound is kept', async () => {
    await show({ choices: { ...video, kind: 'video', format: 'mp3' } as Choices });
    expect(host.querySelector('button[aria-label^="Crop,"]')).toBeNull();
    expect(slider('Start')).not.toBeNull();
  });

  it('ignores a picture that arrives for the file before', async () => {
    let answer = (_picture: string) => {};
    api.picture.mockImplementationOnce(() => new Promise<string>((resolve) => { answer = resolve; }));
    await show({});
    await show({ file: { ...camera, id: 'b', name: 'new.avi' } });
    await act(async () => answer('data:,late'));
    expect(host.querySelector('img[alt="new.avi"]')!.getAttribute('src')).toBe('data:,picture');
    expect(host.innerHTML).not.toContain('data:,late');
  });
});

describe('pages of a PDF', () => {
  const pdf: FileInfo = { id: 'p', name: 'long.pdf', bytes: 1, extension: 'pdf', kind: 'pdf', pages: 4000, playable: false };
  const choices: Choices = { kind: 'pdf', format: 'pdf', size: 'original' };

  it('draws and asks for only the pages in view', async () => {
    vi.useFakeTimers();
    await show({ file: pdf, choices });
    expect(host.querySelectorAll('[role=checkbox]').length).toBeLessThanOrEqual(20);
    await act(async () => { vi.advanceTimersByTime(100); });
    expect(api.page.mock.calls.length).toBeLessThanOrEqual(20);
    expect(api.page).toHaveBeenCalledWith('p', 1, 226);
  });

  it('leaves out a run with Shift', async () => {
    const onEdit = vi.fn();
    await show({ file: pdf, choices, onEdit });
    const page = (number: number) => host.querySelectorAll<HTMLButtonElement>('button[aria-hidden]')[number - 1]!;
    await act(async () => { page(2).click(); });
    expect(onEdit).toHaveBeenLastCalledWith({ pagesOut: [2] });
    await show({ file: pdf, choices, onEdit, edit: { pagesOut: [2] } });
    await act(async () => { page(5).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })); });
    expect(onEdit).toHaveBeenLastCalledWith({ pagesOut: [2, 3, 4, 5] });
  });
});

describe('a table', () => {
  it('draws only the rows in view and leaves out a column', async () => {
    api.table.mockResolvedValue({ columns: [{ name: 'Item', numeric: false }, { name: 'Price', numeric: true }], rows: Array.from({ length: 5000 }, (_, row) => [`Thing ${row}`, String(row)]), rowCount: 5000 });
    const { onEdit } = await show({ file: { id: 't', name: 'list.csv', bytes: 1, extension: 'csv', kind: 'data', playable: false }, choices: { kind: 'data', format: 'csv' } });
    expect(host.querySelectorAll('[role=row]').length).toBeLessThan(30);
    await act(async () => { host.querySelectorAll<HTMLElement>('[role=checkbox]')[1]!.click(); });
    expect(onEdit).toHaveBeenLastCalledWith({ columnsOut: [1] });
  });
});

describe('a file that cannot be used', () => {
  it('offers what can be done', async () => {
    const { onProblemAction } = await show({ file: { ...camera, problem: { code: 'moved' } } });
    expect(host.textContent).toContain('File moved or changed');
    await act(async () => button('Find It').click());
    expect(onProblemAction).toHaveBeenCalledWith('find');
  });
});
