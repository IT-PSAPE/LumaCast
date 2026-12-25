// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultThemeElements, type SlideBackground, type SlideElement, type ThemeOwnerType } from '@lumacast/composition';
import { createTestRepository, type TestRepositoryHandle } from '@lumacast/persistence-sqlite';
import { decodeActionParams, type AppSnapshot } from '@lumacast/protocol';
import { findMedia, resolveAssetIdReferences } from '../../../apps/cast/renderer/application/agent/asset-id-resolution';
import { lookAtPreviews } from '../../../apps/cast/renderer/application/agent/look-actions';
import type { RendererActionContexts } from '../../../apps/cast/renderer/application/agent/renderer-action-executors';
import { registerSlideRenderHost } from '../../../apps/cast/renderer/rendering/slide-render';

vi.mock('../../../apps/cast/renderer/features/playback', () => ({}));

// What an agent reads of a design with preview.render, sent back with nothing
// changed, has to leave the design as it was.

const NOW = '2026-01-01T00:00:00.000Z';
let handle: TestRepositoryHandle, stop: () => void;
beforeEach(() => {
  handle = createTestRepository({ seed: true });
  stop = registerSlideRenderHost({ enqueue: (job) => job.resolve({ slideId: job.slideId, width: 16, height: 9, format: 'jpeg', dataUrl: 'data:image/jpeg;base64,AA==' }) });
});
afterEach(() => { stop(); handle.close(); handle.cleanup(); });

const element = (id: string, type: SlideElement['type'], payload: object): SlideElement => ({
  id, slideId: 'new', type, payload: payload as SlideElement['payload'], x: 0, y: 0, width: 100, height: 100,
  rotation: 0, opacity: 1, zIndex: 0, layer: 'media', createdAt: NOW, updatedAt: NOW,
});

/** One of everything, with media that is in the library, was deleted from it, or never had a link. */
function elements({ kept, deleted }: { kept: string; deleted: string }): SlideElement[] {
  return [
    ...createDefaultThemeElements('presentation', 'new', NOW),
    element('fill', 'shape', { fillColor: '#112233' }),
    element('kept', 'image', { src: '/media/kept.png', mediaAssetId: kept, fit: 'contain', crop: null }),
    element('group', 'group', { children: [
      element('deleted', 'video', { src: '/media/deleted.mp4', mediaAssetId: deleted, autoplay: true, loop: false }),
      element('unlinked', 'image', { src: '/media/unlinked.png', mediaAssetId: null }),
    ] }),
  ];
}

const byId = <T extends { id: string }>(items: readonly T[]) => new Map(items.map((item) => [item.id, item]));
function contextsOf(snapshot: AppSnapshot): RendererActionContexts {
  const content = {
    mediaAssets: snapshot.mediaAssets, mediaAssetsById: byId(snapshot.mediaAssets), overlaysById: byId(snapshot.overlays), stagesById: byId(snapshot.stages),
    presentationThemesById: byId(snapshot.presentationThemes), lyricThemesById: byId(snapshot.lyricThemes), overlayThemesById: byId(snapshot.overlayThemes),
  };
  return { content, playback: { stage: { currentStageId: null } } } as unknown as RendererActionContexts;
}

const designs = ({ overlays, stages, presentationThemes, lyricThemes, overlayThemes }: AppSnapshot) => [
  ...overlays.map((design) => ({ type: 'overlay' as const, design })), ...stages.map((design) => ({ type: 'stage' as const, design })),
  ...[...presentationThemes, ...lyricThemes, ...overlayThemes].map((design) => ({ type: 'theme' as const, design })),
];
/** A shape saved without a border is drawn with these, so writing them down changes nothing. */
const look = (design: { background?: SlideBackground | null; elements: SlideElement[] }) => ({
  background: design.background ?? null,
  elements: design.elements.map(({ updatedAt: _updatedAt, ...rest }) => (rest.type === 'shape'
    ? { ...rest, payload: { borderColor: '#111111', borderWidth: 1, borderRadius: 0, ...rest.payload } } : rest)),
});

async function sendBack({ type, design }: ReturnType<typeof designs>[number]): Promise<void> {
  const { repository } = handle, snapshot = repository.getSnapshot();
  const { items: [shown] } = await lookAtPreviews(contextsOf(snapshot), { items: [{ type, id: design.id }], includeElements: true }) as { items: Record<string, unknown>[] };
  expect(JSON.stringify(shown)).not.toContain('/media/');
  const { type: _type, ...params } = shown!;
  const action = `${type}.update` as const;
  const decoded = decodeActionParams(action, params, { boundary: 'agent-tool', operation: action, path: '' });
  const input = resolveAssetIdReferences(decoded, (id) => findMedia(snapshot, id)) as never;
  if (type === 'overlay') repository.updateOverlay(input);
  else if (type === 'stage') repository.updateStage(input);
  else repository.updateTheme(input);
}

it('leaves built-in designs as they are', async () => {
  const { repository } = handle;
  for (const themeType of ['presentation', 'lyric', 'overlay'] satisfies ThemeOwnerType[]) {
    repository.createTheme({ name: themeType, themeType, width: 1920, height: 1080, elements: createDefaultThemeElements(themeType, 'new', NOW) });
  }
  repository.createStage({ name: 'New Stage', width: 1920, height: 1080, elements: [] });
  const before = designs(repository.getSnapshot());
  expect(before.map(({ design }) => design.name)).toEqual(['Watermark', 'New Stage', 'presentation', 'lyric', 'overlay']);
  for (const one of before) await sendBack(one);
  expect(designs(repository.getSnapshot()).map(({ design }) => look(design))).toEqual(before.map(({ design }) => look(design)));
});

it.each(['overlay', 'stage', 'theme'] as const)('keeps every element and file (%s), also a file that left the library', async (type) => {
  const { repository } = handle;
  const asset = (name: string, kind: 'image' | 'video', src: string) => repository.createMediaAsset({ name, type: kind, src }).upserts.mediaAssets![0]!.id;
  const kept = asset('Kept', 'image', '/media/kept.png'), deleted = asset('Deleted', 'video', '/media/deleted.mp4');
  const background: SlideBackground = { type: 'video', src: '/media/deleted.mp4', mediaAssetId: deleted, fit: 'cover' };
  const design = { name: 'Mine', background, elements: elements({ kept, deleted }) };
  if (type === 'overlay') repository.createOverlay({ ...design, animation: { kind: 'none', durationMs: 0 } });
  else if (type === 'stage') repository.createStage({ ...design, width: 1920, height: 1080 });
  else repository.createTheme({ ...design, themeType: 'lyric', width: 1920, height: 1080 });
  repository.deleteMediaAsset(deleted);
  const mine = () => designs(repository.getSnapshot()).find((one) => one.design.name === 'Mine')!;
  const before = mine();
  await sendBack(before);
  expect(look(mine().design)).toEqual(look(before.design));
});
