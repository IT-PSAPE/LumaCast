// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider, DropdownMenu } from '@lumacast/ui';
import { createLyricTextElement, type Lyric, type Slide } from '@lumacast/composition';
import type { AppSnapshot } from '@lumacast/protocol';
import { LYRIC_SAVE_CONFLICT_MESSAGE } from '@lumacast/protocol';
import { LyricEditorProvider, useLyricEditor } from '@renderer/features/items/lyric-editor';
import { CreateItemProvider, useCreateItem } from '@renderer/features/items/create-item';
import { LyricItemBlankSlidesMenu } from '@renderer/features/items/lyric-blank-slides-menu';

const fixture = vi.hoisted(() => ({
  snapshot: null as AppSnapshot | null,
  currentItem: null as Lyric | null,
  saveLyric: vi.fn(),
  createItem: vi.fn(),
  mutatePatch: vi.fn(async (action: () => Promise<unknown>) => action()),
  runOperation: vi.fn(async (_label: string, action: () => Promise<unknown>) => action()),
  setStatusText: vi.fn(),
  setLyricBlankSlides: vi.fn(),
}));
vi.mock('@renderer/contexts/app-context', () => ({
  useCast: () => ({
    snapshot: fixture.snapshot, mutatePatch: fixture.mutatePatch, runOperation: fixture.runOperation,
    setStatusText: fixture.setStatusText,
  }),
}));
vi.mock('@renderer/contexts/navigation-context', () => ({
  useNavigation: () => ({
    currentItem: fixture.currentItem,
    currentItemRef: fixture.currentItem ? { type: 'lyric', id: fixture.currentItem.id } : null,
    saveLyric: fixture.saveLyric, createItem: fixture.createItem,
  }),
  useNavigationActions: () => ({
    currentItem: fixture.currentItem,
    currentItemRef: fixture.currentItem ? { type: 'lyric', id: fixture.currentItem.id } : null,
    saveLyric: fixture.saveLyric, createItem: fixture.createItem,
  }),
}));
vi.mock('@renderer/runtime/cast-gateway', () => ({ castApi: { setLyricBlankSlides: fixture.setLyricBlankSlides } }));
vi.mock('@lumacast/canvas', async (importOriginal) => ({
  ...await importOriginal<typeof import('@lumacast/canvas')>(),
  fitTextElementToBody: (_element: unknown, payload: { text: string }) => payload.text.length > 10 ? { fontSize: 1 } : null,
}));
vi.mock('@renderer/features/items/scene-preview', () => ({
  ScenePreview: ({ scene }: { scene: unknown }) => <div data-testid="scene">{scene ? 'Scene' : 'Empty'}</div>,
}));

const song: Lyric = { id: 'song', title: 'Morning', themeId: null, blankSlideMode: 'both', order: 0, createdAt: '', updatedAt: 'v1' };
function slide(id: string, order: number): Slide {
  return {
    id, order, lyricId: song.id, presentationId: null, presentationThemeId: null, lyricThemeId: null,
    overlayThemeId: null, overlayId: null, stageId: null, kind: 'lyric', width: 1920, height: 1080,
    notes: '', backgroundSource: 'local', createdAt: '', updatedAt: '',
  };
}
function Controls() {
  const editor = useLyricEditor();
  const create = useCreateItem();
  return <div>
    <button onClick={editor.open}>Edit current</button>
    <button onClick={editor.openNew}>New lyric</button>
    <button onClick={() => create.open('presentation')}>New presentation</button>
    <button onClick={() => create.open('lyric')}>Create lyric</button>
  </div>;
}
function mount() {
  return render(<ConfirmProvider><LyricEditorProvider><CreateItemProvider><Controls /></CreateItemProvider></LyricEditorProvider></ConfirmProvider>);
}
async function choose(label: string, option: string) {
  fireEvent.keyDown(screen.getByRole('combobox', { name: label }), { key: 'ArrowDown' });
  const item = await screen.findByRole('option', { name: option });
  fireEvent.pointerDown(item);
  fireEvent.click(item);
}
beforeEach(() => {
  vi.clearAllMocks();
  fixture.saveLyric.mockReset();
  fixture.currentItem = song;
  fixture.snapshot = {
    presentations: [], lyrics: [song], slides: [slide('one', 0), slide('two', 1)],
    slideElements: [createLyricTextElement('one', 'First', ''), createLyricTextElement('two', 'Second', '')],
    mediaAssets: [], overlays: [], presentationThemes: [], lyricThemes: [], overlayThemes: [], stages: [],
    playlists: [{ id: 'list', name: 'Sunday', icon: null, order: 0, createdAt: '', updatedAt: '' }],
    playlistEntries: [
      { id: 'entry', playlistId: 'list', kind: 'item', reference: { type: 'lyric', itemId: 'song' }, presentationId: null, lyricId: 'song', order: 1, createdAt: '', updatedAt: '' },
      { id: 'row', playlistId: 'list', kind: 'separator', label: 'Opening', colorKey: null, order: 0, createdAt: '', updatedAt: '' },
    ],
    cues: [], automations: [], triggerBindings: [], slideTags: [], timers: [],
  };
  window.localStorage.clear();
});
afterEach(cleanup);

describe('lyric editor', () => {
  it('saves only on an exact shortcut and leaves find and replace Enter local', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'New lyric' }));
    const dialog = screen.getByRole('dialog', { name: 'New lyric' });
    const lyrics = within(dialog).getByRole('textbox', { name: 'Slide 1 lyrics' });
    fireEvent.change(lyrics, { target: { value: 'Morning light' } });
    for (const modifiers of [
      { ctrlKey: true, shiftKey: true },
      { ctrlKey: true, altKey: true },
      { ctrlKey: true, metaKey: true },
      { metaKey: true },
      { ctrlKey: true, isComposing: true },
      { ctrlKey: true, repeat: true },
    ]) fireEvent.keyDown(lyrics, { key: 'Enter', ...modifiers });
    expect(fixture.saveLyric).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Find and replace' }));
    const find = within(dialog).getByLabelText('Find');
    const replace = within(dialog).getByLabelText('Replace with');
    fireEvent.change(find, { target: { value: 'light' } });
    fireEvent.change(replace, { target: { value: 'sun' } });
    fireEvent.keyDown(find, { key: 'Enter' });
    fireEvent.keyDown(replace, { key: 'Enter' });
    expect((lyrics as HTMLTextAreaElement).value).toBe('Morning sun');
    expect(fixture.saveLyric).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(lyrics, { key: 'Enter', ctrlKey: true }); });
    expect(fixture.saveLyric).toHaveBeenCalledOnce();
  });

  it('creates only on save, validates text and carries settings and playlist position', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Create lyric' }));
    const dialog = screen.getByRole('dialog', { name: 'New lyric' });
    const save = within(dialog).getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Slide 1 lyrics' }), { target: { value: '   ' } });
    expect(save.disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Slide 1 lyrics' }), { target: { value: 'First line' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), { target: { value: '  New song  ' } });
    fireEvent.click(within(dialog).getByText('At the start'));
    fireEvent.click(within(dialog).getByText('At the end'));
    await choose('Add to playlist', 'Sunday');
    await choose('Position', 'Before separator "Opening"');
    expect(fixture.saveLyric).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(within(dialog).getByRole('textbox', { name: 'Slide 1 lyrics' }), { key: 'Enter', ctrlKey: true }); });
    expect(fixture.saveLyric).toHaveBeenCalledWith({
      title: 'New song', themeId: null, blankSlideMode: 'both', slides: [{ text: 'First line' }], playlistId: 'list', position: 0,
    });
    expect(screen.queryByRole('dialog', { name: 'New lyric' })).toBeNull();
  }, 20000);

  it('preserves edits on rejection and retries a failed save', async () => {
    fixture.saveLyric.mockRejectedValueOnce(new Error('Disk full')).mockResolvedValueOnce(undefined);
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Edit current' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit lyric' });
    expect(within(dialog).getByText('2 slides, 2 blank')).toBeTruthy();
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Slide 1 lyrics' }), { target: { value: 'First edited' } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save' })); });
    expect(fixture.saveLyric).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByText('Could not save the lyrics')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Dismiss' }));
    expect(within(dialog).queryByText('Could not save the lyrics')).toBeNull();
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save' })); });
    expect(fixture.saveLyric).toHaveBeenCalledTimes(2);
    expect(fixture.saveLyric.mock.calls[1][0]).toMatchObject({ lyricId: 'song', expectedRevision: expect.any(String), slides: [{ id: 'one', text: 'First edited' }, { id: 'two' }] });
  });

  it('requires confirmation before removing slides and keeps the editor open when declined', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Edit current' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit lyric' });
    fireEvent.click(within(dialog).getByRole('button', { name: '2' }));
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save' })); });
    const confirm = screen.getByRole('alertdialog', { name: 'Save changes to these slides?' });
    expect(within(confirm).getByText(/1 stored slide will be removed/)).toBeTruthy();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(fixture.saveLyric).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    const editing = await screen.findByRole('dialog', { name: 'Edit lyric' });
    await act(async () => { fireEvent.click(within(editing).getByRole('button', { name: 'Save' })); });
    await act(async () => { fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Save changes to these slides?' })).getByRole('button', { name: 'Save' })); });
    expect(fixture.saveLyric.mock.calls[0][0]).toMatchObject({ slides: [{ id: 'one' }] });
  });

  it('keeps conflicting edits available and prevents another save until reopening', async () => {
    fixture.saveLyric.mockRejectedValueOnce(new Error(LYRIC_SAVE_CONFLICT_MESSAGE));
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Edit current' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit lyric' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Slide 1 lyrics' }), { target: { value: 'Edited' } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save' })); });
    expect(within(dialog).getByText('Lyric changed elsewhere')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(dialog).getByRole('textbox', { name: 'Slide 1 lyrics' }) as HTMLTextAreaElement).value).toBe('Edited');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    const confirm = screen.getByRole('alertdialog', { name: 'Discard changes?' });
    await act(async () => { fireEvent.click(within(confirm).getByRole('button', { name: 'Discard' })); });
    expect(screen.queryByRole('dialog', { name: 'Edit lyric' })).toBeNull();
  });

  it('keeps the opening stable across external deletion and ignores repeated opening', () => {
    const view = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Edit current' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit lyric' });
    fixture.snapshot = { ...fixture.snapshot!, lyrics: [] };
    view.rerender(<ConfirmProvider><LyricEditorProvider><CreateItemProvider><Controls /></CreateItemProvider></LyricEditorProvider></ConfirmProvider>);
    expect(within(dialog).getByText('Lyric deleted elsewhere')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(dialog).getByRole('textbox', { name: 'Slide 2 lyrics' }) as HTMLTextAreaElement).value).toBe('Second');
  });

  it('protects rich text, preserves edits after declining discard, and saves after approval', async () => {
    const first = fixture.snapshot!.slideElements[0];
    fixture.snapshot!.slideElements[0] = { ...first, payload: { ...first.payload, format: 'rich' as const } };
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Edit current' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit lyric' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Next slide' }));
    expect(within(dialog).getByText('Slide 2 of 2')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Previous slide' }));
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Slide 1 lyrics' }), { target: { value: 'New text' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    const discard = await screen.findByRole('alertdialog', { name: 'Discard changes?' });
    fireEvent.click(within(discard).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Edit lyric' })).getByRole('button', { name: 'Save' }));
    const approval = await screen.findByRole('alertdialog', { name: 'Save changes to these slides?' });
    expect(within(approval).getByText(/1 slide will lose rich text formatting/)).toBeTruthy();
    await act(async () => { fireEvent.click(within(approval).getByRole('button', { name: 'Save' })); });
    expect(fixture.saveLyric.mock.calls[0][0].slides).toEqual([
      { id: 'one', text: 'New text', textElementId: first.id }, { id: 'two' },
    ]);
  }, 20000);

  it('keeps the existing editor when opening another and ignores edits without a lyric', () => {
    fixture.currentItem = null;
    mount();
    const newLyric = screen.getByRole('button', { name: 'New lyric' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit current' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(newLyric);
    const dialog = screen.getByRole('dialog', { name: 'New lyric' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Slide 1 lyrics' }), { target: { value: 'Draft' } });
    fireEvent.click(newLyric);
    expect((within(dialog).getByRole('textbox', { name: 'Slide 1 lyrics' }) as HTMLTextAreaElement).value).toBe('Draft');
  });

  it('cycles through overflowing slides and saves the chosen theme', async () => {
    fixture.snapshot!.lyricThemes = [{
      id: 'theme', slideId: 'theme-slide', name: 'Blue', width: 1920, height: 1080,
      elements: [createLyricTextElement('theme-slide', '', '')], order: 0, createdAt: '', updatedAt: '',
    }];
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Edit current' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit lyric' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Slide 1 lyrics' }), { target: { value: 'First very long line' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Slide 2 lyrics' }), { target: { value: 'Second very long line' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '2 too long' }));
    expect(within(dialog).getByText('Slide 2 of 2')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '2 too long' }));
    expect(within(dialog).getByText('Slide 1 of 2')).toBeTruthy();
    await choose('Theme', 'Blue');
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save' })); });
    expect(fixture.saveLyric.mock.calls[0][0]).toMatchObject({ themeId: 'theme' });
  }, 20000);

  it('opens and closes the presentation dialog from the create menu', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'New presentation' }));
    const dialog = screen.getByRole('dialog', { name: 'New presentation' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New presentation' })).toBeNull());
    expect(fixture.createItem).not.toHaveBeenCalled();
  });
});

it('updates the selected lyric’s blank slides and reports mutation failures', async () => {
  fixture.setLyricBlankSlides.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('Write failed'));
  render(<DropdownMenu trigger={<button>Blank options</button>}><LyricItemBlankSlidesMenu lyricId="song" /></DropdownMenu>);
  async function openOption(label: string) {
    fireEvent.click(screen.getByRole('button', { name: 'Blank options' }));
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'Blank slides' }), { key: 'ArrowRight' });
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: label }));
  }
  await openOption('At beginning');
  expect(fixture.setLyricBlankSlides).toHaveBeenCalledWith({ lyricId: 'song', mode: 'start' });
  await waitFor(() => expect(fixture.setStatusText).toHaveBeenCalledWith('Updated blank slides'));
  await openOption('At end');
  await waitFor(() => expect(fixture.setStatusText).toHaveBeenCalledWith('Write failed'));
}, 20000);
