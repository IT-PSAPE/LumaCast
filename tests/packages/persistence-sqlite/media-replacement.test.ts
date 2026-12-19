import { describe, expect, it } from 'vitest';
import type { GroupElementPayload, SlideBackground, SlideElement } from '@lumacast/composition';
import { CastRepository } from '@lumacast/persistence-sqlite';
import { applyPatch, invertPatch } from '@lumacast/protocol';

const now = '2026-01-01T00:00:00.000Z';
const oldSrc = '/media/first_%\\".png';
const nextSrc = '/media/replacement.png';

function element(id: string, type: SlideElement['type'], payload: SlideElement['payload']): SlideElement {
  return {
    id, slideId: 'unused', type, payload, x: 0, y: 0, width: 100, height: 100,
    rotation: 0, opacity: 1, zIndex: 0, layer: 'media', createdAt: now, updatedAt: now,
  };
}

function elements(prefix: string, slideId = 'unused'): SlideElement[] {
  const image = element(`${prefix}-image`, 'image', { src: oldSrc });
  const video = { ...element(`${prefix}-video`, 'video', { src: oldSrc, autoplay: true, loop: true }), slideId };
  const nested = { ...element(`${prefix}-nested`, 'group', { children: [video] }), slideId };
  return [
    image,
    element(`${prefix}-group`, 'group', { children: [nested] }),
    element(`${prefix}-untouched`, 'image', { src: '/media/other.png' }),
  ];
}

describe('media source replacement patches', () => {
  it('preserves references linked to another asset with the same source', () => {
    const repo = new CastRepository({ dbPath: ':memory:', userDataPath: '/tmp', documentsPath: '/tmp', seed: false });
    try {
      const createAsset = (name: string) => repo.createMediaAsset({ name, type: 'image', src: oldSrc }).upserts.mediaAssets![0]!.id;
      const assetA = createAsset('A');
      const assetB = createAsset('B');
      const item = repo.createItem({ type: 'presentation', title: 'Content' });
      const firstSlideId = item.patch.upserts.slides![0]!.id;
      const slideIds = [
        firstSlideId,
        ...Array.from({ length: 3 }, () => repo.createSlide({ presentationId: item.itemId }).upserts.slides![0]!.id),
      ];
      const backgrounds: SlideBackground[] = [
        { type: 'image', src: oldSrc, mediaAssetId: assetA, fit: 'cover' },
        { type: 'image', src: oldSrc, mediaAssetId: assetB, fit: 'cover' },
        { type: 'image', src: oldSrc, mediaAssetId: null, fit: 'cover' },
        { type: 'image', src: '/media/stale.png', mediaAssetId: assetA, fit: 'cover' },
      ];
      slideIds.forEach((slideId, index) => repo.updateSlideBackground({ slideId, background: backgrounds[index]! }));

      // Some stored element payloads can contain an asset ID even though new
      // image/video payloads normally store only the source string.
      const children = [
        element('linked-a', 'image', { src: oldSrc, mediaAssetId: assetA } as { src: string }),
        element('linked-b', 'image', { src: oldSrc, mediaAssetId: assetB } as { src: string }),
        element('unlinked', 'image', { src: oldSrc }),
        element('stale-a', 'image', { src: '/media/stale.png', mediaAssetId: assetA } as { src: string }),
      ];
      repo.createElement({ slideId: firstSlideId, type: 'group', x: 0, y: 0, width: 100, height: 100, payload: { children } });

      const before = repo.getSnapshot();
      const patch = repo.updateMediaAssetSrc(assetA, nextSrc);
      const after = repo.getSnapshot();
      const updatedBackgrounds = slideIds.map((id) => after.slides.find((slide) => slide.id === id)?.background);
      expect(updatedBackgrounds).toEqual([
        { ...backgrounds[0], src: nextSrc },
        backgrounds[1],
        { ...backgrounds[2], src: nextSrc },
        { ...backgrounds[3], src: nextSrc },
      ]);
      const group = after.slideElements.find((element) => element.type === 'group' && element.slideId === firstSlideId);
      expect((group?.payload as GroupElementPayload).children.map((child) => child.payload)).toEqual([
        { src: nextSrc, mediaAssetId: assetA },
        { src: oldSrc, mediaAssetId: assetB },
        { src: nextSrc },
        { src: nextSrc, mediaAssetId: assetA },
      ]);
      expect(repo.getMediaAsset(assetB)?.src).toBe(oldSrc);
      expect(applyPatch(before, patch)).toEqual(after);
      const undo = invertPatch(before, patch);
      expect(applyPatch(after, undo)).toEqual(before);
      repo.applyPatch(undo);
      expect(repo.getSnapshot()).toEqual(before);
    } finally {
      repo.close();
    }
  });

  it('updates container records and restores the complete state on undo', () => {
    const repo = new CastRepository({ dbPath: ':memory:', userDataPath: '/tmp', documentsPath: '/tmp', seed: false });
    try {
      const assetId = repo.createMediaAsset({ name: 'Media', type: 'image', src: oldSrc }).upserts.mediaAssets![0]!.id;
      const background: SlideBackground = { type: 'image', src: oldSrc, mediaAssetId: assetId, fit: 'cover' };
      const themeIds = (['presentation', 'lyric', 'overlay'] as const).map((themeType) => {
        const patch = repo.createTheme({ name: themeType, themeType, elements: elements(themeType), background });
        return (patch.upserts.presentationThemes ?? patch.upserts.lyricThemes ?? patch.upserts.overlayThemes)![0]!.id;
      });
      const overlayId = repo.createOverlay({ name: 'Overlay' }).upserts.overlays![0]!.id;
      const stageId = repo.createStage({ name: 'Stage' }).upserts.stages![0]!.id;
      repo.updateOverlay({ id: overlayId, elements: elements('overlay', `${overlayId}:slide`) });
      repo.updateStage({ id: stageId, elements: elements('stage', `${stageId}:slide`) });
      for (const id of [overlayId, stageId]) repo.updateSlideBackground({ slideId: `${id}:slide`, background });

      const item = repo.createItem({ type: 'presentation', title: 'Content' });
      const slideId = item.patch.upserts.slides![0]!.id;
      repo.createElement({ slideId, type: 'image', x: 0, y: 0, width: 100, height: 100, payload: { src: oldSrc } });
      repo.updateSlideBackground({ slideId, background });

      const before = repo.getSnapshot();
      const patch = repo.updateMediaAssetSrc(assetId, nextSrc);
      const after = repo.getSnapshot();
      expect(patch.upserts.presentationThemes?.map((theme) => theme.id)).toEqual([themeIds[0]]);
      expect(patch.upserts.lyricThemes?.map((theme) => theme.id)).toEqual([themeIds[1]]);
      expect(patch.upserts.overlayThemes?.map((theme) => theme.id)).toEqual([themeIds[2]]);
      expect(patch.upserts.overlays?.map((overlay) => overlay.id)).toEqual([overlayId]);
      expect(patch.upserts.stages?.map((stage) => stage.id)).toEqual([stageId]);
      expect(patch.upserts.slideElements).toHaveLength(1);
      expect(patch.upserts.slideElements?.[0]?.slideId).toBe(slideId);
      for (const owner of [...after.presentationThemes, ...after.lyricThemes, ...after.overlayThemes, ...after.overlays, ...after.stages]) {
        expect(owner.background).toEqual({ ...background, src: nextSrc });
        expect(JSON.stringify(owner.elements)).not.toContain(JSON.stringify(oldSrc).slice(1, -1));
        expect(JSON.stringify(owner.elements)).toContain(nextSrc);
        expect(owner.elements).toHaveLength(3);
        expect(owner.elements[2]?.payload).toEqual({ src: '/media/other.png' });
      }
      expect(applyPatch(before, patch)).toEqual(after);
      const undo = invertPatch(before, patch);
      expect(applyPatch(after, undo)).toEqual(before);
      repo.applyPatch(undo);
      expect(repo.getSnapshot()).toEqual(before);
    } finally {
      repo.close();
    }
  });
});
