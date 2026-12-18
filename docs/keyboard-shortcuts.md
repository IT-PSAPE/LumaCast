# LumaCast Keyboard Shortcuts

Open **Settings → Shortcuts** for the reference on your platform. Global Stream
hotkeys are configured separately under **Settings → Stream → Hotkeys**.

The native menu lives in `apps/cast/main/application-menu.ts` and the renderer
uses `packages/commands/src/shortcuts.ts`. When both claim a shortcut, the
renderer handles the keystroke. Register overlapping shortcuts in
`SHORTCUT_TO_MENU_COMMAND` in `packages/commands/src/menu-command-claims.ts`.

## Application Menu

Native menu accelerators. `CmdOrCtrl` resolves to `Cmd` on macOS and `Ctrl` on
Windows/Linux.

### File

| Action | Accelerator | Notes |
| --- | --- | --- |
| New Presentation | CmdOrCtrl+N | |
| New Lyric | CmdOrCtrl+Shift+L | |
| New Playlist | CmdOrCtrl+Shift+P | always enabled (playlists are global; no library scoping) |
| New Separator | CmdOrCtrl+Shift+S | enabled only with a current playlist |
| New Slide | CmdOrCtrl+Shift+N | enabled only with a current item |
| Export Current Item… | CmdOrCtrl+E | enabled only with a current item; opens Export with that item ticked |
| Export Workspace… | CmdOrCtrl+Shift+E | enabled only when export is available; opens Settings › Import & Export |
| Settings | CmdOrCtrl+, | |
| Close (macOS) / Quit (Windows, Linux) | native role default | |

Creation and export shortcuts are available in Show and the editors. They follow
the File menu’s selection requirements and work from playlist and Deck rows.
Text fields, open dialogs, other ignored regions, Stream and Settings keep their
own keys. Holding a shortcut does not repeat it. The File menu remains clickable.

The File menu and Settings reference share `packages/commands/src/file-shortcuts.ts`.
`use-app-menu.ts` dispatches the same actions for keypresses and menu clicks.

### Edit

| Action | Accelerator | Notes |
| --- | --- | --- |
| Undo | Cmd+Z / Ctrl+Z | |
| Redo | Cmd+Shift+Z / Ctrl+Shift+Z | |
| Cut | CmdOrCtrl+X | enabled only with a cuttable selection |
| Copy | CmdOrCtrl+C | enabled only with a copyable selection |
| Paste | CmdOrCtrl+V | |
| Duplicate | CmdOrCtrl+D | enabled only with a selection |
| Delete | Delete | enabled with current slide in Show, or selection/slide in editor |
| Select None | Escape | |
| Select All | native role default (`selectAll`) | |
| Command Palette… | CmdOrCtrl+K | |

### View

Workbench mode switch (radio items, no accelerator): Show, Stream, Slides, Overlays,
Themes, Stage, Automations, Settings.

The Slide Browser Layout switch selects Grid or List. The Show page always
uses playlist tabs.

Below that, standard Electron window roles: Reload, Force Reload, Toggle
Developer Tools, Reset Zoom, Zoom In, Zoom Out, Toggle Fullscreen — all at
their platform-default accelerators.

### Playback

| Action | Accelerator | Notes |
| --- | --- | --- |
| Take Slide | Enter | enabled only when a slide can be taken |
| Previous Slide | Left Arrow | enabled only when a previous slide exists |
| Next Slide | Right Arrow | enabled only when a next slide exists |
| Clear All Layers (black output) | CmdOrCtrl+Shift+Backspace | Enabled except in Stream and Settings. Stops audio and clears every layer. |
| Audience Output (toggle) | — | |
| Stage Output (toggle) | — | |

### Window

Standard Electron window roles: Minimize, Zoom, Bring All to Front, Window
list (macOS); Minimize, Close (Windows/Linux).

### Help

An external website link. Update checks are owned by LumaCloud.

## Multiple selection

Ctrl-click (Windows/Linux) or Cmd-click (macOS) toggles individual objects or
list entries. Shift-click selects a range in lists and toggles canvas objects.
Dragging empty canvas space draws a selection box; holding Shift, Ctrl, or Cmd
adds to the selection. Drag a selected object to move the selected unlocked,
visible objects together. Delete, duplicate, group, alignment, and distribution
actions use the canvas selection; the inspector exposes common group controls.

Resource and slide context menus act on all selected entries when opened on a
selected entry. Modifier selection does not activate live content. Where a list
supports reordering, dragging a selected row moves the selected rows together
in their existing order. Ctrl/Cmd+A selects the focused list's entries or the
editable canvas's unlocked, visible objects; Escape clears selection. Text
fields keep their normal editing shortcuts.

## In-App Shortcuts

Defined in `packages/commands/src/shortcuts.ts` and dispatched by
`use-keyboard-shortcuts.ts`. All entries are suppressed when the focused
element is an `<input>`, `<textarea>`, a `contenteditable` region, or is
inside an element marked `data-shortcuts-scope="ignore"`. An open modal or text composition
also suspends these shortcuts. Enter and Space activate the focused control.
Lists, tabs, sliders and similar controls keep their navigation, type-ahead,
Delete and Backspace keys. Modifier matching is exact. Only modifiers marked
`any` can be pressed or released (e.g. nudge arrows tolerate Shift).

`context` column: `always` fires in Show and editor modes. Stream and Settings
leave Show shortcuts inactive, while the command palette remains available.
`editSlideBrowser` fires only in `item-editor`, `overlay-editor`, `theme-editor`,
or `stage-editor` mode. `editWithSelection` additionally requires an active
element selection.

| Action | Mac | Windows/Linux | Context |
| --- | --- | --- | --- |
| Copy | Cmd+C | Ctrl+C | editSlideBrowser |
| Cut | Cmd+X | Ctrl+X | editWithSelection |
| Paste | Cmd+V | Ctrl+V | editSlideBrowser |
| Duplicate | Cmd+D | Ctrl+D | editWithSelection |
| Group selection | Cmd+G | Ctrl+G | editWithSelection |
| Ungroup selection | Cmd+Shift+G | Ctrl+Shift+G | editWithSelection |
| Undo | Cmd+Z | Ctrl+Z | editSlideBrowser |
| Redo | Cmd+Shift+Z | Ctrl+Shift+Z | editSlideBrowser |
| Undo (app-wide) | Cmd+Z | Ctrl+Z | always |
| Redo (app-wide) | Cmd+Shift+Z | Ctrl+Shift+Z | always |
| Open command palette | Cmd+K | Ctrl+K | always |
| Switch slide view (grid / list) | Option+1–2 | Alt+1–2 | always |
| Take selected slide | Enter / Space | Enter / Space | always, outside focused controls |
| Activate slide by number | 1–9 | 1–9 | always |
| Clear all layers (black output) | Cmd+Shift+Backspace | Ctrl+Shift+Backspace | always, except Stream and Settings |
| Delete selected element or slide | Delete / Backspace | Delete / Backspace | always |
| Clear selection | Escape | Escape | editWithSelection |
| Nudge right (editing) or next slide | Right Arrow | Right Arrow | always |
| Nudge left (editing) or previous slide | Left Arrow | Left Arrow | always |
| Nudge selection up (Shift = 10px) | Up Arrow | Up Arrow | editWithSelection |
| Nudge selection down (Shift = 10px) | Down Arrow | Down Arrow | editWithSelection |

Number keys activate the chosen slide live and fire `slide.activate`. Enter or
Space takes the selection and also fires `slide.take`.

Note: `clearAllLayers` runs the same action as the program panel's "Clear all
layers" button (`useClearAllOutput`: stops audio, clears the content, media,
video and overlay layers, and signals that no slide is live). It is a modified
chord on purpose, so a stray keypress cannot blank a live output; plain
Delete/Backspace remains `deleteSelected`.
The Clear All chord does nothing in regions marked to ignore shortcuts, including
the asset bins.

Note: `deleteSelected` fires in Show to delete the current slide and in
edit modes to delete the selected element (else the current slide);
`globalUndo`/`globalRedo` fire app-wide; see `use-keyboard-shortcuts.ts` for
exact dispatch conditions.


## Canvas keyboard editing

The slide canvas is drawn with Konva, which assistive technology cannot see, so
the editable stage renders a transparent overlay (`ElementKeyboardLayer`,
`apps/cast/renderer/features/canvas/element-keyboard-layer.tsx`): a labelled
multiselectable `listbox` named "Slide elements" with one `option` per element,
placed exactly over the element's bounds. Each option is named by kind and first
words (for example "Text element: Welcome to the service", "Shape element",
"Image element: Logo (locked)"). It has one tab stop (roving tabindex); a visible
focus ring follows the focused element and selection follows focus, so the canvas
transformer always shows what is focused. A polite live region announces every
selection change and every keyboard move or resize.

| Key (focus on a slide element) | Action |
| --- | --- |
| Tab / Shift+Tab | Enter or leave the element list |
| Page Down / Page Up | Focus and select the next / previous element |
| Home / End | Focus and select the first / last element |
| Enter / Space | Select the focused element |
| Shift+Space, Ctrl/Cmd+Space | Add or remove it from a multi-selection |
| Arrow keys | Move the selection 1px (Shift: 10px); locked elements do not move |
| Alt+Arrow keys | Resize the selection 1px (Shift: 10px), minimum 16px; locked elements do not resize |
| Delete / Backspace | Delete the selection (undo with Cmd/Ctrl+Z) |
| Escape | Clear the selection |

If focus is on an element that is not selected, the first Arrow or Delete press
selects it instead of acting, so a keystroke never edits a stale selection. These
keys are consumed by the overlay; the app-wide handlers above still apply when
focus is anywhere else in an edit mode. The layers panel is the other keyboard
path to selecting elements, including reordering.

## Workbench keyboard operation

- **Automation flow.** Delete or Backspace on a removable step or path removes
  it. The trigger, Otherwise path and paths at the minimum count are protected.
  Nodes cannot be removed while running. Modified Delete/Backspace never removes
  a node.
- **Bin and timer context rows.** Delete or Backspace invokes the row's delete
  action only when the context-menu wrapper itself has focus. A focused tile or
  child field does not invoke it. Use the tile's context menu to delete it.
  Modified Delete/Backspace never invokes this action. Show shortcuts pause
  while a timer control has focus. Delete and Backspace on Start or Reset
  leave the current slide untouched.
- **Panel and dock resize.** Every split handle is a focusable separator (Tab to it,
  then Arrow keys resize the adjacent panes, Shift makes the step 10 times larger,
  Home/End jump to the minimum or maximum, Enter resets). Handles have a visible
  focus ring.
- **Slide, item, overlay, stage and media tiles.** A tile that opens or selects on
  click is focusable and takes Enter or Space with the same Shift/Ctrl/Cmd
  modifiers as a click. Sortable tiles and rows keep dnd-kit's keyboard reorder:
  Space/Enter lift the row, Arrow keys move it, Space/Enter drop, Escape cancels.
- **Renaming.** Names are plain text until you start renaming: double-click the
  name, or choose Rename from the item's context menu. While renaming, Enter
  commits, Escape cancels, and Space/Enter never start a drag.
- **Command palette (Cmd/Ctrl+K).** Focus stays in the search field; Arrow keys
  move the active result (announced via `aria-activedescendant`), Enter runs it,
  Escape closes, and Tab does not leave the palette.
- **Announcements.** Take, Clear and layer changes write the status bar's polite
  live region, including a repeat of the same message (for example Clear twice).
  Output state (Audience/Stage off, ready, live, unavailable) is announced when it
  changes.
- **Panel errors.** If a region (canvas, inspector, library, playback panel, chat)
  hits an error it shows "This panel hit an error" with a "Reload panel" button;
  live output is not affected.

## Audio markers and focused editing

`M` records a marker at the exact audio playhead while focus is inside the audio bin or transport. It works while playing or paused. Editable fields, open overlays, modifier chords, and key repeat do not record markers.

Text fields retain native cut/copy/paste and undo. Mouse-driven Edit menu commands also remain owned by the focused field when a native edit cannot run; they never fall through to canvas or global history. Clipboard fallback insertion is discarded if focus, selection, value, or editability changes during the read.
