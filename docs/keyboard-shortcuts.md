# LumaCast keyboard shortcuts

Open **Settings → Shortcuts** with **Mod+/**. Search by action, page or key. **Live** marks actions that can affect playback or output.

**Mod** means Command on macOS and Ctrl on Windows or Linux. **Alt** means Option on macOS. Use the exact combination shown. Text fields, dialogs, menus and focused controls keep their own keys. Space acts on release. Changing focus, selection or source, or pressing another key first, cancels it.

## System-wide shortcuts

These work while LumaCast is running, even when another app is in front.

Select a field, hold **Cmd, Ctrl or Option** on Mac or **Ctrl or Alt** on Windows and Linux, then press **one** letter, number, function key or punctuation key. You can add Shift. Try **Ctrl+Shift+F8** for Audience. Release the keys and choose **Apply shortcuts** to check availability. Delete or Backspace clears the field. Esc cancels.

On Mac, **Cmd+Q** quits and **Cmd+W** closes a window. **Cmd+Q+W** has two letter keys and cannot be assigned. On a US keyboard, use **Shift+Period** for **>**.

| Action | macOS | Windows | Linux |
| --- | --- | --- | --- |
| Start selected destinations or stop streaming | Ctrl+Alt+F9 | Ctrl+Alt+F9 | Ctrl+Shift+F9 |
| Start or stop recording | Ctrl+Alt+F10 | Ctrl+Alt+F10 | Ctrl+Shift+F10 |
| Start or stop the replay buffer | Ctrl+Alt+F11 | Ctrl+Alt+F11 | Ctrl+Shift+F11 |
| Save replay while the buffer is running | Ctrl+Alt+F12 | Ctrl+Alt+Shift+F11 | Ctrl+Shift+F12 |

Use **Control** for these defaults even on Mac. With no destinations selected, starting a stream opens setup.

**Audience, Stage and additional outputs** each have an optional on/off shortcut. Assign these under Outputs. Expand **Scenes and sources** to assign scene switches or visibility toggles. These actions start unassigned. Check routing and Studio mode before using them live.

## In the app

On Windows and Linux, open **Application menu** at the top left for File, Edit, View, Playback, Window and Help. On macOS, use the system menu bar.

| Keys | Action |
| --- | --- |
| Mod+, · Mod+/ · Mod+K · Mod+J | Settings · Shortcuts · Command palette · Assistant |
| Mod+1 through Mod+7 | Show · Stream · Edit · Themes · Overlay · Stage · Automations |
| F6 / Shift+F6 | Next / previous visible panel |
| Tab / Shift+Tab | Next / previous control |
| Mod+C / X / V / D | Copy / cut / paste / duplicate a supported selection |
| Mod+A · Esc | Select all in the focused area · clear or cancel |
| Mod+Z / Mod+Shift+Z | Undo / redo. Lyrics and Stream also accept Mod+Y for redo |
| Mod+S | Save the editor or automation draft without running it |
| Stage message bar | Enter send · Shift+Enter new line · Esc close and keep the text |

Fields and drafts have their own history. Committed Cast edits share project history. Each Stream collection keeps separate history. A change that would alter live output can block undo or redo. Check the Edit menu for the next action.

## Show and library

| Focus | Keys and actions |
| --- | --- |
| Slide browser after clicking a slide or using F6 | ← / → browse, or advance live when the selected slide is live · 1–9 activate · Enter / Space take |
| Slide row reached with Tab | Enter selects for preview, then Enter / Space takes it live · Space on the row starts reordering |
| Slide browser | Alt+1 grid · Alt+2 list |
| Show outside controls and bins | Mod+Shift+Backspace stops audio and clears all layers |
| Playlist | Page Up / Page Down browse adjacent items without going live |
| Slide selection | Mod+A select all · Mod+D duplicate · Delete / Backspace request deletion |
| Bins | Mod+F search where available · Mod+I import into Images, Videos or Audio |
| Audio or video transport | Space play/pause · ← / → seek 5 seconds · L loop · U mute |
| Audio and video bins and transports | M add a marker while playing or paused |
| Timer row | Space start/pause, except for countdowns to a clock time |

**Files in Show and Cast editors** — Mod+O reviews a LumaCast file. Mod+N creates a presentation. Use Mod+Shift with L for a lyric, P for a playlist, S for a separator or N for a slide. Mod+E exports the current item or Deck selection. Mod+Shift+E opens workspace export.

## Stream

With **Studio mode** on, scene choices go to Preview, and its sources are edited there or in the **Sources** tab. With it off, scene choices go to Program, and a scene is edited in its own window: choose **Edit** from the scene's menu. Program itself is never edited, and an edit of the scene on air goes out with **Update Program**.

| Focus | Keys and actions |
| --- | --- |
| Workspace | Mod+N new scene · Mod+Shift+P new Stream playlist |
| Anywhere on the page, except while typing | Mod+Enter presses **Transition** when Studio mode is on |
| Library | Mod+F search |
| Scenes and playlists | ↑ / ↓ move focus · Enter choose · F2 or double-click the title to rename |
| Sources | A add · ↑ / ↓ select · Shift extends · Mod+↑ / ↓ reorder siblings · F2 rename |
| Source library | F2 or double-click title to rename · Delete asks before removing from all scenes · double-click thumbnail to add it to Preview |
| Source selection | Mod+G / Mod+Shift+G group / ungroup · Delete remove · Mod+D duplicate |
| Preview and scene editor canvas | Arrows move · Alt+arrows resize · Shift increases step to 10 px |
| Editable canvas | Shift+F fit · Shift+S stretch · Shift+C center · Shift+R reset |
| Editable canvas | Page Up / Page Down previous / next source · Home / End first / last · Enter edit text or crop a picture |
| Editable canvas | Drag with the [canvas drag keys](#canvas-drag-keys) |
| Media transport | Space play/pause the focused source |
| Scene editor | Esc deselects, then closes; it asks before discarding changes |
| Interactive browser | Esc returns control to LumaCast |

Source copy and paste stay within Stream. Cut is limited to reversible Preview selections, such as unlocked text or color sources without assigned shortcuts.

## Edit, Themes, Overlay and Stage

| Focus | Keys and actions |
| --- | --- |
| Left panel | ↑ / ↓ browse assets or slides |
| Canvas | T text · R shape · I image picker · V video picker |
| Objects | Page Up / Page Down previous / next · Home / End first / last · Enter / Space select |
| Selection | Arrows move · Alt+arrows resize · Shift increases step to 10 px |
| Selection | Mod+G / Mod+Shift+G group / ungroup · Delete / Backspace remove |
| Layers | F2 rename · L lock/unlock · H hide/show · [ / ] move back/forward · add Shift for back/front |
| Text | Mod+Enter edit or commit · Esc cancel · Mod+B / I / U bold / italic / underline |
| Picture | Mod+Enter crop · Enter / Esc end the crop |
| Lyrics | Mod+Enter save · Mod+F find · Enter / Shift+Enter next / previous match · ↑ / ↓ move selected blocks |

## Canvas drag keys

The Stream, Edit, Themes, Overlay and Stage canvases share these. A key can be pressed or released at any point in the drag.

| Drag | Keys and actions |
| --- | --- |
| Corner handle | Always keeps proportions · Alt resize from the center |
| Side handle | Shift keep proportions · Alt resize from the center |
| Rotate handle | Shift rotate in 15° steps |
| Selection | Shift move along one axis · Mod drag a copy · Alt ignore snapping |
| Empty canvas | Select with a box · Shift or Mod add to the selection |
| Any | Esc cancel |

Double-click text to type in it. Double-click a picture or video to crop it: drag a handle to crop, with Shift to keep proportions, or drag the picture to move it inside its frame. Double-click a handle to show the whole picture again. Enter, Esc or a click elsewhere ends the crop.

Mod with a handle crops without opening the picture first. Mod with a double-click on a handle resets the crop.

## Other controls

- **Rows** — Enter chooses, Shift+Space toggles selection where supported. Press F2 or double-click a title to rename it in place. Enter or clicking away saves, Esc cancels. Shift+F10 or Menu opens a context menu where available. Space on a non-sortable media tile can start playback.
- **Reordering** — Space picks up a sortable row, arrows move it, Space drops it and Esc cancels.
- **Dividers** — Axis arrows resize. Shift moves faster. Home / End jump to limits. Enter toggles collapsible panes.
- **Automations** — When idle, A adds a step, T focuses the trigger, F fits the flow, Mod+D duplicates and Delete / Backspace removes eligible steps or paths. Run is explicit.
- **Palette** — ↑ / ↓ choose, Enter opens and Esc closes. Use Play, Apply or Run for live effects.
- **Assistant** — Mod+J opens and closes the chat, also while typing in it. Enter sends, Shift+Enter adds a line and Esc stops the reply. A request waits under its step for Block, Always Allow or Allow Once; focus one and press it to answer.
