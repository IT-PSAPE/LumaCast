// Playlist, item, slide, element, media, overlay, theme and stage actions (main process).
// Assembled with the other domains into `ACTION_METADATA` in `./action-registry`.
import { defineActions } from './actions';

export const LIBRARY_ACTION_METADATA = defineActions('main', {
  // --- Playlists (main) ---
  'playlist.create': {
    title: 'Create playlist',
    description: 'Creates a new, empty playlist with the given name. Always succeeds; returns the snapshot patch containing the new playlist.',
    risk: 'write',
  },
  'playlist.rename': {
    title: 'Rename playlist',
    description: 'Renames an existing playlist. The playlist must already exist; returns the snapshot patch with the updated name.',
    risk: 'write',
  },
  'playlist.setIcon': {
    title: 'Set playlist icon',
    description: 'Sets or clears a playlist’s icon (a kebab-case icon name such as calendar-blank; null clears it back to the default list icon). The playlist must exist; returns the snapshot patch with the updated icon.',
    risk: 'write',
  },
  'playlist.delete': {
    title: 'Delete playlist',
    description: 'Permanently deletes a playlist and its row list. Not reversible through undo; the presentations/lyrics referenced by its rows are not deleted. Returns the resulting snapshot patch.',
    risk: 'destructive',
  },
  'playlist.setOrder': {
    title: 'Reorder playlist',
    description: 'Moves a playlist to a new absolute position (or one step up/down) among all playlists. Out-of-range targets clamp to the nearest end; returns the snapshot patch with the new order.',
    risk: 'write',
  },
  'playlist.list': {
    title: 'List playlists',
    description: 'Returns every playlist with its row list. Read-only; call before addItem/moveRow/removeRow to resolve ids.',
    risk: 'read',
  },
  'playlist.get': {
    title: 'Get playlist',
    description: 'Returns a single playlist and its ordered rows by id, or null if it does not exist. Read-only.',
    risk: 'read',
  },
  'playlist.addItem': {
    title: 'Add item to playlist',
    description: 'Attaches an existing presentation or lyric to a playlist as a new row, appended unless a position is given. The item must already exist; returns the snapshot patch with the new row.',
    risk: 'write',
  },
  'playlist.moveRow': {
    title: 'Move playlist row',
    description: "Moves one row (an item entry or a separator) to a new position within its playlist's flat row list. Returns the snapshot patch with the new row order.",
    risk: 'write',
  },
  'playlist.removeRow': {
    title: 'Remove playlist row',
    description: 'Detaches a row from its playlist without deleting the underlying presentation, lyric, or separator it references. Returns the snapshot patch reflecting the removal.',
    risk: 'write',
  },
  'separator.create': {
    title: 'Create separator',
    description: 'Inserts a labeled divider row into a playlist. The playlist must exist; returns the snapshot patch with the new separator row.',
    risk: 'write',
  },
  'separator.rename': {
    title: 'Rename separator',
    description: 'Changes a separator row’s label. The separator must exist; returns the snapshot patch with the updated label.',
    risk: 'write',
  },
  'separator.setColor': {
    title: 'Set separator color',
    description: 'Sets or clears a separator row’s color key (null clears it back to the default). Returns the snapshot patch with the updated color.',
    risk: 'write',
  },
  // --- Items (main) ---
  'item.create': {
    title: 'Create item',
    description: 'Creates a new presentation or lyric item, optionally placed into a playlist at creation time. Returns the created item’s id and ref.',
    risk: 'write',
  },
  'item.duplicate': {
    title: 'Duplicate item',
    description: 'Creates a copy of an existing presentation or lyric, including its slides and elements. The source item must exist; returns the new item’s id and ref.',
    risk: 'write',
  },
  'item.rename': {
    title: 'Rename item',
    description: 'Renames a presentation or lyric, addressed by its ItemRef. The item must exist; returns the snapshot patch with the updated title.',
    risk: 'write',
  },
  'item.move': {
    title: 'Move item',
    description: "Moves a presentation or lyric one position up or down within its own type’s order (presentations and lyrics reorder independently). Returns the snapshot patch with the new order.",
    risk: 'write',
  },
  'item.delete': {
    title: 'Delete item',
    description: 'Permanently deletes a presentation or lyric, including its slides and elements. Not reversible through undo. Returns the resulting snapshot patch.',
    risk: 'destructive',
  },
  'item.list': {
    title: 'List items',
    description: 'Returns every presentation and lyric item. Read-only; use to resolve an ItemRef before calling other item actions.',
    risk: 'read',
  },
  'item.get': {
    title: 'Get item',
    description: 'Returns a single presentation or lyric by its ItemRef, or null if it does not exist. Read-only.',
    risk: 'read',
  },
  'item.applyTheme': {
    title: 'Apply theme to item',
    description: 'Applies an existing theme to a presentation or lyric’s slides. Both the theme and the item must already exist; returns the snapshot patch.',
    risk: 'write',
  },
  'item.detachTheme': {
    title: 'Detach theme from item',
    description: 'Removes the theme association from an item without deleting the theme itself. Returns the snapshot patch with the item’s theme cleared.',
    risk: 'write',
  },
  'lyric.setBlankSlides': {
    title: 'Set lyric blank slides',
    description: 'Configures runtime-only blank slides at the start, end, both ends, or neither end of a lyric. Returns the updated lyric patch.',
    risk: 'write',
  },
  // --- Slides (main) ---
  'slide.create': {
    title: 'Create slide',
    description: 'Creates a new slide in an item at the given position. The owning item must exist; returns the snapshot patch with the new slide.',
    risk: 'write',
  },
  'slide.duplicate': {
    title: 'Duplicate slide',
    description: 'Creates a copy of an existing slide, including its elements, immediately after the source. Returns the snapshot patch with the new slide.',
    risk: 'write',
  },
  'slide.delete': {
    title: 'Delete slide',
    description: 'Permanently deletes a slide and its elements. Not reversible through undo. Returns the resulting snapshot patch.',
    risk: 'destructive',
  },
  'slide.setOrder': {
    title: 'Reorder slide',
    description: "Moves a slide to a new position within its item's slide list. Returns the snapshot patch with the new order.",
    risk: 'write',
  },
  'slide.updateNotes': {
    title: 'Update slide notes',
    description: 'Replaces a slide’s presenter notes text. The slide must exist; returns the snapshot patch with the updated notes.',
    risk: 'write',
  },
  'slide.updateBackground': {
    title: 'Update slide background',
    description: 'Changes a slide’s background (color, or a media reference). The slide must exist; returns the snapshot patch with the updated background.',
    risk: 'write',
  },
  'slide.get': {
    title: 'Get slide',
    description: 'Returns a single slide, including its elements, by id, or null if it does not exist. Read-only.',
    risk: 'read',
  },
  'slideTag.create': {
    title: 'Create slide tag',
    description: 'Creates a new reusable slide tag definition (label/color). Returns the snapshot patch with the new tag.',
    risk: 'write',
  },
  'slideTag.update': {
    title: 'Update slide tag',
    description: 'Changes an existing slide tag’s label or color. The tag must exist; returns the snapshot patch with the update.',
    risk: 'write',
  },
  'slideTag.delete': {
    title: 'Delete slide tag',
    description: 'Permanently deletes a slide tag definition and unassigns it from every slide that used it. Not reversible through undo. Returns the resulting snapshot patch.',
    risk: 'destructive',
  },
  'slideTag.assign': {
    title: 'Assign slide tags',
    description: 'Sets the tags assigned to a slide. Both the slide and every tag id must already exist; returns the snapshot patch with the updated assignment.',
    risk: 'write',
  },
  'slideTag.list': {
    title: 'List slide tags',
    description: 'Returns every slide tag definition. Read-only; use to resolve tag ids before calling slideTag.assign.',
    risk: 'read',
  },
  'timer.create': {
    title: 'Create timer',
    description: 'Creates a new named timer (countdown, countdown-to-time, or elapsed). Returns the snapshot patch with the new timer.',
    risk: 'write',
  },
  'timer.update': {
    title: 'Update timer',
    description: 'Changes an existing timer’s configuration (kind, duration, target time, format, thresholds, order). The timer must exist; returns the snapshot patch with the update.',
    risk: 'write',
  },
  'timer.delete': {
    title: 'Delete timer',
    description: 'Permanently deletes a timer definition. Text elements linked to it keep their link and render a placeholder. Not reversible through undo. Returns the resulting snapshot patch.',
    risk: 'destructive',
  },
  // --- Elements (main) ---
  'element.create': {
    title: 'Create element',
    description: 'Creates a single element (text, shape, image, or video) on a slide. The slide must exist; returns the snapshot patch with the new element.',
    risk: 'write',
  },
  'element.createMany': {
    title: 'Create elements',
    description: 'Creates a batch of elements across one or more slides in one call. All target slides must exist; returns one snapshot patch covering every created element.',
    risk: 'write',
  },
  'element.update': {
    title: 'Update element',
    description: 'Updates a single element’s properties (position, size, content, style). The element must exist; returns the snapshot patch with the update.',
    risk: 'write',
  },
  'element.updateMany': {
    title: 'Update elements',
    description: 'Updates a batch of elements in one call (e.g. a multi-element drag or nudge). Rejects if any referenced element no longer exists; returns one snapshot patch covering every update.',
    risk: 'write',
  },
  'element.delete': {
    title: 'Delete element',
    description: 'Permanently deletes a single element from its slide. Not reversible through undo. Returns the resulting snapshot patch.',
    risk: 'destructive',
  },
  'element.deleteMany': {
    title: 'Delete elements',
    description: 'Permanently deletes a batch of elements in one call. Not reversible through undo. Returns one snapshot patch covering every deletion.',
    risk: 'destructive',
  },
  // --- Media (main) ---
  'media.import': {
    title: 'Import media',
    description: 'Registers a new media asset from a file on the user’s filesystem into the media library. Reads outside the library, so treat as a filesystem access. Returns the snapshot patch with the new asset.',
    risk: 'filesystem',
  },
  'media.delete': {
    title: 'Delete media asset',
    description: 'Permanently removes a media asset from the library. Elements referencing it are left with a dangling reference; not reversible through undo. Returns the resulting snapshot patch.',
    risk: 'destructive',
  },
  'media.replaceSource': {
    title: 'Replace media source',
    description: 'Repoints an existing media asset at a different source file on the user’s filesystem. Reads outside the library, so treat as a filesystem access. Returns the snapshot patch with the updated source.',
    risk: 'filesystem',
  },
  'media.reclaimLibrary': {
    title: 'Reclaim media library',
    description: 'Scans the media library and permanently deletes derivative files and cache entries no asset references anymore. Not reversible through undo. Returns a summary of what was reclaimed.',
    risk: 'destructive',
  },
  'media.ensureDerivative': {
    title: 'Ensure media derivative',
    description: 'Ensures a playable/previewable derivative (e.g. a thumbnail or transcode) exists for a media asset, generating it if missing. The asset must exist; returns the derivative’s location and status.',
    risk: 'read',
  },
  'media.list': {
    title: 'List media assets',
    description: 'Returns every media asset in the library. Read-only; use to resolve asset ids before calling other media actions.',
    risk: 'read',
  },
  // --- Overlays (main) ---
  'overlay.create': {
    title: 'Create overlay',
    description: 'Creates a new overlay definition (its elements, animation, and auto-clear settings). Returns the snapshot patch with the new overlay.',
    risk: 'write',
  },
  'overlay.update': {
    title: 'Update overlay',
    description: 'Updates an existing overlay definition’s properties. The overlay must exist; returns the snapshot patch with the update.',
    risk: 'write',
  },
  'overlay.setEnabled': {
    title: 'Enable or disable overlay',
    description: 'Sets whether an overlay definition is available to be activated. This only toggles availability in the picker, not whether it is currently shown live — see overlay.activate for that. Returns the snapshot patch with the flag.',
    risk: 'write',
  },
  'overlay.delete': {
    title: 'Delete overlay',
    description: 'Permanently deletes an overlay definition. Not reversible through undo. Returns the resulting snapshot patch.',
    risk: 'destructive',
  },
  'overlay.setOrder': {
    title: 'Reorder overlay',
    description: 'Moves an overlay to a new position in the overlay list. Returns the snapshot patch with the new order.',
    risk: 'write',
  },
  'overlay.applyTheme': {
    title: 'Apply theme to overlay',
    description: 'Applies an existing theme to an overlay’s elements. Both the theme and the overlay must already exist; returns the snapshot patch.',
    risk: 'write',
  },
  'overlay.list': {
    title: 'List overlays',
    description: 'Returns every overlay definition. Read-only; use to resolve overlay ids before calling other overlay actions.',
    risk: 'read',
  },
  // --- Themes (main) ---
  'theme.create': {
    title: 'Create theme',
    description: 'Creates a new theme for one owner type (presentation, lyric, or overlay). Returns the snapshot patch with the new theme.',
    risk: 'write',
  },
  'theme.update': {
    title: 'Update theme',
    description: 'Updates an existing theme’s properties. The theme must exist; returns the snapshot patch with the update.',
    risk: 'write',
  },
  'theme.delete': {
    title: 'Delete theme',
    description: 'Permanently deletes a theme from its owner-type table. Items and overlays that had it applied fall back to no theme. Not reversible through undo. Returns the resulting snapshot patch.',
    risk: 'destructive',
  },
  'theme.setOrder': {
    title: 'Reorder theme',
    description: 'Moves a theme to a new position within its owner-type’s theme list. Returns the snapshot patch with the new order.',
    risk: 'write',
  },
  'theme.syncLinkedItems': {
    title: 'Sync theme to linked items',
    description: 'Re-applies a theme’s current properties to every presentation or lyric already linked to it. Scoped to one item type; overlay themes have no linked-item concept to sync. Returns the snapshot patch.',
    risk: 'write',
  },
  'theme.list': {
    title: 'List themes',
    description: 'Returns every theme across all owner types. Read-only; use to resolve theme ids before applying or syncing one.',
    risk: 'read',
  },
  // --- Stages (main) ---
  'stage.create': {
    title: 'Create stage',
    description: 'Creates a new stage-display layout definition. Returns the snapshot patch with the new stage.',
    risk: 'write',
  },
  'stage.update': {
    title: 'Update stage',
    description: 'Updates an existing stage-display layout’s properties. The stage must exist; returns the snapshot patch with the update.',
    risk: 'write',
  },
  'stage.delete': {
    title: 'Delete stage',
    description: 'Permanently deletes a stage-display layout. Not reversible through undo. Returns the resulting snapshot patch.',
    risk: 'destructive',
  },
  'stage.duplicate': {
    title: 'Duplicate stage',
    description: 'Creates a copy of an existing stage-display layout. Returns the snapshot patch with the new stage.',
    risk: 'write',
  },
  'stage.setOrder': {
    title: 'Reorder stage',
    description: 'Moves a stage layout to a new position in the stage list. Returns the snapshot patch with the new order.',
    risk: 'write',
  },
  'stage.list': {
    title: 'List stages',
    description: 'Returns every stage-display layout. Read-only; use to resolve stage ids before calling other stage actions.',
    risk: 'read',
  },
});
