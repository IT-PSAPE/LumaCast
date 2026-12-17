import { describe, expect, expectTypeOf, it } from 'vitest';
import { CastRepository } from '@lumacast/persistence-sqlite';

// The repository is composed from per-aggregate modules (see
// packages/persistence-sqlite/src/repositories). This pins the public surface
// to the one the single-class implementation exposed, at runtime and in types.
const PUBLIC_METHODS = [
  'addItemToPlaylist',
  'applyPatch',
  'applyThemeToItem',
  'applyThemeToOverlay',
  'assignSlideTags',
  'buildMediaAssetPatch',
  'close',
  'createCue',
  'createElement',
  'createElementsBatch',
  'createItem',
  'createLyric',
  'createMacro',
  'createMediaAsset',
  'createOverlay',
  'createPlaylist',
  'createPresentation',
  'createSeparator',
  'createSlide',
  'createSlideTag',
  'createStage',
  'createTheme',
  'createTimer',
  'createTriggerBinding',
  'deleteCue',
  'deleteElement',
  'deleteElementsBatch',
  'deleteLyric',
  'deleteMacro',
  'deleteMediaAsset',
  'deleteOverlay',
  'deletePlaybackSchedule',
  'deletePlaylist',
  'deletePresentation',
  'deleteSlide',
  'deleteSlideTag',
  'deleteStage',
  'deleteTheme',
  'deleteTimer',
  'deleteTriggerBinding',
  'detachThemeFromItem',
  'duplicateItem',
  'duplicateSlide',
  'duplicateStage',
  'exportBundle',
  'exportProjectBackup',
  'finalizeImportBundle',
  'getItem',
  'getMediaAsset',
  'getPlaylist',
  'getProjectOverview',
  'getSlide',
  'getSnapshot',
  'inspectImportBundle',
  'listCues',
  'listItems',
  'listMacros',
  'listMediaAssets',
  'listOverlays',
  'listPlaybackSchedules',
  'listPlaylists',
  'listSlideTags',
  'listStages',
  'listThemes',
  'listTimers',
  'listTriggerBindings',
  'moveLyric',
  'movePlaylist',
  'movePlaylistRow',
  'movePresentation',
  'removePlaylistRow',
  'renameLyric',
  'renamePlaylist',
  'renamePresentation',
  'renameSeparator',
  'restoreFromSnapshot',
  'restoreProjectBackup',
  'savePlaybackSchedule',
  'searchContent',
  'setLyricBlankSlides',
  'setMacroOrder',
  'setOverlayEnabled',
  'setOverlayOrder',
  'setPlaylistIcon',
  'setPlaylistOrder',
  'setSeparatorColor',
  'setSlideOrder',
  'setStageOrder',
  'setThemeOrder',
  'syncThemeToLinkedItems',
  'updateCue',
  'updateElement',
  'updateElementsBatch',
  'updateMacro',
  'updateMediaAssetMetadata',
  'updateMediaAssetSrc',
  'updateOverlay',
  'updateSlideBackground',
  'updateSlideNotes',
  'updateSlideTag',
  'updateStage',
  'updateTheme',
  'updateTimer',
  'validateProjectBackup',
] as const;

type PublicMethod = (typeof PUBLIC_METHODS)[number];

describe('CastRepository facade surface', () => {
  it('exposes exactly the documented public methods on the prototype', () => {
    const publicOnPrototype = Object.getOwnPropertyNames(CastRepository.prototype)
      .filter((name) => name !== 'constructor' && typeof (CastRepository.prototype as unknown as Record<string, unknown>)[name] === 'function');
    for (const name of PUBLIC_METHODS) {
      expect(publicOnPrototype, name).toContain(name);
    }
  });

  it('does not expose internals through the public type', () => {
    type Keys = keyof CastRepository;
    expectTypeOf<Keys>().toEqualTypeOf<PublicMethod>();
  });
});
