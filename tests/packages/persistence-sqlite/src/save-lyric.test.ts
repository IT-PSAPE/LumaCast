import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Id } from '@lumacast/kernel';
import { DEFAULT_LYRIC_TEXT_BOX, resolveLinkedSlideElements } from '@lumacast/composition';
import type { PresentationTheme, SlideElement, TextElementPayload } from '@lumacast/composition';
import type { LyricSaveInput } from '@lumacast/protocol';
import { CastRepository } from '../../../../packages/persistence-sqlite/src/store';

let repo: CastRepository;
let tmpDir: string;

type RawDb = { prepare: (sql: string) => { all: (...args: unknown[]) => unknown[] } };
const rawDb = (): RawDb => (repo as unknown as { db: RawDb }).db;

function closeRepo(): void {
  (repo as unknown as { db: { close(): void } }).db.close();
}

function themeTextElement(id: Id, text: string, zIndex: number, extra: Partial<TextElementPayload> = {}): SlideElement {
  const now = new Date().toISOString();
  return {
    id,
    slideId: '',
    type: 'text',
    x: 100,
    y: 700,
    width: 1200,
    height: 200,
    rotation: 0,
    opacity: 1,
    zIndex,
    layer: 'content',
    payload: { text, fontFamily: 'Georgia', fontSize: 60, color: '#FFFFFF', alignment: 'center', weight: '400', ...extra },
    createdAt: now,
    updatedAt: now,
  };
}

function createLyricTheme(elements: SlideElement[]): PresentationTheme {
  const patch = repo.createTheme({ name: 'Lyric theme', themeType: 'lyric', width: 1920, height: 1080, background: { type: 'color', color: '#112233' }, elements });
  const theme = patch.upserts.lyricThemes?.[0];
  if (!theme) throw new Error('createTheme returned no theme');
  return theme;
}

/** The ids createTheme assigned, in theme order. */
function themeElementIds(theme: PresentationTheme): Id[] {
  return theme.elements.map((element) => element.id);
}

function save(overrides: Partial<LyricSaveInput> & Pick<LyricSaveInput, 'slides'>) {
  return repo.saveLyric({ title: 'Song', themeId: null, blankSlideMode: 'none', ...overrides });
}

function slidesOf(lyricId: Id) {
  return repo.getSnapshot().slides.filter((slide) => slide.lyricId === lyricId).sort((a, b) => a.order - b.order);
}

function elementsOf(slideId: Id): SlideElement[] {
  return repo.getSnapshot().slideElements.filter((element) => element.slideId === slideId);
}

function textsOf(lyricId: Id): string[] {
  return slidesOf(lyricId).map((slide) => {
    const text = elementsOf(slide.id).find((element) => element.type === 'text');
    return text ? (text.payload as TextElementPayload).text : '<none>';
  });
}

function failOnPrepare(match: string): () => void {
  const db = rawDb() as unknown as { prepare: (sql: string) => unknown };
  const original = db.prepare.bind(db);
  const spy = vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
    if (sql.includes(match)) throw new Error(`forced failure: ${match}`);
    return original(sql);
  });
  return () => spy.mockRestore();
}

describe('CastRepository.saveLyric', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumacast-save-lyric-'));
    repo = new CastRepository({ dbPath: path.join(tmpDir, 'lumacast.sqlite'), userDataPath: tmpDir, documentsPath: tmpDir, seed: false });
  });

  afterEach(() => {
    closeRepo();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('create', () => {
    it('creates a themed lyric with blank slides, theme text on slides and a playlist position', () => {
      const theme = createLyricTheme([themeTextElement('t-main', 'Theme lyric', 20), themeTextElement('t-credit', 'Credit line', 30)]);
      const playlistPatch = repo.createPlaylist('Sunday');
      const playlistId = playlistPatch.upserts.playlists![0]!.id;
      const first = repo.createItem({ type: 'lyric', title: 'Earlier', playlistId });
      const second = repo.createItem({ type: 'lyric', title: 'Later', playlistId });

      const result = save({ title: '  Amazing  ', themeId: theme.id, blankSlideMode: 'both', slides: [{ text: 'One' }, { text: 'Two' }], playlistId, position: 1 });

      const snapshot = repo.getSnapshot();
      const lyric = snapshot.lyrics.find((entry) => entry.id === result.itemId)!;
      expect(lyric).toMatchObject({ title: 'Amazing', themeId: theme.id, blankSlideMode: 'both' });
      expect(lyric.order).toBe(2);
      expect(result.patch.upserts.lyrics?.map((entry) => entry.id)).toEqual([result.itemId]);

      const slides = slidesOf(result.itemId);
      expect(slides.map((slide) => slide.order)).toEqual([0, 1]);
      expect(slides.every((slide) => slide.backgroundSource === 'theme' && slide.background?.type === 'color')).toBe(true);
      for (const [index, slide] of slides.entries()) {
        const elements = elementsOf(slide.id).sort((a, b) => a.zIndex - b.zIndex);
        expect(elements.map((element) => element.sourceThemeElementId)).toEqual(themeElementIds(theme));
        expect((elements[0]!.payload as TextElementPayload).text).toBe(index === 0 ? 'One' : 'Two');
        expect((elements[1]!.payload as TextElementPayload).text).toBe('Credit line');
      }

      const entries = snapshot.playlistEntries.filter((entry) => entry.playlistId === playlistId).sort((a, b) => a.order - b.order);
      expect(entries.map((entry) => ('lyricId' in entry ? entry.lyricId : null))).toEqual([first.itemId, result.itemId, second.itemId]);
      expect(result.patch.upserts.playlistEntries?.length).toBe(3);
      expect(result.patch.upserts.slides?.map((slide) => slide.id).sort()).toEqual(slides.map((slide) => slide.id).sort());
    });

    it('falls back to the default title and gives unthemed slides the default text box', () => {
      const { itemId } = save({ title: '   ', slides: [{ text: 'Line' }, { text: '' }] });
      expect(repo.getSnapshot().lyrics.find((entry) => entry.id === itemId)?.title).toBe('New Lyric');
      const slides = slidesOf(itemId);
      expect(slides.map((slide) => slide.backgroundSource)).toEqual(['local', 'local']);
      const box = DEFAULT_LYRIC_TEXT_BOX;
      for (const slide of slides) {
        const elements = elementsOf(slide.id);
        expect(elements).toHaveLength(1);
        const element = elements[0]!;
        expect(element).toMatchObject({ type: 'text', x: box.x, y: box.y, width: box.width, height: box.height, zIndex: 20, layer: 'content', rotation: 0, opacity: 1 });
        expect(element.payload).toMatchObject({ fontFamily: box.fontFamily, fontSize: box.fontSize, weight: box.fontWeight, lineHeight: box.lineHeight });
      }
      expect(textsOf(itemId)).toEqual(['Line', '']);
    });

    it('adds the default text only for non-empty text when the theme has no text element', () => {
      const now = new Date().toISOString();
      const shape: SlideElement = { id: 't-shape', slideId: '', type: 'shape', x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1, zIndex: 1, layer: 'background', payload: { shape: 'rect', fillColor: '#FF0000' } as unknown as SlideElement['payload'], createdAt: now, updatedAt: now };
      const theme = createLyricTheme([shape]);
      const { itemId } = save({ themeId: theme.id, slides: [{ text: 'Words' }, { text: '' }] });
      const [withText, empty] = slidesOf(itemId);
      expect(elementsOf(withText!.id).map((element) => element.type).sort()).toEqual(['shape', 'text']);
      expect(elementsOf(empty!.id).map((element) => element.type)).toEqual(['shape']);
    });

    it('rejects an unknown theme, playlist or slide id and writes nothing', () => {
      const before = repo.getSnapshot();
      expect(() => save({ themeId: 'missing', slides: [{ text: 'a' }] })).toThrow(/Theme not found/);
      expect(() => save({ playlistId: 'missing', slides: [{ text: 'a' }] })).toThrow(/Playlist not found/);
      expect(() => save({ slides: [{ id: 'ghost', text: 'a' }] })).toThrow(/does not belong/);
      expect(repo.getSnapshot()).toEqual(before);
    });
  });

  describe('update', () => {
    function seedSong(count = 3) {
      const { itemId } = save({ title: 'Song', slides: Array.from({ length: count }, (_, index) => ({ text: `Line ${index + 1}` })) });
      return { lyricId: itemId, ids: slidesOf(itemId).map((slide) => slide.id) };
    }

    it('keeps, edits, adds, removes and reorders slides in one save', () => {
      const { lyricId, ids } = seedSong(4);
      const [a, b, c, d] = ids as [Id, Id, Id, Id];
      repo.updateSlideNotes({ slideId: c, notes: 'keep my notes' });
      const keptElementId = elementsOf(c)[0]!.id;

      const result = save({
        lyricId,
        title: 'Renamed',
        blankSlideMode: 'end',
        slides: [{ id: c, text: 'Line 3' }, { text: 'Brand new' }, { id: a, text: 'Line 1 edited' }, { id: d, text: 'Line 4' }],
      });

      const slides = slidesOf(lyricId);
      expect(slides).toHaveLength(4);
      expect(slides.map((slide) => slide.order)).toEqual([0, 1, 2, 3]);
      expect(slides[0]!.id).toBe(c);
      expect(slides[2]!.id).toBe(a);
      expect(slides[3]!.id).toBe(d);
      expect(slides.map((slide) => slide.id)).not.toContain(b);
      expect(slides[0]!.notes).toBe('keep my notes');
      expect(elementsOf(c)[0]!.id).toBe(keptElementId);
      expect(textsOf(lyricId)).toEqual(['Line 3', 'Brand new', 'Line 1 edited', 'Line 4']);
      expect(repo.getSnapshot().lyrics.find((lyric) => lyric.id === lyricId)).toMatchObject({ title: 'Renamed', blankSlideMode: 'end' });
      expect(elementsOf(b)).toEqual([]);

      expect(result.itemId).toBe(lyricId);
      expect(result.patch.deletes.slides).toEqual([b]);
      expect(result.patch.deletes.slideElements?.length).toBe(1);
      const upsertSlideIds = result.patch.upserts.slides!.map((slide) => slide.id);
      expect(upsertSlideIds).toEqual(expect.arrayContaining([slides[1]!.id, a, c]));
      expect(upsertSlideIds).not.toContain(b);
    });

    it('rejects ids that are foreign or repeated without writing anything', () => {
      const { lyricId, ids } = seedSong(2);
      const other = seedSong(1);
      const before = repo.getSnapshot();
      expect(() => save({ lyricId, slides: [{ id: other.ids[0]!, text: 'x' }] })).toThrow(/does not belong/);
      expect(() => save({ lyricId, slides: [{ id: ids[0]!, text: 'x' }, { id: ids[0]!, text: 'y' }] })).toThrow(/more than once/);
      expect(() => save({ lyricId: 'missing', slides: [{ text: 'x' }] })).toThrow(/Lyric not found/);
      expect(repo.getSnapshot()).toEqual(before);
    });

    it('writes nothing to elements when nothing changed', () => {
      const { lyricId, ids } = seedSong(3);
      const rows = () => rawDb().prepare('SELECT * FROM slide_elements ORDER BY id').all();
      const before = rows();
      const result = save({ lyricId, slides: ids.map((id, index) => ({ id, text: `Line ${index + 1}` })) });
      expect(rows()).toEqual(before);
      expect(result.patch.upserts.slideElements).toBeUndefined();
      expect(result.patch.deletes.slideElements).toBeUndefined();
      expect(result.patch.upserts.slides).toBeUndefined();
    });

    it('preserves rich payloads and inherited text on a metadata-only save', () => {
      const theme = createLyricTheme([themeTextElement('main', 'Default', 20)]);
      const { itemId: lyricId } = save({ themeId: theme.id, slides: [{ text: '  Rich lyric  \n' }] });
      const slide = slidesOf(lyricId)[0]!;
      const element = elementsOf(slide.id)[0]!;
      const richBody = [{ indent: 0, runs: [{ text: '  Rich lyric  \n', weight: 700 }] }];
      repo.updateElement({ id: element.id, payload: { ...(element.payload as TextElementPayload), format: 'rich', richBody } as unknown as TextElementPayload });
      const inherited = themeTextElement('new', 'Inherited lyric', 10);
      const updatedTheme = repo.updateTheme({ id: theme.id, themeType: 'lyric', elements: [inherited, ...theme.elements] }).upserts.lyricThemes![0]!;
      const firstThemeElement = updatedTheme.elements.find((entry) => (entry.payload as TextElementPayload).text === 'Inherited lyric')!;
      const rows = () => rawDb().prepare('SELECT * FROM slide_elements WHERE slide_id = ? ORDER BY id').all(slide.id);
      const before = rows();

      const result = save({ lyricId, title: 'Renamed', themeId: theme.id, blankSlideMode: 'both', slides: [{ id: slide.id }] });

      expect(rows()).toEqual(before);
      expect(result.patch.upserts.slideElements).toBeUndefined();
      expect((elementsOf(slide.id)[0]!.payload as TextElementPayload)).toMatchObject({ text: '  Rich lyric  \n', format: 'rich', richBody });
      const derivedId = `${slide.id}::theme::${firstThemeElement.id}`;
      save({ lyricId, themeId: theme.id, slides: [{ id: slide.id, text: 'Edited inherited', textElementId: derivedId }] });
      expect(elementsOf(slide.id).find((entry) => entry.id === derivedId)).toMatchObject({ sourceThemeElementId: firstThemeElement.id, payload: { text: 'Edited inherited' } });
      expect(elementsOf(slide.id).find((entry) => entry.id === element.id)!.payload).toMatchObject({ format: 'rich', richBody });
    });

    it('rejects a stale or foreign resolved text identity without changing the lyric', () => {
      const { lyricId, ids } = seedSong(2);
      const foreign = elementsOf(ids[1]!)[0]!.id;
      const before = repo.getSnapshot();
      expect(() => save({ lyricId, title: 'Changed', slides: [
        { id: ids[0]!, text: 'Wrong', textElementId: foreign }, { id: ids[1]! },
      ] })).toThrow(/text element not found/);
      expect(repo.getSnapshot()).toEqual(before);
    });

    it('preserves authored rich text when the theme changes or has no text box', () => {
      const { lyricId, ids } = seedSong(1);
      const element = elementsOf(ids[0]!)[0]!;
      const richBody = [{ indent: 0, runs: [{ text: '  Rich lyric  ', weight: 700 }] }];
      repo.updateElement({ id: element.id, payload: { ...(element.payload as TextElementPayload), text: '  Rich lyric  ', format: 'rich', richBody } as unknown as TextElementPayload });
      const theme = createLyricTheme([themeTextElement('main', 'Default', 20)]);
      save({ lyricId, themeId: theme.id, slides: [{ id: ids[0]! }] });
      expect(elementsOf(ids[0]!)[0]!.payload).toMatchObject({ text: '  Rich lyric  ', format: 'rich', richBody });

      const shapeTheme = createLyricTheme([]);
      save({ lyricId, themeId: shapeTheme.id, slides: [{ id: ids[0]! }] });
      expect(elementsOf(ids[0]!).find((entry) => entry.type === 'text')!.payload).toMatchObject({ text: '  Rich lyric  ', format: 'rich', richBody });
    });

    it('keeps implicit plain lyric text plain when the new theme has rich text', () => {
      const { lyricId, ids } = seedSong(1);
      const theme = createLyricTheme([themeTextElement('main', 'Theme text', 10, {
        format: 'rich', richBody: [{ indent: 0, runs: [{ text: 'Theme text', weight: 700 }] }],
      })]);

      save({ lyricId, themeId: theme.id, slides: [{ id: ids[0]! }] });

      const resolved = resolveLinkedSlideElements(theme, ids[0]!, elementsOf(ids[0]!));
      expect(resolved[0]!.payload).toMatchObject({ text: 'Line 1', format: 'plain' });
    });

    it.each([1, 0])('preserves unmatched authored text when switching to a theme with %i text boxes', (count) => {
      const original = createLyricTheme([
        themeTextElement('main', 'Default', 10),
        themeTextElement('credit', 'Credit', 20),
        themeTextElement('inherited', 'Inherited default', 30),
      ]);
      const { itemId: lyricId } = save({ themeId: original.id, slides: [{ text: 'Lyric' }] });
      const slideId = slidesOf(lyricId)[0]!.id;
      const elements = elementsOf(slideId).sort((a, b) => a.zIndex - b.zIndex);
      const credit = elements[1]!;
      const richBody = [{ indent: 0, runs: [{ text: 'Credit', weight: 700 }] }];
      repo.updateElement({ id: credit.id, payload: { ...(credit.payload as TextElementPayload), format: 'rich', richBody } });
      repo.deleteElement(elements[2]!.id);
      const replacement = createLyricTheme(count ? [themeTextElement('replacement', 'Default', 10)] : []);

      save({ lyricId, themeId: replacement.id, slides: [{ id: slideId }] });

      const after = elementsOf(slideId).filter((element) => element.type === 'text').sort((a, b) => a.zIndex - b.zIndex);
      expect(after).toHaveLength(2);
      expect(after[0]!.payload).toMatchObject({ text: 'Lyric' });
      expect(after[1]).toMatchObject({ id: credit.id, sourceThemeElementId: null, themeOverrideKeys: null });
      expect(after[1]!.payload).toMatchObject({ text: 'Credit', format: 'rich', richBody });

      save({ lyricId, themeId: replacement.id, slides: [{ id: slideId, text: 'Edited lyric' }] });
      expect(elementsOf(slideId).find((element) => element.id === credit.id)!.payload).toMatchObject({ text: 'Credit', format: 'rich', richBody });
      expect(elementsOf(slideId).find((element) => (element.payload as TextElementPayload).text === 'Edited lyric')).toBeDefined();
    });

    it('edits the originally resolved text when detaching changes the element order', () => {
      const credit = { ...themeTextElement('credit', 'Credit', 10), layer: 'media' as const };
      const theme = createLyricTheme([themeTextElement('main', 'Default', 20), credit]);
      const { itemId: lyricId } = save({ themeId: theme.id, slides: [{ text: 'Lyric' }] });
      const slideId = slidesOf(lyricId)[0]!.id;
      const main = elementsOf(slideId).find((entry) => (entry.payload as TextElementPayload).text === 'Lyric')!;

      save({ lyricId, themeId: null, slides: [{ id: slideId, text: 'Edited lyric' }] });

      expect(elementsOf(slideId).find((entry) => entry.id === main.id)!.payload).toMatchObject({ text: 'Edited lyric' });
      expect(elementsOf(slideId).find((entry) => entry.id !== main.id)!.payload).toMatchObject({ text: 'Credit' });
    });

    it('adds the default text element to a kept slide that has none, only for non-empty text', () => {
      const { lyricId, ids } = seedSong(2);
      repo.deleteElementsBatch(ids.flatMap((id) => elementsOf(id).map((element) => element.id)));
      save({ lyricId, slides: [{ id: ids[0]!, text: 'Back again' }, { id: ids[1]!, text: '' }] });
      expect(elementsOf(ids[0]!)).toHaveLength(1);
      expect((elementsOf(ids[0]!)[0]!.payload as TextElementPayload).text).toBe('Back again');
      expect(elementsOf(ids[1]!)).toHaveLength(0);
    });

    it('lets plain text win over rich content and skips equal text', () => {
      const { lyricId, ids } = seedSong(1);
      const element = elementsOf(ids[0]!)[0]!;
      repo.updateElement({
        id: element.id,
        payload: { ...(element.payload as TextElementPayload), text: 'Rich', format: 'rich', richBody: [{ indent: 0, runs: [{ text: 'Rich' }] }] } as unknown as TextElementPayload,
      });
      const stored = elementsOf(ids[0]!)[0]!;
      expect((stored.payload as TextElementPayload).format).toBe('rich');

      save({ lyricId, slides: [{ id: ids[0]!, text: 'Rich' }] });
      expect((elementsOf(ids[0]!)[0]!.payload as TextElementPayload).format).toBe('rich');

      save({ lyricId, slides: [{ id: ids[0]!, text: 'Plain now' }] });
      const payload = elementsOf(ids[0]!)[0]!.payload as TextElementPayload;
      expect(payload.text).toBe('Plain now');
      expect(payload.format).toBe('plain');
      expect(payload.richBody).toBeUndefined();
    });

    it('stores a derived theme text element under its deterministic id and keeps override keys', () => {
      const theme = createLyricTheme([themeTextElement('t-main', 'Theme lyric', 20)]);
      const [mainId] = themeElementIds(theme) as [Id];
      const { itemId: lyricId } = save({ themeId: theme.id, slides: [{ text: 'Before' }, { text: 'Other' }] });
      const [first, second] = slidesOf(lyricId);
      const stored = elementsOf(first!.id)[0]!;
      repo.updateElement({ id: stored.id, themeOverrideKeys: ['fontSize'] });
      repo.deleteElement(elementsOf(second!.id)[0]!.id);

      save({ lyricId, themeId: theme.id, slides: [{ id: first!.id, text: 'After' }, { id: second!.id, text: 'Derived' }] });

      const firstElements = elementsOf(first!.id);
      expect(firstElements).toHaveLength(1);
      expect(firstElements[0]).toMatchObject({ id: stored.id, themeOverrideKeys: ['fontSize'] });
      expect((firstElements[0]!.payload as TextElementPayload).text).toBe('After');

      const secondElements = elementsOf(second!.id);
      expect(secondElements).toHaveLength(1);
      expect(secondElements[0]).toMatchObject({ id: `${second!.id}::theme::${mainId}`, sourceThemeElementId: mainId });
      expect((secondElements[0]!.payload as TextElementPayload).text).toBe('Derived');
    });

    it('applies a new theme in the same save and keeps the saved text', () => {
      const theme = createLyricTheme([themeTextElement('t-main', 'Theme lyric', 20), themeTextElement('t-credit', 'Credit', 30)]);
      const { lyricId, ids } = seedSong(3);
      const oldElementIds = ids.flatMap((id) => elementsOf(id).map((element) => element.id));

      const result = save({ lyricId, themeId: theme.id, slides: [{ id: ids[0]!, text: 'Line 1' }, { id: ids[2]!, text: 'Third edited' }, { text: 'Added' }] });

      expect(repo.getSnapshot().lyrics.find((lyric) => lyric.id === lyricId)?.themeId).toBe(theme.id);
      const slides = slidesOf(lyricId);
      expect(slides.every((slide) => slide.backgroundSource === 'theme')).toBe(true);
      expect(slides.map((slide) => elementsOf(slide.id).length)).toEqual([2, 2, 2]);
      expect(textsOf(lyricId)).toEqual(['Line 1', 'Third edited', 'Added']);
      for (const slide of slides) {
        expect(elementsOf(slide.id).map((element) => element.sourceThemeElementId).sort()).toEqual([...themeElementIds(theme)].sort());
      }
      // The old rows of kept slides are reported deleted, the new ones upserted, and no id is in both.
      const deleted = new Set(result.patch.deletes.slideElements);
      const upserted = new Set(result.patch.upserts.slideElements!.map((element) => element.id));
      expect([...deleted].filter((id) => upserted.has(id))).toEqual([]);
      expect(oldElementIds.every((id) => deleted.has(id))).toBe(true);
      expect(upserted.size).toBe(6);
    });

    it('leaves the link and overrides alone when the theme is unchanged', () => {
      const theme = createLyricTheme([themeTextElement('t-main', 'Theme lyric', 20)]);
      const { itemId: lyricId } = save({ themeId: theme.id, slides: [{ text: 'One' }] });
      const [slide] = slidesOf(lyricId);
      const element = elementsOf(slide!.id)[0]!;
      repo.updateElement({ id: element.id, themeOverrideKeys: ['fontSize'], payload: { ...(element.payload as TextElementPayload), fontSize: 99 } });
      const result = save({ lyricId, themeId: theme.id, slides: [{ id: slide!.id, text: 'One edited' }] });
      expect(elementsOf(slide!.id)[0]).toMatchObject({ id: element.id, themeOverrideKeys: ['fontSize'] });
      expect(result.patch.deletes.slideElements).toBeUndefined();
    });

    it('detaches the theme and keeps the saved text on materialized elements', () => {
      const theme = createLyricTheme([themeTextElement('t-main', 'Theme lyric', 20)]);
      const { itemId: lyricId } = save({ themeId: theme.id, slides: [{ text: 'One' }, { text: 'Two' }] });
      const ids = slidesOf(lyricId).map((slide) => slide.id);

      save({ lyricId, themeId: null, slides: [{ id: ids[0]!, text: 'One edited' }, { id: ids[1]!, text: 'Two' }, { text: 'Three' }] });

      expect(repo.getSnapshot().lyrics.find((lyric) => lyric.id === lyricId)?.themeId).toBeNull();
      const slides = slidesOf(lyricId);
      expect(slides.map((slide) => slide.backgroundSource)).toEqual(['local', 'local', 'local']);
      expect(textsOf(lyricId)).toEqual(['One edited', 'Two', 'Three']);
      for (const slide of slides) {
        for (const element of elementsOf(slide.id)) expect(element.sourceThemeElementId ?? null).toBeNull();
      }
      expect(elementsOf(slides[2]!.id)[0]!.width).toBe(DEFAULT_LYRIC_TEXT_BOX.width);
    });
  });

  describe('atomicity', () => {
    function seedThemedSong() {
      const theme = createLyricTheme([themeTextElement('t-main', 'Theme lyric', 20)]);
      const other = createLyricTheme([themeTextElement('t-other', 'Other', 20)]);
      const playlistId = repo.createPlaylist('Set').upserts.playlists![0]!.id;
      const { itemId: lyricId } = save({ themeId: theme.id, slides: [{ text: 'One' }, { text: 'Two' }, { text: 'Three' }] });
      return { lyricId, otherThemeId: other.id, playlistId, ids: slidesOf(lyricId).map((slide) => slide.id) };
    }

    it('rolls back an update that fails at the very end, after every write', () => {
      const { lyricId, otherThemeId, ids } = seedThemedSong();
      const before = repo.getSnapshot();
      const restore = failOnPrepare('FROM lyrics WHERE id IN');
      try {
        expect(() => save({ lyricId, title: 'Changed', themeId: otherThemeId, blankSlideMode: 'both', slides: [{ id: ids[2]!, text: 'Three!' }, { text: 'New' }, { id: ids[0]!, text: 'One!' }] })).toThrow(/forced failure/);
      } finally {
        restore();
      }
      expect(repo.getSnapshot()).toEqual(before);
    });

    it('rolls back a create that fails at the very end', () => {
      const { playlistId } = seedThemedSong();
      const before = repo.getSnapshot();
      const restore = failOnPrepare('FROM lyrics WHERE id IN');
      try {
        expect(() => save({ title: 'Fresh', slides: [{ text: 'a' }, { text: 'b' }], playlistId })).toThrow(/forced failure/);
      } finally {
        restore();
      }
      expect(repo.getSnapshot()).toEqual(before);
    });

    it('rolls back when a text write fails partway', () => {
      const { lyricId, ids } = seedThemedSong();
      const before = repo.getSnapshot();
      const restore = failOnPrepare('UPDATE slide_elements SET payload_json');
      try {
        expect(() => save({ lyricId, slides: [{ id: ids[0]!, text: 'One' }, { id: ids[1]!, text: 'edited' }] })).toThrow(/forced failure/);
      } finally {
        restore();
      }
      expect(repo.getSnapshot()).toEqual(before);
    });

    it('rolls back an update whose theme does not exist', () => {
      const { lyricId, ids } = seedThemedSong();
      const before = repo.getSnapshot();
      expect(() => save({ lyricId, themeId: 'missing', slides: [{ id: ids[0]!, text: 'x' }] })).toThrow(/Theme not found/);
      expect(repo.getSnapshot()).toEqual(before);
    });
  });

  describe('large lyrics', () => {
    it('creates and rewrites a 100 slide song quickly', () => {
      const theme = createLyricTheme([themeTextElement('t-main', 'Theme lyric', 20)]);
      const slides = Array.from({ length: 100 }, (_, index) => ({ text: `Verse ${index}` }));
      const started = performance.now();
      const { itemId } = save({ themeId: theme.id, slides });
      const stored = slidesOf(itemId);
      expect(stored).toHaveLength(100);
      const reversed = [...stored].reverse().map((slide, index) => ({ id: slide.id, text: index % 2 === 0 ? `Changed ${index}` : `Verse ${99 - index}` }));
      const result = save({ lyricId: itemId, themeId: null, slides: reversed });
      const elapsed = performance.now() - started;

      expect(slidesOf(itemId)).toHaveLength(100);
      expect(slidesOf(itemId).map((slide) => slide.id)).toEqual(reversed.map((slide) => slide.id));
      expect(textsOf(itemId)[0]).toBe('Changed 0');
      expect(result.patch.upserts.slides?.length).toBe(100);
      expect(elapsed).toBeLessThan(5000);
    });
  });
});
