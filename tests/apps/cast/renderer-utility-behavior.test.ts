// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaAsset, PlaylistRow, SlideElement } from '@lumacast/composition';
import { alignElementDraft } from '../../../apps/cast/renderer/utils/align-element-draft';
import { createId } from '../../../apps/cast/renderer/utils/create-id';
import { hasGeometryChange, sameElementState } from '../../../apps/cast/renderer/utils/element-context-utils';
import { filterByText } from '../../../apps/cast/renderer/utils/filter-by-text';
import { hasItemDragData, readItemDragData, writeItemDragData } from '../../../apps/cast/renderer/utils/item-drag';
import { getLabelColors } from '../../../apps/cast/renderer/utils/label-colors';
import { commonLinesPerSlide, countLines, groupLyricVerses, normalizeLineBreaks, parseLyricVerses, regroupLyricBlocks, splitLyricInTwo } from '../../../apps/cast/renderer/utils/lyric-lines';
import { buildMediaAssetsBySource, buildMediaProxyBySource, collectMediaSourcesFromOverlay, collectMediaSourcesFromSlide, collectMediaSourcesFromStage, mediaKeysOf } from '../../../apps/cast/renderer/utils/media-residency';
import { migrateLegacyRecastStorage, migrateLegacyStreamStorage, removeOrphanedLegacyStorage } from '../../../apps/cast/renderer/utils/migrate-legacy-storage';
import { findCreatedId, findFirstPlaylistRowByItemRef, findPlaylistRowById, itemRefsEqual, nextItemRow, resolveCurrentItemRef, resolveCurrentPlaylistItemRef, resolveCurrentPlaylistRowId, resolvePinnedLyricItemRef } from '../../../apps/cast/renderer/utils/navigation-context-utils';
import { castMediaSrc, compactText, detectMediaFileType, filterMediaFiles, getOverlayDefaults, getSlideVisualState, isMediaFileCandidate, parseNumber, slideTextDetails, sortElements, sortSlides } from '../../../apps/cast/renderer/utils/slides';
import { collectionSignature, moveStagedItem, slideElementsSignature } from '../../../apps/cast/renderer/utils/staged-editor-utils';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

const media = (id: string, thumbnailSrc?: string): MediaAsset => ({
  id, name: id, src: `media:${id}`, type: 'image', width: null, height: null,
  duration: null, codec: null, order: 0, createdAt: '1', updatedAt: '1', thumbnailSrc,
});
const element = (type: string, payload: unknown, extra = {}): SlideElement => ({
  id: type, type, payload, x: 4, y: 5, width: 20, height: 10, rotation: 0,
  opacity: 1, zIndex: 0, layer: 'content', ...extra,
} as SlideElement);

describe('renderer document utilities', () => {
  it('aligns inside the scene and clamps oversized elements to its origin', () => {
    const draft = { x: 4, y: 5, width: 20, height: 10, rotation: 0, opacity: 1, zIndex: 2 };
    expect(alignElementDraft(draft, 100, 80, 'left').x).toBe(0);
    expect(alignElementDraft(draft, 100, 80, 'center').x).toBe(40);
    expect(alignElementDraft(draft, 100, 80, 'right').x).toBe(80);
    expect(alignElementDraft(draft, 100, 80, 'top').y).toBe(0);
    expect(alignElementDraft(draft, 100, 80, 'middle').y).toBe(35);
    expect(alignElementDraft(draft, 100, 80, 'bottom').y).toBe(70);
    expect(alignElementDraft(draft, 5, 5, 'right').x).toBe(0);
    expect(alignElementDraft(draft, 5, 5, 'bottom').y).toBe(0);
    const original = element('text', { text: 'Hello' }, draft);
    expect(hasGeometryChange(original, draft)).toBe(false);
    expect(hasGeometryChange(original, { ...draft, opacity: 0.5 })).toBe(true);
    expect(sameElementState(original, { ...original, id: 'another' })).toBe(true);
    expect(sameElementState(original, { ...original, payload: { text: 'Changed' } } as SlideElement)).toBe(false);
    expect(sameElementState(original, { ...original, layer: 'media' })).toBe(false);
  });

  it('sorts copies by layer and order, and extracts visible slide text', () => {
    const title = element('text', { text: '  First line \n\n Second line \n Third ' });
    const background = element('image', { src: 'a' }, { layer: 'background', zIndex: 10 });
    const foreground = element('text', { text: 'other' }, { zIndex: 3 });
    const input = [foreground, title, background];
    expect(sortElements(input)).toEqual([background, title, foreground]);
    expect(input).toEqual([foreground, title, background]);
    const slides = [{ order: 2 }, { order: 1 }] as Parameters<typeof sortSlides>[0];
    expect(sortSlides(slides).map((s) => s.order)).toEqual([1, 2]);
    expect(slideTextDetails([background, title])).toMatchObject({ textElement: title, primaryLine: 'First line', secondaryLine: 'Second line Third' });
    expect(slideTextDetails([background])).toMatchObject({ textElement: null, primaryLine: 'No text content' });
    expect(slideTextDetails([element('text', { text: '  ' })]).primaryLine).toBe('No text content');
    expect(getSlideVisualState(1, 1, 1, [])).toBe('live');
    expect(getSlideVisualState(1, 0, 1, [])).toBe('selected');
    expect(getSlideVisualState(1, 0, 2, [])).toBe('warning');
    expect(getSlideVisualState(1, 0, 2, [title])).toBe('queued');
    expect(compactText('  A\n B  ', 3)).toBe('A B');
    expect(compactText('Hello world', 6)).toBe('Hello…');
  });

  it('recognizes mixed media drops including ambiguous containers', () => {
    const image = new File(['x'], 'photo.PNG', { type: 'image/png' });
    const container = new File(['x'], 'recording.mp4');
    const audio = new File(['x'], 'recording.ogg');
    const unknown = new File(['x'], 'notes.txt');
    expect(detectMediaFileType(image)).toBe('image');
    expect(detectMediaFileType(audio)).toBe('audio');
    expect(detectMediaFileType(new File(['x'], 'video', { type: 'video/webm' }))).toBe('video');
    expect(detectMediaFileType(new File(['x'], 'audio', { type: 'audio/wav' }))).toBe('audio');
    expect(detectMediaFileType(new File(['x'], 'PHOTO.JPG'))).toBe('image');
    expect(detectMediaFileType(new File(['x'], 'song.mp3'))).toBe('audio');
    expect(detectMediaFileType(new File(['x'], 'movie.mov'))).toBe('video');
    expect(detectMediaFileType(unknown)).toBeNull();
    expect(isMediaFileCandidate(container, 'audio')).toBe(true);
    expect(isMediaFileCandidate(container, 'video')).toBe(true);
    expect(isMediaFileCandidate(new File(['x'], 'no-extension', { type: 'application/ogg' }), 'video')).toBe(true);
    expect(filterMediaFiles([image, container, audio, unknown], 'audio')).toEqual([container, audio]);
    expect(castMediaSrc('/My files/a#b.png')).toBe('cast-media://%2FMy%20files%2Fa%23b.png');
    expect(parseNumber('12.5', 0)).toBe(12.5);
    expect(parseNumber('invalid', 7)).toBe(7);
    expect(getOverlayDefaults({ animationKind: 'dissolve', durationMs: 0, autoClearDurationMs: 0 })).toMatchObject({
      animation: { durationMs: 0, autoClearDurationMs: 0 },
    });
  });

  it('filters labels, stages reorder operations, and preserves unchanged collections', () => {
    const entries = [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }, { id: 'c', name: 'Gamma' }];
    expect(filterByText(entries, '  ALP ', (x) => [x.name])).toEqual([entries[0]]);
    expect(filterByText(entries, '  ', (x) => [x.name])).toBe(entries);
    expect(moveStagedItem(entries, 'a', 99)).toEqual([entries[1], entries[2], entries[0]]);
    expect(moveStagedItem(entries, 'c', -1)).toEqual([entries[2], entries[0], entries[1]]);
    expect(moveStagedItem(entries, 'missing', 0)).toBe(entries);
    expect(moveStagedItem(entries, 'a', 0)).toBe(entries);
    expect(collectionSignature(entries, (x) => x.id)).toBe('["a","b","c"]');
    expect(slideElementsSignature([])).toBe('[]');
    expect(getLabelColors(null)).toBeNull();
    expect(getLabelColors('unknown')).toBeNull();
    expect(getLabelColors('red', 0.5)).toEqual({ backgroundColor: 'rgba(220, 38, 38, 0.5)', color: 'color-mix(in srgb, var(--text-color-primary) 88%, #dc2626)' });
  });

  it('collects nested media once and uses only assets with generated previews', () => {
    const image = element('image', { src: 'image:a' });
    const video = element('video', { src: 'video:b' });
    const group = element('group', { children: [image, element('group', { children: [video, image] })] });
    const background = { type: 'image', src: 'image:background' } as NonNullable<Parameters<typeof collectMediaSourcesFromSlide>[0]>['background'];
    const sources = collectMediaSourcesFromSlide({ background }, [group, element('text', { text: 'x' }), element('image', {})]);
    expect(sources).toEqual([
      { mediaKey: 'image:background', kind: 'image' }, { mediaKey: 'image:a', kind: 'image' }, { mediaKey: 'video:b', kind: 'video' },
    ]);
    expect(mediaKeysOf(sources)).toEqual(['image:background', 'image:a', 'video:b']);
    expect(collectMediaSourcesFromStage(null)).toEqual([]);
    expect(collectMediaSourcesFromOverlay(null)).toEqual([]);
    expect(collectMediaSourcesFromStage({ background, elements: [video] })).toHaveLength(2);
    expect(collectMediaSourcesFromOverlay({ background: null, elements: [image] })).toHaveLength(1);
    const assets = [media('a', 'thumb:a'), media('b')];
    expect([...buildMediaProxyBySource(assets)]).toEqual([['media:a', 'thumb:a']]);
    expect(buildMediaAssetsBySource(assets).get('media:b')).toBe(assets[1]);
  });

  it('round trips typed drag data and ignores malformed or unrelated drops', () => {
    const values = new Map<string, string>();
    const transfer = {
      effectAllowed: 'none',
      get types() { return [...values.keys()]; },
      setData: (key: string, value: string) => values.set(key, value),
      getData: (key: string) => values.get(key) ?? '',
    } as unknown as DataTransfer;
    expect(hasItemDragData(transfer)).toBe(false);
    expect(readItemDragData(transfer)).toBeNull();
    writeItemDragData(transfer, { type: 'lyric', id: 'song' });
    expect(transfer.effectAllowed).toBe('copy');
    expect(transfer.getData('text/plain')).toBe('song');
    expect(hasItemDragData(transfer)).toBe(true);
    expect(readItemDragData(transfer)).toEqual({ type: 'lyric', id: 'song' });
    values.set('application/x-lumacast-item', '{');
    expect(readItemDragData(transfer)).toBeNull();
    values.set('application/x-lumacast-item', '{"itemType":"unknown","itemId":"song"}');
    expect(readItemDragData(transfer)).toBeNull();
    values.set('application/x-lumacast-item', '{"itemType":"lyric","itemId":""}');
    expect(readItemDragData(transfer)).toBeNull();
  });

  it('migrates preferences without overwriting newer values and removes only orphan keys', () => {
    localStorage.setItem('recast.grid', '4');
    localStorage.setItem('recast.theme', 'dark');
    localStorage.setItem('lumacast.theme', 'light');
    localStorage.setItem('lumacast.bin.activeCollection.deck', 'old');
    localStorage.setItem('lumacast.library-panel-view.v1', 'old');
    localStorage.setItem('lumacast.other', 'keep');
    migrateLegacyRecastStorage();
    removeOrphanedLegacyStorage();
    expect(localStorage.getItem('lumacast.grid')).toBe('4');
    expect(localStorage.getItem('lumacast.theme')).toBe('light');
    expect(localStorage.getItem('recast.theme')).toBeNull();
    expect(localStorage.getItem('lumacast.bin.activeCollection.deck')).toBeNull();
    expect(localStorage.getItem('lumacast.library-panel-view.v1')).toBeNull();
    expect(localStorage.getItem('lumacast.other')).toBe('keep');
    migrateLegacyRecastStorage();
    removeOrphanedLegacyStorage();
    expect(localStorage.length).toBe(3);
  });

  it('carries Stream settings over from an earlier Luma prefix without touching other keys', () => {
    localStorage.setItem('lumaearlier.mixer-layout', 'vertical');
    localStorage.setItem('lumaearlier.channels', '["zoom"]');
    localStorage.setItem('lumacast.stream.channels', '["youtube"]');
    localStorage.setItem('lumacast.channels', 'keep');
    localStorage.setItem('lumaearlier.unrelated', 'keep');
    migrateLegacyStreamStorage();
    migrateLegacyStreamStorage();
    expect(localStorage.getItem('lumacast.stream.mixer-layout')).toBe('vertical');
    expect(localStorage.getItem('lumacast.stream.channels')).toBe('["youtube"]');
    expect(localStorage.getItem('lumaearlier.mixer-layout')).toBeNull();
    expect(localStorage.getItem('lumaearlier.channels')).toBeNull();
    expect(localStorage.getItem('lumacast.channels')).toBe('keep');
    expect(localStorage.getItem('lumaearlier.unrelated')).toBe('keep');
  });

  it('normalizes, groups and splits lyrics without crossing verse or picture boundaries', () => {
    expect(normalizeLineBreaks('a\r\nb\rc\u2028d\u2029e')).toBe('a\nb\nc\nd\ne');
    expect(countLines('a\nb')).toBe(2);
    const verses = parseLyricVerses(' \n One \r\n Two\n\n\n Three\n Four\n Five\n');
    expect(verses).toEqual([['One', 'Two'], ['Three', 'Four', 'Five']]);
    expect(groupLyricVerses(verses, 2)).toEqual([
      { content: 'One\nTwo' }, { content: 'Three\nFour', startsVerse: true }, { content: 'Five' },
    ]);
    let id = 0;
    expect(regroupLyricBlocks([
      { id: 'a', content: '1\n2\n3\n4\n5' },
      { id: 'picture', content: '' },
      { id: 'b', content: '6', startsVerse: true },
      { id: 'c', content: '7' },
    ], 2, () => `new-${++id}`)).toEqual([
      { id: 'a', content: '1\n2' }, { id: 'new-1', content: '3\n4' }, { id: 'new-2', content: '5' },
      { id: 'picture', content: '' }, { id: 'b', content: '6\n7', startsVerse: true },
    ]);
    expect(splitLyricInTwo('one\ntwo\nthree')).toEqual(['one\ntwo', 'three']);
    expect(splitLyricInTwo('one two three four')).toEqual(['one two', 'three four']);
    expect(splitLyricInTwo('one')).toBeNull();
    expect(commonLinesPerSlide(['', 'a', 'a\nb', 'a', 'a\nb'])).toBe(2);
    expect(commonLinesPerSlide([])).toBe(2);
    expect(parseLyricVerses('Only verse')).toEqual([['Only verse']]);
  });

  it('resolves duplicate playlist references by row identity and pins browsed lyrics', () => {
    const ref = { type: 'lyric', id: 'song' } as const;
    const row = (id: string): PlaylistRow => ({
      id, kind: 'item', playlistId: 'p', reference: { type: 'lyric', itemId: 'song' },
      lyricId: 'song', presentationId: null, order: 0, createdAt: '', updatedAt: '',
    });
    const rows: PlaylistRow[] = [row('first'), {
      id: 'divider', kind: 'separator', playlistId: 'p', label: 'Next', colorKey: null, order: 1, createdAt: '', updatedAt: '',
    }, row('second')];
    expect(itemRefsEqual(null, null)).toBe(true);
    expect(itemRefsEqual(ref, { type: 'presentation', id: 'song' })).toBe(false);
    expect(findPlaylistRowById(rows, 'divider')).toBeNull();
    expect(findPlaylistRowById(rows, null)).toBeNull();
    expect(findFirstPlaylistRowByItemRef(rows, null)).toBeNull();
    expect(findFirstPlaylistRowByItemRef(rows, ref)?.rowId).toBe('first');
    expect(resolveCurrentPlaylistRowId('second', rows, ref)).toBe('second');
    expect(resolveCurrentPlaylistRowId('missing', rows, ref)).toBe('first');
    expect(resolveCurrentPlaylistRowId('second', rows, { type: 'presentation', id: 'other' })).toBeNull();
    expect(nextItemRow(rows, null)?.rowId).toBe('first');
    expect(nextItemRow(rows, 'first')?.rowId).toBe('second');
    expect(nextItemRow(rows, 'second')).toBeNull();
    expect(nextItemRow(rows, 'missing')).toBeNull();
    expect(nextItemRow([], null)).toBeNull();
    expect(resolveCurrentItemRef(ref, () => false)).toBeNull();
    expect(resolveCurrentItemRef(ref, () => true)).toBe(ref);
    expect(resolveCurrentItemRef(null, () => true)).toBeNull();
    expect(resolveCurrentPlaylistItemRef(null, rows)).toBeNull();
    expect(resolveCurrentPlaylistItemRef(ref, rows)).toBe(ref);
    expect(resolveCurrentPlaylistItemRef(ref, [])).toBeNull();
    expect(resolvePinnedLyricItemRef(ref, [], () => true)).toBe(ref);
    expect(resolvePinnedLyricItemRef(ref, [], () => false)).toBeNull();
    expect(findCreatedId(new Set(['a']), ['a', 'b'])).toBe('b');
    expect(findCreatedId(new Set(['a']), ['a'])).toBeNull();
  });

  it('creates UUIDs with the correct version and variant even without randomUUID', () => {
    expect(createId()).toMatch(/^[0-9a-f-]{36}$/i);
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => bytes.fill(255) });
    expect(createId()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
  });
});
