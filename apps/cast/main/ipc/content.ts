/** Playlists, items, slides, elements, overlays, themes and stages. */
import { type IpcContext } from './context';
import { defineHandlers, repoHandlers, rpcContext, stringArg } from './rpc';
import { ITEM_TYPES, THEME_OWNER_TYPES, decodeItemRef } from './validation';
import { type ItemRef } from '@lumacast/composition';
import { type Id } from '@lumacast/kernel';
import { CodecError, type ElementCreateInput, type ElementUpdateInput, PLAYLIST_ICON_MAX_LENGTH, RPC_MOVE_DIRECTIONS, decodeElementCreateInput, decodeElementUpdateInput, decodeItemCreateInput, decodeItemDuplicateInput, decodeItemGetInput, decodeItemListInput, decodeLyricBlankSlidesUpdateInput, decodeLyricSaveInput, decodeOverlayCreateInput, decodeOverlayUpdateInput, decodePlaylistGetInput, decodeSlideBackgroundUpdateInput, decodeSlideCreateInput, decodeSlideGetInput, decodeSlideNotesUpdateInput, decodeSlideOrderUpdateInput, decodeStageCreateInput, decodeStageUpdateInput, decodeThemeCreateInput, decodeThemeListInput, decodeThemeUpdateInput, expectRpcPrimitiveArgs } from '@lumacast/protocol';

const orderArg = { name: 'newOrder', kind: 'number' } as const;
const directionArg = { name: 'direction', kind: 'enum', values: RPC_MOVE_DIRECTIONS } as const;
const themeTypeArg = { name: 'themeType', kind: 'enum', values: THEME_OWNER_TYPES } as const;

export function createContentHandlers(ctx: Pick<IpcContext, 'repo'>) {
  const { repo } = ctx;
  return {
    ...repoHandlers(repo, {
      createPlaylist: [stringArg('name')],
      createSeparator: [stringArg('playlistId'), stringArg('label')],
      renameSeparator: [stringArg('id'), stringArg('label')],
      setSeparatorColor: [stringArg('id'), { name: 'colorKey', kind: 'nullableString' }],
      movePlaylist: [stringArg('id'), directionArg],
      movePlaylistRow: [stringArg('rowId'), orderArg],
      removePlaylistRow: [stringArg('rowId')],
      createPresentation: [stringArg('title')],
      createLyric: [stringArg('title')],
      createSlide: decodeSlideCreateInput,
      duplicateSlide: [stringArg('slideId')],
      deleteSlide: [stringArg('slideId')],
      updateSlideNotes: decodeSlideNotesUpdateInput,
      updateSlideBackground: decodeSlideBackgroundUpdateInput,
      setSlideOrder: decodeSlideOrderUpdateInput,
      setPlaylistOrder: [stringArg('playlistId'), orderArg],
      setOverlayOrder: [stringArg('overlayId'), orderArg],
      setStageOrder: [stringArg('stageId'), orderArg],
      setThemeOrder: [stringArg('themeId'), themeTypeArg, orderArg],
      createElement: decodeElementCreateInput,
      updateElement: decodeElementUpdateInput,
      deleteElement: [stringArg('id')],
      deleteElementsBatch: [{ name: 'ids', kind: 'stringArray' }],
      createOverlay: decodeOverlayCreateInput,
      updateOverlay: decodeOverlayUpdateInput,
      setOverlayEnabled: [stringArg('overlayId'), { name: 'enabled', kind: 'boolean' }],
      deleteOverlay: [stringArg('overlayId')],
      createTheme: decodeThemeCreateInput,
      updateTheme: decodeThemeUpdateInput,
      // `themeType` selects which of the four independent theme tables `themeId`
      // lives in (decision D2) — required even though it duplicates information
      // the id alone can't carry.
      deleteTheme: [stringArg('themeId'), themeTypeArg],
      // `itemType` scopes the sync to one item table; overlay themes have no
      // linked-item concept to sync.
      syncThemeToLinkedItems: [stringArg('themeId'), { name: 'itemType', kind: 'enum', values: ITEM_TYPES }],
      applyThemeToOverlay: [stringArg('themeId'), stringArg('overlayId')],
      createItem: decodeItemCreateInput,
      duplicateItem: decodeItemDuplicateInput,
      createStage: decodeStageCreateInput,
      updateStage: decodeStageUpdateInput,
      deleteStage: [stringArg('stageId')],
      duplicateStage: [stringArg('stageId')],
      renamePlaylist: [stringArg('id'), stringArg('name')],
      renamePresentation: [stringArg('id'), stringArg('title')],
      renameLyric: [stringArg('id'), stringArg('title')],
      setLyricBlankSlides: decodeLyricBlankSlidesUpdateInput,
      saveLyric: decodeLyricSaveInput,
      // Per-type reorder (decision D1): each item table keeps its own
      // `order_index` sequence, so the old cross-type `moveDeckItem` splits
      // one-for-one per table.
      movePresentation: [stringArg('id'), directionArg],
      moveLyric: [stringArg('id'), directionArg],
      deletePlaylist: [stringArg('id')],
      deletePresentation: [stringArg('id')],
      deleteLyric: [stringArg('id')],
      listPlaylists: [],
      getPlaylist: decodePlaylistGetInput,
      listItems: decodeItemListInput,
      getItem: decodeItemGetInput,
      getSlide: decodeSlideGetInput,
      listThemes: decodeThemeListInput,
      listOverlays: [],
      listStages: [],
    }),
    ...defineHandlers({
      addItemToPlaylist: (_event, playlistId: Id, itemRef: ItemRef, position?: number) => {
        const ctx = rpcContext('addItemToPlaylist');
        expectRpcPrimitiveArgs([playlistId], [stringArg('playlistId')], ctx);
        const validatedItemRef = decodeItemRef(itemRef, rpcContext('addItemToPlaylist', 'itemRef'));
        if (position !== undefined) {
          expectRpcPrimitiveArgs([position], [{ name: 'position', kind: 'number' }], ctx);
        }
        return repo.addItemToPlaylist(playlistId, validatedItemRef, position);
      },
      createElementsBatch: (_event, inputs: ElementCreateInput[]) => {
        const ctx = rpcContext('createElementsBatch');
        if (!Array.isArray(inputs)) throw new CodecError(ctx, `inputs must be an array, got ${typeof inputs}`);
        const validated = inputs.map((input, index) =>
          decodeElementCreateInput(input, rpcContext('createElementsBatch', `inputs[${index}]`))
        );
        return repo.createElementsBatch(validated);
      },
      updateElementsBatch: (_event, inputs: ElementUpdateInput[]) => {
        const ctx = rpcContext('updateElementsBatch');
        if (!Array.isArray(inputs)) throw new CodecError(ctx, `inputs must be an array, got ${typeof inputs}`);
        const validated = inputs.map((input, index) =>
          decodeElementUpdateInput(input, rpcContext('updateElementsBatch', `inputs[${index}]`))
        );
        return repo.updateElementsBatch(validated);
      },
      setPlaylistIcon: (_event, id: Id, icon: string | null) => {
        expectRpcPrimitiveArgs(
          [id, icon],
          [stringArg('id'), { name: 'icon', kind: 'nullableString', minLength: 1, maxLength: PLAYLIST_ICON_MAX_LENGTH }],
          rpcContext('setPlaylistIcon'),
        );
        return repo.setPlaylistIcon(id, icon ?? null);
      },
      applyThemeToItem: (_event, themeId: Id, itemRef: ItemRef) => {
        expectRpcPrimitiveArgs([themeId], [stringArg('themeId')], rpcContext('applyThemeToItem'));
        const validatedItemRef = decodeItemRef(itemRef, rpcContext('applyThemeToItem', 'itemRef'));
        return repo.applyThemeToItem(themeId, validatedItemRef);
      },
      detachThemeFromItem: (_event, itemRef: ItemRef) => {
        const validatedItemRef = decodeItemRef(itemRef, rpcContext('detachThemeFromItem', 'itemRef'));
        return repo.detachThemeFromItem(validatedItemRef);
      },
    }),
  };
}
