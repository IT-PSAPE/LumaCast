import { forwardRef, useImperativeHandle } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Slide, SlideElement } from '@lumacast/composition';
import { WorkbenchProvider } from '../../../../../../apps/cast/renderer/contexts/workbench-context';
import { LyricEditorProvider, useLyricEditor } from '../../../../../../apps/cast/renderer/features/items/lyric-editor';
import { LyricEditorModal } from '../../../../../../apps/cast/renderer/features/items/lyric-editor-modal';
import { LYRIC_LINES_STORAGE_KEY } from '../../../../../../apps/cast/renderer/features/items/use-lyric-editor-document';

const mocks = vi.hoisted(() => ({
  saveLyric: vi.fn(),
  confirm: vi.fn(),
  fit: vi.fn(),
  navigation: { currentItem: null as unknown, currentItemRef: null as unknown },
  project: {} as Record<string, unknown>,
  cast: { snapshot: null as unknown },
  editor: { props: null as null | Record<string, any>, handle: { setLinesPerSlide: vi.fn(), activateBlock: vi.fn(), focus: vi.fn() } },
}));

vi.mock('../../../../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({ ...mocks.navigation, saveLyric: mocks.saveLyric }),
}));
vi.mock('../../../../../../apps/cast/renderer/contexts/use-project-content', () => ({
  useProjectContent: () => mocks.project,
}));
vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => mocks.cast,
}));
vi.mock('../../../../../../apps/cast/renderer/hooks/use-media-proxy-map', () => ({
  useMediaProxyMap: () => new Map(),
}));
vi.mock('../../../../../../apps/cast/renderer/features/items/scene-preview', () => ({
  ScenePreview: ({ scene }: { scene: unknown }) => <div data-testid="scene-preview" data-has-scene={scene ? 'yes' : 'no'} />,
}));
vi.mock('@lumacast/canvas', () => ({ fitTextElementToBody: mocks.fit }));
vi.mock('@lumacast/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/ui')>(),
  useConfirm: () => mocks.confirm,
}));
vi.mock('../../../../../../apps/cast/renderer/components/form/doc-editor', () => ({
  default: forwardRef((props: Record<string, any>, ref) => {
    mocks.editor.props = props;
    useImperativeHandle(ref, () => mocks.editor.handle);
    return <div data-testid="doc-editor" data-disabled={props.disabled ? 'yes' : 'no'} />;
  }),
}));

const NOW = '2026-01-01T00:00:00.000Z';

function slide(id: string, order: number): Slide {
  return {
    id, backgroundSource: 'local', presentationId: null, lyricId: 'lyric-1', presentationThemeId: null, lyricThemeId: null,
    overlayThemeId: null, overlayId: null, stageId: null, kind: 'lyric', width: 1920, height: 1080, notes: '', order,
    createdAt: NOW, updatedAt: NOW,
  };
}

function textElement(slideId: string, text: string): SlideElement {
  return {
    id: `${slideId}:text`, slideId, type: 'text', x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1, zIndex: 1,
    layer: 'content', createdAt: NOW, updatedAt: NOW,
    payload: { text, fontFamily: 'Arial', fontSize: 40, color: '#fff', alignment: 'center', verticalAlign: 'middle', lineHeight: 1.2, caseTransform: 'none', weight: '700', visible: true, locked: false, fillEnabled: false, fillColor: '#00000000', strokeEnabled: false, shadowEnabled: false },
  } as SlideElement;
}

function setupProject({ lyricThemes = [] as Array<Record<string, unknown>>, playlists = [] as Array<Record<string, unknown>>, existing = false } = {}) {
  const slides = [slide('s1', 0), slide('s2', 1)];
  const elements = new Map([['s1', [textElement('s1', 'One\nTwo')]], ['s2', [textElement('s2', 'Three\nFour')]]]);
  mocks.navigation.currentItem = existing ? { id: 'lyric-1', title: 'Evening', themeId: null, blankSlideMode: 'start' } : null;
  mocks.navigation.currentItemRef = existing ? { type: 'lyric', id: 'lyric-1' } : null;
  mocks.project = {
    lyricsById: new Map(existing ? [['lyric-1', { id: 'lyric-1' }]] : []),
    lyricThemes,
    lyricThemesById: new Map(lyricThemes.map((theme) => [theme.id, theme])),
    liveSlidesById: new Map(slides.map((item) => [item.id, item])),
    liveSlideElementsBySlideId: elements,
    slideElementsBySlideId: elements,
    slidesForItemRef: () => slides,
    resolveItemRef: () => null,
  };
  mocks.cast.snapshot = { playlists, playlistEntries: [] };
}

function renderEditor(mode: 'new' | 'edit', onClose = vi.fn()) {
  render(<WorkbenchProvider><LyricEditorModal mode={mode} onClose={onClose} /></WorkbenchProvider>);
  return onClose;
}

async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

function emit(blocks: Array<{ id: string; content: string }>, linesPerSlide = 2) {
  act(() => { mocks.editor.props!.onChange({ blocks, linesPerSlide }); });
}

function setActive(id: string) {
  act(() => { mocks.editor.props!.onActiveBlockChange(id); });
}

async function selectOption(triggerName: string, optionName: string, key = 'ArrowDown') {
  const trigger = await screen.findByRole('combobox', { name: triggerName });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  await settle();
  const options = screen.getAllByRole('option');
  const target = options.find((option) => option.textContent?.trim() === optionName)!;
  for (let step = 0; step < options.length && !target.hasAttribute('data-highlighted'); step += 1) {
    fireEvent.keyDown(document.activeElement ?? trigger, { key });
    await settle();
  }
  fireEvent.keyDown(document.activeElement ?? trigger, { key: 'Enter' });
  await settle();
  await settle();
}

const saveButton = () => screen.getByRole('button', { name: 'Save' });

beforeEach(() => {
  window.localStorage.clear();
  mocks.fit.mockReset();
  mocks.fit.mockReturnValue(null);
  mocks.saveLyric.mockReset();
  mocks.saveLyric.mockResolvedValue(undefined);
  mocks.confirm.mockReset();
  setupProject();
});
afterEach(() => { cleanup(); mocks.editor.props = null; vi.clearAllMocks(); });

describe('new song', () => {
  it('opens with nothing created, Save off, and focus sent to the lyrics', async () => {
    renderEditor('new');
    await settle();
    expect(screen.getByRole('heading', { name: 'New lyric' })).toBeTruthy();
    expect(document.querySelector('[data-ui-region="lyric-editor-modal"]')).toBeTruthy();
    expect(saveButton().hasAttribute('disabled')).toBe(true);
    expect(screen.getByPlaceholderText('New Lyric')).toBeTruthy();
    expect(mocks.saveLyric).not.toHaveBeenCalled();
    expect(mocks.editor.handle.focus).toHaveBeenCalled();
  });

  it('turns Save on once some slide has text', () => {
    renderEditor('new');
    emit([{ id: 'b1', content: '  ' }]);
    expect(saveButton().hasAttribute('disabled')).toBe(true);
    emit([{ id: 'b1', content: 'Hello' }]);
    expect(saveButton().hasAttribute('disabled')).toBe(false);
  });

  it('starts from the last used lines per slide', () => {
    window.localStorage.setItem(LYRIC_LINES_STORAGE_KEY, '3');
    renderEditor('new');
    expect(mocks.editor.props!.initialLinesPerSlide).toBe(3);
  });

  it('saves with the theme, blank slides, playlist and position, then closes and remembers the lines', async () => {
    setupProject({
      lyricThemes: [{ id: 't1', name: 'Lower Third', width: 1920, height: 1080, elements: [] }],
      playlists: [{ id: 'pl-1', name: 'Sunday Service' }],
    });
    const onClose = renderEditor('new');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Evening Song' } });
    await selectOption('Theme', 'Lower Third');
    fireEvent.click(screen.getByRole('checkbox', { name: 'At the start' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'At the end' }));
    await selectOption('Add to playlist', 'Sunday Service');
    await selectOption('Position', 'At the end');
    emit([{ id: 'b1', content: 'First\nline' }, { id: 'b2', content: 'Second' }], 3);

    await act(async () => { fireEvent.click(saveButton()); });

    expect(mocks.saveLyric).toHaveBeenCalledWith({
      title: 'Evening Song',
      themeId: 't1',
      blankSlideMode: 'both',
      slides: [{ text: 'First\nline' }, { text: 'Second' }],
      playlistId: 'pl-1',
      position: 0,
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(LYRIC_LINES_STORAGE_KEY)).toBe('3');
  });

  it('shows Position only once a playlist is chosen', async () => {
    setupProject({ playlists: [{ id: 'pl-1', name: 'Sunday Service' }] });
    renderEditor('new');
    expect(screen.queryByRole('combobox', { name: 'Position' })).toBeNull();
    await selectOption('Add to playlist', 'Sunday Service');
    expect(screen.getByRole('combobox', { name: 'Position' })).toBeTruthy();
    await selectOption('Add to playlist', "Don't add to a playlist", 'ArrowUp');
    expect(screen.queryByRole('combobox', { name: 'Position' })).toBeNull();
  });

  it('leaves out the theme and playlist rows when there are none', () => {
    renderEditor('new');
    expect(screen.queryByText('Theme')).toBeNull();
    expect(screen.queryByText('Add to playlist')).toBeNull();
    expect(screen.getByText('Lines per slide')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Blank slides' })).toBeTruthy();
  });

  it('passes the lines per slide choice to the editor', () => {
    renderEditor('new');
    fireEvent.click(within(screen.getByRole('group', { name: 'Lines per slide' })).getByRole('button', { name: '3' }));
    expect(mocks.editor.handle.setLinesPerSlide).toHaveBeenCalledWith(3);
  });
});

describe('existing song', () => {
  beforeEach(() => setupProject({ existing: true, playlists: [{ id: 'pl-1', name: 'Sunday Service' }] }));

  it('opens from the song with Save on, and has no playlist row', () => {
    renderEditor('edit');
    expect(screen.getByRole('heading', { name: 'Edit lyric' })).toBeTruthy();
    expect(saveButton().hasAttribute('disabled')).toBe(false);
    expect(mocks.editor.props!.initialBlocks).toEqual([{ id: 's1', content: 'One\nTwo' }, { id: 's2', content: 'Three\nFour' }]);
    expect(screen.queryByText('Add to playlist')).toBeNull();
    expect(screen.queryByText('Position')).toBeNull();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Evening');
    expect(screen.getByRole('checkbox', { name: 'At the start' }).getAttribute('aria-checked')).toBe('true');
  });

  it('saves the kept ids, a new slide without an id and an emptied name as the present title', async () => {
    renderEditor('edit');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '' } });
    emit([{ id: 's2', content: 'Three\nFour' }, { id: 'fresh', content: 'Added' }, { id: 's1', content: 'One' }]);
    await act(async () => { fireEvent.click(saveButton()); });
    expect(mocks.saveLyric).toHaveBeenCalledWith({
      lyricId: 'lyric-1',
      title: 'Evening',
      themeId: null,
      blankSlideMode: 'start',
      slides: [{ id: 's2' }, { text: 'Added' }, { id: 's1', text: 'One', textElementId: 's1:text' }],
    });
  });

  it('closes when the song is deleted elsewhere', () => {
    const onClose = renderEditor('edit');
    expect(onClose).not.toHaveBeenCalled();
    cleanup();
    mocks.project = { ...mocks.project, lyricsById: new Map() };
    const closed = renderEditor('edit');
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

describe('saving', () => {
  it('locks the editor and fields while saving and cannot be closed', async () => {
    let finish!: () => void;
    mocks.saveLyric.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    const onClose = renderEditor('new');
    emit([{ id: 'b1', content: 'Hello' }]);
    await act(async () => { fireEvent.click(saveButton()); });

    expect(screen.getByTestId('doc-editor').getAttribute('data-disabled')).toBe('yes');
    expect((screen.getByLabelText('Name') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText('Saving lyrics…')).toBeTruthy();
    expect(saveButton().getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('button', { name: 'Cancel' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Close dialog' }).hasAttribute('disabled')).toBe(true);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await settle();
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();

    await act(async () => { finish(); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps everything, unlocks and shows the error banner when saving fails, until the next save', async () => {
    mocks.saveLyric.mockRejectedValueOnce(new Error('boom'));
    const onClose = renderEditor('new');
    emit([{ id: 'b1', content: 'Hello' }]);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Kept' } });
    await act(async () => { fireEvent.click(saveButton()); });

    const banner = screen.getByRole('alert');
    expect(within(banner).getByText('Could not save the lyrics')).toBeTruthy();
    expect(within(banner).getByText('Nothing is lost. Save again to retry.')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('doc-editor').getAttribute('data-disabled')).toBe('no');
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Kept');
    expect(saveButton().hasAttribute('disabled')).toBe(false);
    // Return tries again: saving had turned the focused control off.
    expect(document.activeElement).toBe(saveButton());

    await act(async () => { fireEvent.click(saveButton()); });
    expect(screen.queryByText('Could not save the lyrics')).toBeNull();
    expect(mocks.saveLyric).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('lets the banner be dismissed', async () => {
    mocks.saveLyric.mockRejectedValueOnce(new Error('boom'));
    renderEditor('new');
    emit([{ id: 'b1', content: 'Hello' }]);
    await act(async () => { fireEvent.click(saveButton()); });
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Could not save the lyrics')).toBeNull();
  });

  it('saves on Cmd+Return only when Save is on', async () => {
    renderEditor('new');
    const body = document.querySelector('[data-ui-region="lyric-editor-modal"]')!;
    fireEvent.keyDown(body, { key: 'Enter', metaKey: true });
    expect(mocks.saveLyric).not.toHaveBeenCalled();

    emit([{ id: 'b1', content: 'Hello' }]);
    await act(async () => { fireEvent.keyDown(body, { key: 'Enter', metaKey: true }); });
    expect(mocks.saveLyric).toHaveBeenCalledTimes(1);
  });
});

describe('closing', () => {
  it('closes without a question when nothing changed', async () => {
    const onClose = renderEditor('new');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('asks before discarding changes, and respects the answer', async () => {
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const onClose = renderEditor('new');
    emit([{ id: 'b1', content: 'Hello' }]);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    expect(mocks.confirm).toHaveBeenCalledWith({ title: 'Discard changes?', confirmLabel: 'Discard', tone: 'danger' });
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close dialog' })); });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.saveLyric).not.toHaveBeenCalled();
  });

  it('asks about a setting that changed on an existing song', async () => {
    setupProject({ existing: true });
    mocks.confirm.mockResolvedValue(false);
    renderEditor('edit');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    expect(mocks.confirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'At the end' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
  });
});

describe('opening it again', () => {
  function Openers() {
    const editor = useLyricEditor();
    return <><button onClick={editor.openNew}>Menu new</button><button onClick={editor.open}>Menu open</button></>;
  }

  it('keeps the open editor and what is typed in it', async () => {
    setupProject({ existing: true });
    render(<WorkbenchProvider><LyricEditorProvider><Openers /></LyricEditorProvider></WorkbenchProvider>);
    fireEvent.click(screen.getByText('Menu open'));
    await settle();
    emit([{ id: 's1', content: 'Changed' }]);
    fireEvent.click(screen.getByText('Menu new'));
    await settle();
    expect(screen.getByRole('heading', { name: 'Edit lyric' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'New lyric' })).toBeNull();
    expect(screen.getByText('1 slide, 1 blank')).toBeTruthy();
  });
});

describe('footer and preview', () => {
  const many = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `b${index + 1}`, content: `Line ${index + 1}` }));

  it('counts the slides and the blank ones apart', () => {
    renderEditor('new');
    emit([{ id: 'b1', content: 'One' }]);
    expect(screen.getByText('1 slide')).toBeTruthy();
    emit(many(14));
    expect(screen.getByText('14 slides')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'At the start' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'At the end' }));
    expect(screen.getByText('14 slides, 2 blank')).toBeTruthy();
  });

  it('shows a too-long badge that moves to the next long slide, round and round', () => {
    renderEditor('new');
    mocks.fit.mockImplementation((_element: unknown, payload: { text: string }) => (payload.text.startsWith('Long') ? { y: 0, height: 1 } : null));
    emit([{ id: 'b1', content: 'Long one' }, { id: 'b2', content: 'Short' }, { id: 'b3', content: 'Long two' }]);
    expect(mocks.editor.props!.tooLongIds).toEqual(new Set(['b1', 'b3']));
    const badge = screen.getByRole('button', { name: '2 too long' });

    setActive('b1');
    fireEvent.click(badge);
    expect(mocks.editor.handle.activateBlock).toHaveBeenLastCalledWith('b3');
    setActive('b3');
    fireEvent.click(badge);
    expect(mocks.editor.handle.activateBlock).toHaveBeenLastCalledWith('b1');
    setActive('b2');
    fireEvent.click(badge);
    expect(mocks.editor.handle.activateBlock).toHaveBeenLastCalledWith('b3');
  });

  it('shows no badge when every slide fits, and measures with the theme text box', () => {
    const themeElement = { ...textElement('t1:slide', ''), id: 't1:el', x: 100, y: 500, width: 1000, height: 160 };
    setupProject({ lyricThemes: [{ id: 't1', slideId: 't1:slide', name: 'Lower Third', width: 1920, height: 1080, elements: [themeElement] }] });
    renderEditor('new');
    emit([{ id: 'b1', content: 'Hello' }]);
    expect(screen.queryByText(/too long/)).toBeNull();
    mocks.fit.mockClear();
    return selectOption('Theme', 'Lower Third').then(() => {
      expect(mocks.fit.mock.calls.some(([measured]) => measured.y === 500 && measured.height === 160 && measured.width === 1000)).toBe(true);
    });
  });

  it('draws the text box over the preview only while the active slide is too long', () => {
    renderEditor('new');
    mocks.fit.mockImplementation((_element: unknown, payload: { text: string }) => (payload.text.startsWith('Long') ? { y: 0, height: 1 } : null));
    emit([{ id: 'b1', content: 'Long one' }, { id: 'b2', content: 'Short' }]);
    setActive('b1');
    expect(screen.getByTestId('lyric-editor-text-box')).toBeTruthy();
    setActive('b2');
    expect(screen.queryByTestId('lyric-editor-text-box')).toBeNull();
  });

  it('steps through the slides with Previous and Next, which stop at the ends', () => {
    renderEditor('new');
    emit(many(3));
    setActive('b1');
    expect(screen.getByText('Slide 1 of 3')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Previous slide' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Next slide' }));
    expect(mocks.editor.handle.activateBlock).toHaveBeenLastCalledWith('b2');
    setActive('b3');
    expect(screen.getByText('Slide 3 of 3')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next slide' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Previous slide' }));
    expect(mocks.editor.handle.activateBlock).toHaveBeenLastCalledWith('b2');
  });
});
