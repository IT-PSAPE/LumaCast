import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { asTypedSlideElement, resolveLinkedSlideElements, type SlideElement } from '@lumacast/composition';
import { createTestRepository } from '@lumacast/persistence-sqlite';
import { validateBundleManifest } from '@lumacast/protocol';
import { readDeckBundleArchive, writeDeckBundleArchive } from '../../../apps/cast/main/deck-bundle-archive';

function project() {
  const handle = createTestRepository({ seed: false });
  onTestFinished(() => {
    handle.close();
    handle.cleanup();
  });
  return { repo: handle.repository, root: handle.paths.root };
}

const workspace = { includeAllThemes: true, includeOverlays: true, includeStages: true };
const color = { type: 'color', color: '#00FF00' } as const;
const gradient = {
  type: 'gradient' as const,
  gradient: {
    kind: 'linear' as const, angle: 45,
    stops: [{ color: '#FFFFFF', position: 0 }, { color: '#000000', position: 100 }],
  },
};

function nestedImages(...sources: string[]): SlideElement {
  const base = {
    slideId: 'original-slide', x: 1, y: 2, width: 300, height: 200,
    rotation: 0, opacity: 1, zIndex: 1, layer: 'content' as const,
    createdAt: '2026-01-01', updatedAt: '2026-01-01',
  };
  const images: SlideElement[] = sources.map((src, index) => ({
    ...base, id: `original-child-${index}`, type: 'image', payload: { src, fit: 'contain' },
  }));
  const group: SlideElement = { ...base, id: 'original-group', type: 'group', payload: { children: images } };
  return { ...base, id: 'original-parent', type: 'group', payload: { children: [group] } };
}

function children(element: SlideElement) {
  const group = asTypedSlideElement(element);
  if (group.type !== 'group') throw new Error('Expected group');
  return group.payload.children;
}

function caption(id: string, text: string): SlideElement {
  return {
    ...nestedImages(), id, type: 'text',
    payload: { text, fontFamily: 'Arial', fontSize: 18, color: '#000000', alignment: 'left' },
  };
}

function appearance(elements: SlideElement[]): unknown[] {
  return elements.map(({ type, payload, x, y }) => ({
    type, x, y, payload: 'children' in payload ? { ...payload, children: appearance(payload.children) } : payload,
  }));
}

describe('Cast deck media', () => {
  it.each(['presentation', 'lyric'] as const)('round-trips only the resolved %s content after an unsynced theme edit', (type) => {
    const { repo: source } = project();
    const { repo: target } = project();
    const themes = type === 'presentation' ? 'presentationThemes' : 'lyricThemes';
    const group = { ...nestedImages('old-one.png', 'old-two.png'), zIndex: 3 };
    const theme = source.createTheme({
      themeType: type, name: 'Main', elements: [caption('removed', 'Removed'), { ...caption('title', 'Title'), zIndex: 2 }, group],
    }).upserts[themes]![0];
    const { itemId } = source.createItem({ type, title: 'Opening', themeId: theme.id });
    const original = source.getSnapshot();
    const slideId = original.slides[0].id;
    const [removed, title, themeGroup] = theme.elements;
    const linkedTitle = original.slideElements.find((element) => element.sourceThemeElementId === title.id)!;
    const linkedGroup = original.slideElements.find((element) => element.sourceThemeElementId === themeGroup.id)!;
    source.updateElement({
      id: linkedTitle.id, x: 72, themeOverrideKeys: ['x'], payload: caption('title', 'Authored').payload,
    });
    source.createElement({ ...caption('local', 'Local'), slideId });
    children(children(linkedGroup)[0]).push(caption('local-child', 'Nested local'));
    source.updateElement({ id: linkedGroup.id, payload: linkedGroup.payload });
    const inner = children(children(themeGroup)[0]);
    inner.splice(0, 2, caption(inner[1].id, 'Changed type'));
    source.updateTheme({
      themeType: type, id: theme.id,
      elements: [{ ...title, x: 96, y: 84 }, themeGroup, { ...caption('new', 'Added'), zIndex: 4 }],
    });

    const before = source.getSnapshot();
    expect(before.slideElements.some((element) => element.sourceThemeElementId === removed.id)).toBe(true);
    const expected = resolveLinkedSlideElements(before[themes][0], slideId, before.slideElements);
    const manifest = source.exportBundle([itemId]);
    const after = target.finalizeImportBundle(manifest, []);
    const actual = resolveLinkedSlideElements(after[themes][0], after.slides[0].id, after.slideElements);
    expect(appearance(actual)).toEqual(appearance(expected));
    expect(appearance(manifest.items[0].slides[0].elements)).toEqual(appearance(expected));
    expect(manifest.mediaReferences).toEqual([]);
    expect(after.slideElements).toHaveLength(expected.length);
    expect(after.slideElements.find((element) => element.sourceThemeElementId === after[themes][0].elements[0].id))
      .toMatchObject({ x: 72, y: 84, themeOverrideKeys: ['x'], payload: { text: 'Authored' } });
  });

  it('keeps geometry and pinned sources when removing broken media after a theme image changes', async () => {
    const { repo: source, root } = project();
    const { repo: target } = project();
    const old = path.join(root, 'old.png');
    const current = path.join(root, 'current.png');
    const pinned = path.join(root, 'pinned.png');
    const broken = path.join(root, 'broken.png');
    await writeFile(current, 'fixture');
    await writeFile(pinned, 'fixture');
    const image: SlideElement = { ...nestedImages(), type: 'image', payload: { src: old } };
    const theme = source.createTheme({
      themeType: 'presentation', name: 'Main', elements: [image],
    }).upserts.presentationThemes![0];
    const { itemId } = source.createItem({ type: 'presentation', title: 'Opening', themeId: theme.id });
    source.createSlide({ presentationId: itemId });
    const [first, second] = source.getSnapshot().slideElements;
    source.updateElement({ id: first.id, x: 72, themeOverrideKeys: ['x'] });
    source.updateElement({ id: second.id, payload: { src: pinned }, themeOverrideKeys: ['src'] });
    source.createElement({ ...image, slideId: first.slideId, payload: { src: broken } });
    source.updateTheme({
      themeType: 'presentation', id: theme.id, elements: [{ ...theme.elements[0], x: 96, payload: { src: current } }],
    });
    expect(source.getSnapshot().slideElements.find((row) => row.id === first.id)?.payload).toEqual({ src: old });

    const manifest = source.exportBundle([itemId]);
    expect(manifest.mediaReferences.map((ref) => ref.source)).toEqual([broken, current, pinned]);
    const review = target.inspectImportBundle(manifest);
    expect(review.brokenReferences.map((ref) => ref.source)).toEqual([broken]);
    const result = target.finalizeImportBundle(manifest, review.brokenReferences.map((ref) => ({
      source: ref.source, action: 'remove',
    })));
    const sourceThemeElementId = result.presentationThemes[0].elements[0].id;
    expect(result.slideElements).toMatchObject([
      { sourceThemeElementId, x: 72, themeOverrideKeys: ['x'], payload: { src: current } },
      { sourceThemeElementId, x: 96, themeOverrideKeys: ['src'], payload: { src: pinned } },
    ]);
  });

  it('ignores hidden media from an older export before inspection and preserves legacy local differences', () => {
    const { repo, root } = project();
    const theme = repo.createTheme({
      themeType: 'presentation', name: 'Main',
      elements: [caption('title', 'Title'), { ...nestedImages(path.join(root, 'missing.png')), zIndex: 2 }],
    }).upserts.presentationThemes![0];
    const { itemId } = repo.createItem({ type: 'presentation', title: 'Opening', themeId: theme.id });
    const legacy = repo.exportBundle([itemId]);
    legacy.themes[0].elements.pop();
    const title = legacy.items[0].slides[0].elements[0];
    delete title.themeOverrideKeys;
    title.x = 93;
    const { repo: target } = project();
    expect(target.inspectImportBundle(legacy)).toMatchObject({ mediaReferences: [], brokenReferences: [] });
    const after = target.finalizeImportBundle(legacy, []);
    expect(after.slideElements).toMatchObject([{ x: 93, themeOverrideKeys: ['x'] }]);
    expect(legacy.items[0].slides[0].elements).toHaveLength(2);
  });

  it('round-trips workspace backgrounds, remapping local media ids and nested theme links', async () => {
    const { repo: source, root } = project();
    const { repo: target } = project();
    const src = path.join(root, 'backdrop.png');
    await writeFile(src, 'fixture');
    const asset = { name: 'Backdrop', src, type: 'image' as const };
    const oldId = source.createMediaAsset(asset).upserts.mediaAssets![0].id;
    const newId = target.createMediaAsset(asset).upserts.mediaAssets![0].id;
    const image = { type: 'image', src, mediaAssetId: oldId, fit: 'fill' } as const;
    const video = { type: 'video', src: 'https://example.test/loop.mp4', mediaAssetId: oldId, fit: 'contain' } as const;
    const theme = source.createTheme({
      themeType: 'presentation', name: 'Title', background: image, elements: [nestedImages(src)],
    }).upserts.presentationThemes![0];
    const { itemId } = source.createItem({ type: 'presentation', title: 'Opening' });
    source.applyThemeToItem(theme.id, { type: 'presentation', id: itemId });
    source.createTheme({ themeType: 'lyric', name: 'Hymn', background: color });
    source.createTheme({ themeType: 'overlay', name: 'Lower third', background: gradient });
    const overlay = source.createOverlay({ name: 'Logo' }).upserts.overlays![0];
    const stage = source.createStage({ name: 'Confidence' }).upserts.stages![0];
    source.updateSlideBackground({ slideId: overlay.slideId, background: image });
    source.updateSlideBackground({ slideId: stage.slideId, background: video });

    const file = path.join(root, 'workspace.cst');
    await writeDeckBundleArchive(file, source.exportBundle([itemId], workspace));
    const bundle = await readDeckBundleArchive(file);
    expect(bundle.mediaReferences).toEqual(expect.arrayContaining([
      { source: src, elementTypes: ['image'], occurrenceCount: 5 },
      { source: video.src, elementTypes: ['video'], occurrenceCount: 1 },
    ]));
    expect(target.inspectImportBundle(bundle).brokenReferences).toEqual([]);
    const snapshot = target.finalizeImportBundle(bundle, []);
    const importedTheme = snapshot.presentationThemes[0];
    const slide = snapshot.slides.find((entry) => entry.presentationId === snapshot.presentations[0].id)!;
    const mappedImage = { ...image, mediaAssetId: newId };
    expect(snapshot.presentations[0].themeId).toBe(importedTheme.id);
    expect(slide).toMatchObject({ background: mappedImage, backgroundSource: 'theme' });
    expect(importedTheme.background).toEqual(mappedImage);
    expect(snapshot.lyricThemes[0].background).toEqual(color);
    expect(snapshot.overlayThemes[0].background).toEqual(gradient);
    expect(snapshot.overlays[0].background).toEqual(mappedImage);
    expect(snapshot.stages[0].background).toEqual({ ...video, mediaAssetId: null });

    const group = snapshot.slideElements.find((element) => element.slideId === slide.id)!;
    const themeChild = children(children(importedTheme.elements[0])[0])[0];
    const slideChild = children(children(group)[0])[0];
    expect(themeChild).toMatchObject({ slideId: importedTheme.slideId, sourceThemeElementId: null });
    expect(themeChild.id).not.toBe('original-child-0');
    expect(slideChild).toMatchObject({ slideId: slide.id, sourceThemeElementId: themeChild.id, payload: { src } });
    expect(slideChild.id).not.toBe(children(children(bundle.items[0].slides[0].elements[0])[0])[0].id);
  });

  it.each(['image', 'video'] as const)('relinks legacy %s element asset IDs so later source replacements persist', async (type) => {
    const { repo: source, root } = project();
    const { repo: target } = project();
    const missing = path.join(root, 'missing');
    const existing = path.join(root, 'existing');
    const unmatched = path.join(root, 'unmatched');
    const replacementPath = path.join(root, 'replacement');
    const finalPath = path.join(root, 'final');
    for (const file of [existing, unmatched, replacementPath, finalPath]) await writeFile(file, 'fixture');
    const foreignId = source.createMediaAsset({ type, src: missing, name: 'Original' }).upserts.mediaAssets![0].id;
    const existingId = target.createMediaAsset({ type, src: existing, name: 'Existing' }).upserts.mediaAssets![0].id;
    target.createMediaAsset({ type: type === 'image' ? 'video' : 'image', src: unmatched, name: 'Wrong kind' });
    function legacyElement(id: string, src: string): SlideElement {
      const payload = { src, mediaAssetId: foreignId, ...(type === 'video' ? { autoplay: true, loop: false } : {}) };
      return { ...nestedImages(), type, id, payload };
    }
    const { itemId, patch } = source.createItem({ type: 'presentation', title: 'Opening' });
    source.createElement({ ...legacyElement('direct', missing), slideId: patch.upserts.slides![0].id });
    const group = nestedImages();
    children(children(group)[0]).push(
      legacyElement('broken', missing), legacyElement('existing', existing), legacyElement('unmatched', unmatched),
    );
    source.createOverlay({ name: 'Logo', elements: [group] });
    const file = path.join(root, 'legacy.cst');
    await writeDeckBundleArchive(file, source.exportBundle([itemId], { includeOverlays: true }));
    const manifest = await readDeckBundleArchive(file);
    const imported = target.finalizeImportBundle(manifest, [{ source: missing, action: 'replace', replacementPath }]);
    const asset = imported.mediaAssets.find((row) => row.type === type && row.id !== existingId)!;
    target.updateMediaAssetSrc(asset.id, finalPath);
    const persisted = target.getSnapshot();
    const expected = { src: finalPath, mediaAssetId: asset.id };
    expect(persisted.slideElements.find((row) => row.type === type)?.payload).toMatchObject(expected);
    expect(children(children(persisted.overlays[0].elements[0])[0])).toMatchObject([
      { payload: expected },
      { payload: { src: existing, mediaAssetId: existingId } },
      { payload: { src: unmatched, mediaAssetId: null } },
    ]);
    expect(imported.slideElements.find((row) => row.type === type)?.payload).toMatchObject({
      src: asset.src, mediaAssetId: asset.id,
    });
  });

  it('inspects actual uses and applies replace, remove and leave to backgrounds and nested images', async () => {
    const { repo: source, root } = project();
    const { repo: target } = project();
    const missing = path.join(root, 'missing.png');
    const childOnly = path.join(root, 'child.png');
    const backgroundOnly = path.join(root, 'backdrop.mp4');
    const leave = path.join(root, 'leave.png');
    const image = { type: 'image', src: missing, mediaAssetId: 'foreign', fit: 'cover' } as const;
    const { itemId, patch } = source.createItem({ type: 'presentation', title: 'Opening' });
    source.updateSlideBackground({ slideId: patch.upserts.slides![0].id, background: image });
    source.createTheme({ themeType: 'presentation', name: 'Title', background: image });
    source.createTheme({ themeType: 'lyric', name: 'Hymn', background: { ...image, src: leave } });
    const overlay = source.createOverlay({
      name: 'Logo', elements: [nestedImages(childOnly, missing)],
    }).upserts.overlays![0];
    source.updateSlideBackground({ slideId: overlay.slideId, background: image });
    const stage = source.createStage({ name: 'Confidence', elements: [nestedImages(missing)] }).upserts.stages![0];
    source.updateSlideBackground({
      slideId: stage.slideId, background: { ...image, type: 'video', src: backgroundOnly },
    });

    const manifest = source.exportBundle([itemId], workspace);
    manifest.mediaReferences = []; // Older bundles may omit references from their summary.
    const original = structuredClone(manifest);
    const inspection = target.inspectImportBundle(manifest);
    expect(inspection.mediaReferenceCount).toBe(4);
    expect(inspection.brokenReferences).toHaveLength(4);
    expect(inspection.brokenReferences).toContainEqual({
      source: missing, elementTypes: ['image'], occurrenceCount: 5,
      itemTitles: ['Opening'], themeNames: ['Title'], overlayNames: ['Logo'], stageNames: ['Confidence'],
    });
    expect(inspection.brokenReferences).toContainEqual(expect.objectContaining({
      source: backgroundOnly, elementTypes: ['video'], occurrenceCount: 1, stageNames: ['Confidence'],
    }));
    expect(() => target.finalizeImportBundle(manifest, [])).toThrow('Missing import decision');
    expect(target.getSnapshot().presentations).toEqual([]);

    // The picker validates content. A misleading extension must not change
    // the kind of the replacement or break the background's library link.
    const replacementPath = path.join(root, 'new image.mp4');
    await writeFile(replacementPath, 'fixture');
    const snapshot = target.finalizeImportBundle(manifest, [
      { source: missing, action: 'replace', replacementPath },
      { source: backgroundOnly, action: 'remove' },
      { source: childOnly, action: 'remove' },
      { source: leave, action: 'leave' },
    ]);
    expect(manifest).toEqual(original);
    expect(snapshot.mediaAssets).toHaveLength(1);
    const replacement = snapshot.mediaAssets[0];
    expect(replacement).toMatchObject({ type: 'image', src: `cast-media://${encodeURIComponent(replacementPath)}` });
    const mapped = { ...image, src: replacement.src, mediaAssetId: replacement.id };
    expect(snapshot.slides.find((slide) => slide.presentationId)?.background).toEqual(mapped);
    expect(snapshot.presentationThemes[0].background).toEqual(mapped);
    expect(snapshot.overlays[0].background).toEqual(mapped);
    expect(snapshot.lyricThemes[0].background).toEqual({ ...image, src: leave, mediaAssetId: null });
    expect(snapshot.stages[0].background).toBeNull();
    for (const owner of [snapshot.overlays[0], snapshot.stages[0]]) {
      const images = children(children(owner.elements[0])[0]);
      expect(images).toMatchObject([
        { slideId: owner.slideId, payload: { src: replacement.src, fit: 'contain' } },
      ]);
      expect(images[0].payload).not.toHaveProperty('mediaAssetId');
    }
  });

  it('exports the current inherited background after theme edits while preserving local slide overrides', () => {
    const { repo, root } = project();
    const { itemId, patch } = repo.createItem({ type: 'presentation', title: 'Opening' });
    const localSlide = patch.upserts.slides![0];
    repo.createSlide({ presentationId: itemId });
    const theme = repo.createTheme({
      themeType: 'presentation', name: 'Title', elements: [],
      background: { type: 'image', src: path.join(root, 'old.png'), mediaAssetId: null, fit: 'cover' },
    }).upserts.presentationThemes![0];
    repo.applyThemeToItem(theme.id, { type: 'presentation', id: itemId });
    repo.updateSlideBackground({ slideId: localSlide.id, background: color });
    repo.updateTheme({ id: theme.id, themeType: 'presentation', background: null });
    const manifest = repo.exportBundle([itemId]);
    expect(manifest.themes[0]).not.toHaveProperty('background');
    expect(manifest.mediaReferences).toEqual([]);
    expect(manifest.items[0].slides).toMatchObject([
      { background: color, backgroundSource: 'local' }, { background: null, backgroundSource: 'theme' },
    ]);
  });

  it('removes groups emptied by a drop while retaining non-media siblings', () => {
    const { repo, root } = project();
    const missing = path.join(root, 'unavailable.png');
    const sibling = caption('caption', 'Caption');
    repo.createOverlay({ name: 'Logo', elements: [nestedImages(missing), sibling] });
    const manifest = repo.exportBundle([], { includeOverlays: true });
    const result = repo.finalizeImportBundle(manifest, [{ source: missing, action: 'remove' }]);
    expect(result.overlays[0].elements).toHaveLength(2);
    expect(result.overlays[1].elements).toMatchObject([{ type: 'text', payload: { text: 'Caption' } }]);
  });

  it.each([1, 2, 3])('opens v%i bundles without container backgrounds and keeps the slide copy visible', (version) => {
    const { repo } = project();
    const theme = { id: 'theme', name: 'Main', width: 1280, height: 720, order: 0, elements: [] };
    const manifest = validateBundleManifest({
      format: 'cast-deck-bundle', version, exportedAt: '2026-01-01', mediaReferences: [],
      themes: [version === 1 ? { ...theme, kind: 'slides' } : { ...theme, themeType: 'presentation' }],
      items: [{
        id: 'item', type: 'presentation', title: 'Opening', themeId: theme.id, order: 0,
        slides: [{ id: 'slide', width: 1280, height: 720, order: 0, notes: '', elements: [], background: color, backgroundSource: 'theme' }],
      }],
    });
    const snapshot = repo.finalizeImportBundle(manifest, []);
    expect(snapshot.presentationThemes[0].background).toBeNull();
    expect(snapshot.slides.find((slide) => slide.presentationId)).toMatchObject({ background: color, backgroundSource: 'local' });
  });

  it('rejects invalid container backgrounds before any import writes', () => {
    const { repo } = project();
    repo.createTheme({ themeType: 'presentation', name: 'Main' });
    repo.createOverlay({ name: 'Logo' });
    repo.createStage({ name: 'Confidence' });
    for (const key of ['themes', 'overlays', 'stages'] as const) {
      const manifest = repo.exportBundle([], workspace);
      Object.assign(manifest[key]![0], { background: { type: 'image', src: 'image.png', fit: 'invalid' } });
      expect(() => repo.finalizeImportBundle(manifest, [])).toThrow(`${key}[0].background.fit`);
    }
    expect(repo.getSnapshot().presentationThemes).toHaveLength(1);
  });
});
