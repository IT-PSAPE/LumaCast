/** Playlists, items, slides, elements, overlays, themes and stages. */
import { type IpcContext } from './context';
import { defineHandlers, rpcContext } from './rpc';
import { ITEM_TYPES, THEME_OWNER_TYPES, decodeItemRef } from './validation';
import { type ItemRef, type ItemType, type ThemeOwnerType } from '@lumacast/composition';
import { type Id } from '@lumacast/kernel';
import { CodecError, type ElementCreateInput, type ElementUpdateInput, type ItemCreateInput, type ItemDuplicateInput, type ItemGetInput, type ItemListInput, type LyricBlankSlidesUpdateInput, type LyricSaveInput, type OverlayCreateInput, type OverlayUpdateInput, PLAYLIST_ICON_MAX_LENGTH, type PlaylistGetInput, RPC_MOVE_DIRECTIONS, type SlideBackgroundUpdateInput, type SlideCreateInput, type SlideGetInput, type SlideNotesUpdateInput, type SlideOrderUpdateInput, type StageCreateInput, type StageUpdateInput, type ThemeCreateInput, type ThemeListInput, type ThemeUpdateInput, decodeElementCreateInput, decodeElementUpdateInput, decodeItemCreateInput, decodeItemDuplicateInput, decodeItemGetInput, decodeItemListInput, decodeLyricBlankSlidesUpdateInput, decodeLyricSaveInput, decodeOverlayCreateInput, decodeOverlayUpdateInput, decodePlaylistGetInput, decodeSlideBackgroundUpdateInput, decodeSlideCreateInput, decodeSlideGetInput, decodeSlideNotesUpdateInput, decodeSlideOrderUpdateInput, decodeStageCreateInput, decodeStageUpdateInput, decodeThemeCreateInput, decodeThemeListInput, decodeThemeUpdateInput, expectRpcPrimitiveArgs } from '@lumacast/protocol';

export function createContentHandlers(ctx: IpcContext) {
  const { repo } = ctx;
  return defineHandlers({
    createPlaylist: (_event, name: string) => {
      expectRpcPrimitiveArgs([name], [{ name: 'name', kind: 'string' }], rpcContext('createPlaylist'));
      return repo.createPlaylist(name);
    },
    createSeparator: (_event, playlistId: Id, label: string) => {
      expectRpcPrimitiveArgs(
        [playlistId, label],
        [{ name: 'playlistId', kind: 'string' }, { name: 'label', kind: 'string' }],
        rpcContext('createSeparator'),
      );
      return repo.createSeparator(playlistId, label);
    },
    renameSeparator: (_event, id: Id, label: string) => {
      expectRpcPrimitiveArgs(
        [id, label],
        [{ name: 'id', kind: 'string' }, { name: 'label', kind: 'string' }],
        rpcContext('renameSeparator'),
      );
      return repo.renameSeparator(id, label);
    },
    setSeparatorColor: (_event, id: Id, colorKey: string | null) => {
      expectRpcPrimitiveArgs(
        [id, colorKey],
        [{ name: 'id', kind: 'string' }, { name: 'colorKey', kind: 'nullableString' }],
        rpcContext('setSeparatorColor'),
      );
      return repo.setSeparatorColor(id, colorKey);
    },
    movePlaylist: (_event, id: Id, direction: 'up' | 'down') => {
      expectRpcPrimitiveArgs(
        [id, direction],
        [{ name: 'id', kind: 'string' }, { name: 'direction', kind: 'enum', values: RPC_MOVE_DIRECTIONS }],
        rpcContext('movePlaylist'),
      );
      return repo.movePlaylist(id, direction);
    },
    movePlaylistRow: (_event, rowId: Id, newOrder: number) => {
      expectRpcPrimitiveArgs(
        [rowId, newOrder],
        [{ name: 'rowId', kind: 'string' }, { name: 'newOrder', kind: 'number' }],
        rpcContext('movePlaylistRow'),
      );
      return repo.movePlaylistRow(rowId, newOrder);
    },
    removePlaylistRow: (_event, rowId: Id) => {
      expectRpcPrimitiveArgs([rowId], [{ name: 'rowId', kind: 'string' }], rpcContext('removePlaylistRow'));
      return repo.removePlaylistRow(rowId);
    },
    addItemToPlaylist: (_event, playlistId: Id, itemRef: ItemRef, position?: number) => {
      const ctx = rpcContext('addItemToPlaylist');
      expectRpcPrimitiveArgs([playlistId], [{ name: 'playlistId', kind: 'string' }], ctx);
      const validatedItemRef = decodeItemRef(itemRef, rpcContext('addItemToPlaylist', 'itemRef'));
      if (position !== undefined) {
        expectRpcPrimitiveArgs([position], [{ name: 'position', kind: 'number' }], ctx);
      }
      return repo.addItemToPlaylist(playlistId, validatedItemRef, position);
    },
    createPresentation: (_event, title: string) => {
      expectRpcPrimitiveArgs([title], [{ name: 'title', kind: 'string' }], rpcContext('createPresentation'));
      return repo.createPresentation(title);
    },
    createLyric: (_event, title: string) => {
      expectRpcPrimitiveArgs([title], [{ name: 'title', kind: 'string' }], rpcContext('createLyric'));
      return repo.createLyric(title);
    },
    createSlide: (_event, input: SlideCreateInput) =>
      repo.createSlide(decodeSlideCreateInput(input, rpcContext('createSlide'))),
    duplicateSlide: (_event, slideId: Id) => {
      expectRpcPrimitiveArgs([slideId], [{ name: 'slideId', kind: 'string' }], rpcContext('duplicateSlide'));
      return repo.duplicateSlide(slideId);
    },
    deleteSlide: (_event, slideId: Id) => {
      expectRpcPrimitiveArgs([slideId], [{ name: 'slideId', kind: 'string' }], rpcContext('deleteSlide'));
      return repo.deleteSlide(slideId);
    },
    updateSlideNotes: (_event, input: SlideNotesUpdateInput) =>
      repo.updateSlideNotes(decodeSlideNotesUpdateInput(input, rpcContext('updateSlideNotes'))),
    updateSlideBackground: (_event, input: SlideBackgroundUpdateInput) =>
      repo.updateSlideBackground(decodeSlideBackgroundUpdateInput(input, rpcContext('updateSlideBackground'))),
    setSlideOrder: (_event, input: SlideOrderUpdateInput) =>
      repo.setSlideOrder(decodeSlideOrderUpdateInput(input, rpcContext('setSlideOrder'))),
    setPlaylistOrder: (_event, playlistId: Id, newOrder: number) => {
      expectRpcPrimitiveArgs(
        [playlistId, newOrder],
        [{ name: 'playlistId', kind: 'string' }, { name: 'newOrder', kind: 'number' }],
        rpcContext('setPlaylistOrder'),
      );
      return repo.setPlaylistOrder(playlistId, newOrder);
    },
    setOverlayOrder: (_event, overlayId: Id, newOrder: number) => {
      expectRpcPrimitiveArgs(
        [overlayId, newOrder],
        [{ name: 'overlayId', kind: 'string' }, { name: 'newOrder', kind: 'number' }],
        rpcContext('setOverlayOrder'),
      );
      return repo.setOverlayOrder(overlayId, newOrder);
    },
    setStageOrder: (_event, stageId: Id, newOrder: number) => {
      expectRpcPrimitiveArgs(
        [stageId, newOrder],
        [{ name: 'stageId', kind: 'string' }, { name: 'newOrder', kind: 'number' }],
        rpcContext('setStageOrder'),
      );
      return repo.setStageOrder(stageId, newOrder);
    },
    setThemeOrder: (_event, themeId: Id, themeType: ThemeOwnerType, newOrder: number) => {
      expectRpcPrimitiveArgs(
        [themeId, themeType, newOrder],
        [
          { name: 'themeId', kind: 'string' },
          { name: 'themeType', kind: 'enum', values: THEME_OWNER_TYPES },
          { name: 'newOrder', kind: 'number' },
        ],
        rpcContext('setThemeOrder'),
      );
      return repo.setThemeOrder(themeId, themeType, newOrder);
    },
    createElement: (_event, input: ElementCreateInput) =>
      repo.createElement(decodeElementCreateInput(input, rpcContext('createElement'))),
    createElementsBatch: (_event, inputs: ElementCreateInput[]) => {
      const ctx = rpcContext('createElementsBatch');
      if (!Array.isArray(inputs)) throw new CodecError(ctx, `inputs must be an array, got ${typeof inputs}`);
      const validated = inputs.map((input, index) =>
        decodeElementCreateInput(input, rpcContext('createElementsBatch', `inputs[${index}]`))
      );
      return repo.createElementsBatch(validated);
    },
    updateElement: (_event, input: ElementUpdateInput) =>
      repo.updateElement(decodeElementUpdateInput(input, rpcContext('updateElement'))),
    updateElementsBatch: (_event, inputs: ElementUpdateInput[]) => {
      const ctx = rpcContext('updateElementsBatch');
      if (!Array.isArray(inputs)) throw new CodecError(ctx, `inputs must be an array, got ${typeof inputs}`);
      const validated = inputs.map((input, index) =>
        decodeElementUpdateInput(input, rpcContext('updateElementsBatch', `inputs[${index}]`))
      );
      return repo.updateElementsBatch(validated);
    },
    deleteElement: (_event, id: Id) => {
      expectRpcPrimitiveArgs([id], [{ name: 'id', kind: 'string' }], rpcContext('deleteElement'));
      return repo.deleteElement(id);
    },
    deleteElementsBatch: (_event, ids: Id[]) => {
      expectRpcPrimitiveArgs([ids], [{ name: 'ids', kind: 'stringArray' }], rpcContext('deleteElementsBatch'));
      return repo.deleteElementsBatch(ids);
    },
    createOverlay: (_event, overlay: OverlayCreateInput) =>
      repo.createOverlay(decodeOverlayCreateInput(overlay, rpcContext('createOverlay'))),
    updateOverlay: (_event, input: OverlayUpdateInput) =>
      repo.updateOverlay(decodeOverlayUpdateInput(input, rpcContext('updateOverlay'))),
    setOverlayEnabled: (_event, overlayId: Id, enabled: boolean) => {
      expectRpcPrimitiveArgs(
        [overlayId, enabled],
        [{ name: 'overlayId', kind: 'string' }, { name: 'enabled', kind: 'boolean' }],
        rpcContext('setOverlayEnabled'),
      );
      return repo.setOverlayEnabled(overlayId, enabled);
    },
    deleteOverlay: (_event, overlayId: Id) => {
      expectRpcPrimitiveArgs([overlayId], [{ name: 'overlayId', kind: 'string' }], rpcContext('deleteOverlay'));
      return repo.deleteOverlay(overlayId);
    },
    createTheme: (_event, input: ThemeCreateInput) =>
      repo.createTheme(decodeThemeCreateInput(input, rpcContext('createTheme'))),
    updateTheme: (_event, input: ThemeUpdateInput) =>
      repo.updateTheme(decodeThemeUpdateInput(input, rpcContext('updateTheme'))),
    // `themeType` selects which of the four independent theme tables `themeId`
    // lives in (decision D2) — required even though it duplicates information
    // the id alone can't carry.
    deleteTheme: (_event, themeId: Id, themeType: ThemeOwnerType) => {
      expectRpcPrimitiveArgs(
        [themeId, themeType],
        [{ name: 'themeId', kind: 'string' }, { name: 'themeType', kind: 'enum', values: THEME_OWNER_TYPES }],
        rpcContext('deleteTheme'),
      );
      return repo.deleteTheme(themeId, themeType);
    },
    applyThemeToItem: (_event, themeId: Id, itemRef: ItemRef) => {
      expectRpcPrimitiveArgs([themeId], [{ name: 'themeId', kind: 'string' }], rpcContext('applyThemeToItem'));
      const validatedItemRef = decodeItemRef(itemRef, rpcContext('applyThemeToItem', 'itemRef'));
      return repo.applyThemeToItem(themeId, validatedItemRef);
    },
    detachThemeFromItem: (_event, itemRef: ItemRef) => {
      const validatedItemRef = decodeItemRef(itemRef, rpcContext('detachThemeFromItem', 'itemRef'));
      return repo.detachThemeFromItem(validatedItemRef);
    },
    // `itemType` scopes the sync to one item table; overlay themes have no
    // linked-item concept to sync.
    syncThemeToLinkedItems: (_event, themeId: Id, itemType: ItemType) => {
      expectRpcPrimitiveArgs(
        [themeId, itemType],
        [{ name: 'themeId', kind: 'string' }, { name: 'itemType', kind: 'enum', values: ITEM_TYPES }],
        rpcContext('syncThemeToLinkedItems'),
      );
      return repo.syncThemeToLinkedItems(themeId, itemType);
    },
    applyThemeToOverlay: (_event, themeId: Id, overlayId: Id) => {
      expectRpcPrimitiveArgs(
        [themeId, overlayId],
        [{ name: 'themeId', kind: 'string' }, { name: 'overlayId', kind: 'string' }],
        rpcContext('applyThemeToOverlay'),
      );
      return repo.applyThemeToOverlay(themeId, overlayId);
    },
    createItem: (_event, input: ItemCreateInput) =>
      repo.createItem(decodeItemCreateInput(input, rpcContext('createItem'))),
    duplicateItem: (_event, input: ItemDuplicateInput) =>
      repo.duplicateItem(decodeItemDuplicateInput(input, rpcContext('duplicateItem'))),
    createStage: (_event, input: StageCreateInput) =>
      repo.createStage(decodeStageCreateInput(input, rpcContext('createStage'))),
    updateStage: (_event, input: StageUpdateInput) =>
      repo.updateStage(decodeStageUpdateInput(input, rpcContext('updateStage'))),
    deleteStage: (_event, stageId: Id) => {
      expectRpcPrimitiveArgs([stageId], [{ name: 'stageId', kind: 'string' }], rpcContext('deleteStage'));
      return repo.deleteStage(stageId);
    },
    duplicateStage: (_event, stageId: Id) => {
      expectRpcPrimitiveArgs([stageId], [{ name: 'stageId', kind: 'string' }], rpcContext('duplicateStage'));
      return repo.duplicateStage(stageId);
    },
    renamePlaylist: (_event, id: Id, name: string) => {
      expectRpcPrimitiveArgs(
        [id, name],
        [{ name: 'id', kind: 'string' }, { name: 'name', kind: 'string' }],
        rpcContext('renamePlaylist'),
      );
      return repo.renamePlaylist(id, name);
    },
    setPlaylistIcon: (_event, id: Id, icon: string | null) => {
      expectRpcPrimitiveArgs(
        [id, icon],
        [{ name: 'id', kind: 'string' }, { name: 'icon', kind: 'nullableString', minLength: 1, maxLength: PLAYLIST_ICON_MAX_LENGTH }],
        rpcContext('setPlaylistIcon'),
      );
      return repo.setPlaylistIcon(id, icon ?? null);
    },
    renamePresentation: (_event, id: Id, title: string) => {
      expectRpcPrimitiveArgs(
        [id, title],
        [{ name: 'id', kind: 'string' }, { name: 'title', kind: 'string' }],
        rpcContext('renamePresentation'),
      );
      return repo.renamePresentation(id, title);
    },
    renameLyric: (_event, id: Id, title: string) => {
      expectRpcPrimitiveArgs(
        [id, title],
        [{ name: 'id', kind: 'string' }, { name: 'title', kind: 'string' }],
        rpcContext('renameLyric'),
      );
      return repo.renameLyric(id, title);
    },
    setLyricBlankSlides: (_event, input: LyricBlankSlidesUpdateInput) =>
      repo.setLyricBlankSlides(decodeLyricBlankSlidesUpdateInput(input, rpcContext('setLyricBlankSlides'))),
    saveLyric: (_event, input: LyricSaveInput) =>
      repo.saveLyric(decodeLyricSaveInput(input, rpcContext('saveLyric'))),
    // Per-type reorder (decision D1): each item table keeps its own
    // `order_index` sequence, so the old cross-type `moveDeckItem` splits
    // one-for-one per table.
    movePresentation: (_event, id: Id, direction: 'up' | 'down') => {
      expectRpcPrimitiveArgs(
        [id, direction],
        [{ name: 'id', kind: 'string' }, { name: 'direction', kind: 'enum', values: RPC_MOVE_DIRECTIONS }],
        rpcContext('movePresentation'),
      );
      return repo.movePresentation(id, direction);
    },
    moveLyric: (_event, id: Id, direction: 'up' | 'down') => {
      expectRpcPrimitiveArgs(
        [id, direction],
        [{ name: 'id', kind: 'string' }, { name: 'direction', kind: 'enum', values: RPC_MOVE_DIRECTIONS }],
        rpcContext('moveLyric'),
      );
      return repo.moveLyric(id, direction);
    },
    deletePlaylist: (_event, id: Id) => {
      expectRpcPrimitiveArgs([id], [{ name: 'id', kind: 'string' }], rpcContext('deletePlaylist'));
      return repo.deletePlaylist(id);
    },
    deletePresentation: (_event, id: Id) => {
      expectRpcPrimitiveArgs([id], [{ name: 'id', kind: 'string' }], rpcContext('deletePresentation'));
      return repo.deletePresentation(id);
    },
    deleteLyric: (_event, id: Id) => {
      expectRpcPrimitiveArgs([id], [{ name: 'id', kind: 'string' }], rpcContext('deleteLyric'));
      return repo.deleteLyric(id);
    },
    listPlaylists: () => repo.listPlaylists(),
    getPlaylist: (_event, input: PlaylistGetInput) =>
      repo.getPlaylist(decodePlaylistGetInput(input, rpcContext('getPlaylist'))),
    listItems: (_event, input: ItemListInput) =>
      repo.listItems(decodeItemListInput(input, rpcContext('listItems'))),
    getItem: (_event, input: ItemGetInput) =>
      repo.getItem(decodeItemGetInput(input, rpcContext('getItem'))),
    getSlide: (_event, input: SlideGetInput) =>
      repo.getSlide(decodeSlideGetInput(input, rpcContext('getSlide'))),
    listThemes: (_event, input: ThemeListInput) =>
      repo.listThemes(decodeThemeListInput(input, rpcContext('listThemes'))),
    listOverlays: () => repo.listOverlays(),
    listStages: () => repo.listStages(),
  });
}
