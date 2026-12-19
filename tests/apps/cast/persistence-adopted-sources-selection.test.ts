import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { cloneElementsWithNewIds, resolveLinkedSlideElements, type SlideElement } from '@lumacast/composition';
import { CastRepository } from '@lumacast/persistence-sqlite';
import { visitBundleMedia } from '@lumacast/protocol';
import { PersistenceHostDispatcher } from '../../../apps/cast/main/persistence/persistence-host-dispatcher';
import type { PersistenceHostEvent, PersistenceMethodName } from '../../../apps/cast/main/persistence/persistence-protocol';
import { newSlideMediaElement } from '../../../apps/cast/renderer/contexts/element/element-factory';
import { buildSnapshotDiff } from '../../../apps/cast/renderer/contexts/element/element-history-utils';

const noChoices = { decisions: [], connections: [] };

it.each(['image', 'video'] as const)('keeps %s asset identity across adoption, replacement, copying and bundle import', async (type) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cast-selected-asset-'));
  const file = (name: string) => {
    const target = path.join(directory, type === 'video' ? name.replace('.png', '.mp4') : name);
    fs.writeFileSync(target, name);
    return target;
  };
  const original = file('shared.png');
  const copied = file('copy.png');
  const replacement = file('replacement.png');
  const finalFirst = file('first.png');
  const finalSibling = file('sibling.png');
  const options = { dbPath: ':memory:', userDataPath: directory, documentsPath: directory, seed: false };
  const repo = new CastRepository(options);
  const target = new CastRepository(options);
  const errors: PersistenceHostEvent[] = [];
  const host = new PersistenceHostDispatcher({
    createRepository: () => ({ repository: repo, close: () => repo.close() }),
    emit: (event) => { if (event.type === 'error' || event.type === 'fatal') errors.push(event); },
  });
  host.accept({ type: 'initialize', options });
  let requestId = 0;
  const send = (method: PersistenceMethodName, ...args: unknown[]) =>
    host.accept({ type: 'call', requestId: ++requestId, method, args: structuredClone(args) });
  const idle = async () => {
    await host.whenIdle();
    expect(errors).toEqual([]);
  };

  try {
    await idle();
    const create = (name: string) => repo.createMediaAsset({ name, type, src: original }).upserts.mediaAssets![0]!;
    const first = create('First');
    const sibling = create('Sibling');
    create('Another sibling');
    const item = repo.createItem({ type: 'presentation', title: 'Slide' });
    const slideId = item.patch.upserts.slides![0]!.id;
    // These drafts use the real renderer factory and staged-editor serializer.
    const oldFirst = newSlideMediaElement(slideId, first, 10, 20);
    send('updateMediaAssetSrc', first.id, copied, { expectedSrc: original, preserveMetadata: true });
    send('updateMediaAssetSrc', first.id, replacement);
    await idle();
    expect(repo.getMediaAsset(sibling.id)?.src).toBe(original);

    const selected = newSlideMediaElement(slideId, repo.getMediaAsset(sibling.id)!, 30, 40);
    const createElement = (element: typeof selected) =>
      send('createElement', buildSnapshotDiff([], [element]).creates[0]!);
    createElement(selected);
    createElement(oldFirst);
    await idle();
    const payloadFor = (id: string) => repo.getSnapshot().slideElements.find((row) => row.id === id)?.payload;
    expect(payloadFor(selected.id)).toMatchObject({ src: original, mediaAssetId: sibling.id });
    expect(payloadFor(oldFirst.id)).toMatchObject({ src: replacement, mediaAssetId: first.id });
    const projected = repo.getSlide({ slideId, includeElements: true }).elements!;
    const projectedSelection = projected.find((row) => row.id === selected.id)!;
    expect(projectedSelection.payload).toMatchObject({ assetId: sibling.id });
    expect(projectedSelection.payload).not.toHaveProperty('mediaAssetId');

    // A legacy source override must not inherit the theme's newer asset link.
    const themeElement = { ...oldFirst, payload: { ...oldFirst.payload, src: replacement, mediaAssetId: first.id } } as SlideElement;
    const { mediaAssetId: _id, ...legacyThemePayload } = oldFirst.payload as { src: string; mediaAssetId?: string };
    const legacyOverride = { ...oldFirst, id: 'legacy', sourceThemeElementId: themeElement.id,
      themeOverrideKeys: ['src'], payload: legacyThemePayload } as SlideElement;
    const linkedOverride = { ...oldFirst, id: 'linked', sourceThemeElementId: themeElement.id,
      themeOverrideKeys: ['mediaAssetId'], payload: { ...oldFirst.payload, mediaAssetId: sibling.id } } as SlideElement;
    const [resolvedLegacy] = resolveLinkedSlideElements({ elements: [themeElement], updatedAt: '' }, slideId, [legacyOverride]);
    const [resolvedLinked] = resolveLinkedSlideElements({ elements: [themeElement], updatedAt: '' }, slideId, [linkedOverride]);
    expect(resolvedLegacy!.payload).toMatchObject({ src: original });
    expect(resolvedLegacy!.payload).not.toHaveProperty('mediaAssetId');
    expect(resolvedLinked!.payload).toMatchObject({ src: original, mediaAssetId: sibling.id });

    // Older unlinked drafts retain the source-based adoption behavior.
    const legacy = newSlideMediaElement(slideId, repo.getMediaAsset(sibling.id)!, 1, 2);
    const legacyInput = buildSnapshotDiff([], [legacy]).creates[0]!;
    const { mediaAssetId: _link, ...legacyPayload } = legacyInput.payload as { src: string; mediaAssetId?: string };
    send('createElement', { ...legacyInput, payload: legacyPayload });
    await idle();
    expect(payloadFor(legacy.id)).toMatchObject({ src: replacement });
    const beforeReplace = repo.getSnapshot();

    // Explicit replacement follows the selected ID, including drafts queued
    // before the replacement and copies of elements carrying that ID.
    send('updateMediaAssetSrc', first.id, finalFirst);
    send('updateMediaAssetSrc', sibling.id, finalSibling);
    send('updateElement', { id: selected.id, x: 90, payload: selected.payload });
    await idle();
    expect(payloadFor(selected.id)).toMatchObject({ src: finalSibling, mediaAssetId: sibling.id });
    expect(payloadFor(oldFirst.id)).toMatchObject({ src: finalFirst, mediaAssetId: first.id });

    const selectedStored = repo.getSnapshot().slideElements.find((row) => row.id === selected.id)!;
    const [pasted] = cloneElementsWithNewIds([selectedStored], slideId, new Date().toISOString());
    send('createElement', buildSnapshotDiff([], [pasted!]).creates[0]!);
    await idle();
    expect(payloadFor(pasted!.id)).toMatchObject({ src: finalSibling, mediaAssetId: sibling.id });

    const duplicate = repo.duplicateSlide(slideId);
    expect(duplicate.upserts.slideElements?.filter((row) => (
      'mediaAssetId' in row.payload && row.payload.mediaAssetId === sibling.id
    ))).toHaveLength(2);

    const manifest = repo.exportBundle({ itemIds: [item.itemId] });
    // Source-only rewrites must not carry the old asset link into a working bundle.
    const working = structuredClone(manifest);
    visitBundleMedia(working, ({ source }) => source);
    expect(working.items[0]!.slides[0]!.elements.find((row) => row.id === selected.id)?.payload)
      .toMatchObject({ src: finalSibling, mediaAssetId: sibling.id });
    visitBundleMedia(working, ({ source }) => source === finalSibling ? finalFirst : undefined);
    expect(working.items[0]!.slides[0]!.elements.find((row) => row.id === selected.id)?.payload)
      .toMatchObject({ src: finalFirst, mediaAssetId: null });
    const targetSibling = target.createMediaAsset({ name: 'Sibling', type, src: finalSibling }).upserts.mediaAssets![0]!;
    const targetFirst = target.createMediaAsset({ name: 'First', type, src: finalFirst }).upserts.mediaAssets![0]!;
    const imported = target.finalizeImportBundle(manifest, noChoices).snapshot;
    const importedSibling = imported.mediaAssets.find((asset) => asset.src === finalSibling)!;
    const importedFirst = imported.mediaAssets.find((asset) => asset.src === finalFirst)!;
    expect(importedSibling.id).toBe(targetSibling.id);
    expect(importedFirst.id).toBe(targetFirst.id);
    expect(importedSibling.id).not.toBe(sibling.id);
    expect(importedFirst.id).not.toBe(first.id);
    const linked = imported.slideElements.filter((row) => 'mediaAssetId' in row.payload);
    expect(linked.filter((row) => (row.payload as { mediaAssetId?: string }).mediaAssetId === importedSibling.id)).toHaveLength(4);
    expect(linked.filter((row) => (row.payload as { mediaAssetId?: string }).mediaAssetId === importedFirst.id)).toHaveLength(2);

    // Replacing a broken bundle source must remap the old link to the new asset.
    const relinkedFile = file('relinked.png');
    fs.rmSync(finalSibling);
    const relinked = target.finalizeImportBundle(manifest, {
      decisions: [{ key: `presentation:${item.itemId}`, action: 'keep-both' }],
      connections: [{ key: `media:${finalSibling}`, replacementPath: relinkedFile }],
    }).snapshot;
    const relinkedAsset = relinked.mediaAssets.find((asset) => asset.src === relinkedFile)!;
    expect(relinkedAsset).toBeDefined();
    expect(relinked.slideElements.filter((row) => (
      'mediaAssetId' in row.payload && row.payload.mediaAssetId === relinkedAsset.id
    ))).toHaveLength(4);

    // Deleting the bin entry leaves its last source on existing elements.
    send('deleteMediaAsset', sibling.id);
    send('updateElement', { id: selected.id, payload: selected.payload });
    await idle();
    expect(repo.getMediaAsset(sibling.id)).toBeNull();
    expect(payloadFor(selected.id)).toMatchObject({ src: finalSibling, mediaAssetId: sibling.id });

    // The patch-based undo path also preserves the selected link.
    send('applyPatch', {
      version: 1, deletes: {}, upserts: {
        mediaAssets: [beforeReplace.mediaAssets.find((asset) => asset.id === sibling.id)!],
        slideElements: [beforeReplace.slideElements.find((row) => row.id === selected.id)!],
      },
    });
    await idle();
    expect(repo.getMediaAsset(sibling.id)?.src).toBe(original);
    expect(payloadFor(selected.id)).toMatchObject({ src: original, mediaAssetId: sibling.id });

    // Undo restores both the asset and its linked elements to the same source.
    send('restoreFromSnapshot', beforeReplace);
    await idle();
    expect(repo.getMediaAsset(sibling.id)?.src).toBe(original);
    expect(payloadFor(selected.id)).toMatchObject({ src: original, mediaAssetId: sibling.id });
    send('updateElement', { id: selected.id, payload: { ...selected.payload, src: finalSibling } });
    await idle();
    expect(payloadFor(selected.id)).toMatchObject({ src: original, mediaAssetId: sibling.id });
  } finally {
    host.accept({ type: 'shutdown', requestId: ++requestId });
    await host.whenIdle();
    target.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

it.each(['image', 'video'] as const)('preserves distinct %s links when importing into the same project', (type) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cast-linked-import-'));
  const repo = new CastRepository({ dbPath: ':memory:', userDataPath: directory, documentsPath: directory, seed: false });
  try {
    const src = 'https://example.test/shared';
    const next = 'https://example.test/replaced';
    const first = repo.createMediaAsset({ name: 'First', type, src }).upserts.mediaAssets![0]!;
    const second = repo.createMediaAsset({ name: 'Second', type, src }).upserts.mediaAssets![0]!;
    const { itemId, patch } = repo.createItem({ type: 'presentation', title: 'Links' });
    const slideId = patch.upserts.slides![0]!.id;
    for (const asset of [first, second]) {
      const element = newSlideMediaElement(slideId, asset, 0, 0);
      repo.createElement(buildSnapshotDiff([], [element]).creates[0]!);
    }
    repo.updateSlideBackground({ slideId, background: { type, src, mediaAssetId: first.id, fit: 'cover' } });
    // The copy has the same title as the original, so the file's item is a conflict: keep both.
    const result = repo.finalizeImportBundle(repo.exportBundle({ itemIds: [itemId] }), {
      decisions: [{ key: `presentation:${itemId}`, action: 'keep-both' }], connections: [],
    }).snapshot;
    const importedSlide = result.slides.find((slide) => slide.id !== slideId)!;
    const importedElements = () => repo.getSlide({ slideId: importedSlide.id, includeElements: true }).elements!;
    expect(importedElements().filter((element) => element.type === type).map((element) => element.payload)).toMatchObject([
      { assetId: first.id }, { assetId: second.id },
    ]);
    expect(importedSlide.background).toMatchObject({ src, mediaAssetId: first.id });
    repo.updateMediaAssetSrc(first.id, next);
    const stored = repo.getSnapshot();
    expect(stored.slideElements.filter((element) => element.slideId === importedSlide.id && element.type === type).map((element) => element.payload))
      .toMatchObject([{ src: next, mediaAssetId: first.id }, { src, mediaAssetId: second.id }]);
    expect(stored.slides.find((slide) => slide.id === importedSlide.id)?.background).toMatchObject({ src: next, mediaAssetId: first.id });
  } finally {
    repo.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

it('rebases linked drafts after an explicit replacement and preserves detached sources', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cast-replaced-draft-'));
  const options = { dbPath: ':memory:', userDataPath: directory, documentsPath: directory, seed: false };
  const repo = new CastRepository(options);
  const errors: PersistenceHostEvent[] = [];
  const host = new PersistenceHostDispatcher({
    createRepository: () => ({ repository: repo, close: () => repo.close() }),
    emit: (event) => { if (event.type === 'error' || event.type === 'fatal') errors.push(event); },
  });
  host.accept({ type: 'initialize', options });
  let requestId = 0;
  const send = (method: PersistenceMethodName, ...args: unknown[]) =>
    host.accept({ type: 'call', requestId: ++requestId, method, args: structuredClone(args) });
  try {
    await host.whenIdle();
    const asset = repo.createMediaAsset({ name: 'Photo', type: 'image', src: 'https://example.test/old' }).upserts.mediaAssets![0]!;
    const item = repo.createItem({ type: 'presentation', title: 'Draft' });
    const draft = newSlideMediaElement(item.patch.upserts.slides![0]!.id, asset, 0, 0);
    send('updateMediaAssetSrc', asset.id, 'https://example.test/new');
    send('createElement', buildSnapshotDiff([], [draft]).creates[0]!);
    await host.whenIdle();
    expect(errors).toEqual([]);
    expect(repo.getSnapshot().slideElements.find((element) => element.id === draft.id)?.payload)
      .toMatchObject({ src: 'https://example.test/new', mediaAssetId: asset.id });

    send('updateElement', { id: draft.id, payload: { ...draft.payload, src: 'https://example.test/unlinked', mediaAssetId: null } });
    send('updateMediaAssetSrc', asset.id, 'https://example.test/final');
    await host.whenIdle();
    expect(errors).toEqual([]);
    expect(repo.getSnapshot().slideElements.find((element) => element.id === draft.id)?.payload)
      .toMatchObject({ src: 'https://example.test/unlinked', mediaAssetId: null });
  } finally {
    host.accept({ type: 'shutdown', requestId: ++requestId });
    await host.whenIdle();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
