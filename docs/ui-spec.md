# LumaCast UI Specification

Updated on 2026-11-08. Scope: the Cast renderer in `apps/cast/renderer`.
[Renderer taxonomy](./renderer-taxonomy.md) defines names and ownership;
[UI code design](./ui-code-design-spec.md) describes composition and shared UI.

## 1. Shell Structure

`apps/cast/renderer/shell/app-layout-content.tsx` composes the persistent shell:

1. `AppToolbar`, including platform-aware window chrome and `InlineMenuBar`
   (`data-ui-region="app-toolbar"`).
2. A main area showing the active screen through `WorkbenchScreenRouter`, or
   snapshot startup loading/error/retry state before project data is available.
3. `StatusBar` (`data-ui-region="status-bar"`).

The toolbar and status bar remain outside the screen router. Root providers,
output gates, command palette, assistant popup, and render host are composed in
`apps/cast/renderer/App.tsx`.

## 2. Canonical Workbench Modes

`WorkbenchMode` in `apps/cast/renderer/types/ui.ts` contains `show`,
`item-editor`, `overlay-editor`, `theme-editor`, `stage-editor`, `automation-editor`,
and `settings`.

| Entry point | Label | Mode |
| --- | --- | --- |
| Primary view control | Show | `show` |
| Primary view control | Edit | `item-editor` |
| More views menu | Themes | `theme-editor` |
| More views menu | Overlay | `overlay-editor` |
| More views menu | Stage | `stage-editor` |
| More views menu | Automations | `automation-editor` |
| Settings gear | Settings | `settings` |

A new installation has two outputs, Audience and Stage. The first has a toolbar
button that turns it on and off, and it cannot be removed. The Outputs button
beside it opens a panel with every output: its name,
status and switch, what it carries and where it goes. Its other settings are in
its More menu, and an icon beside the name says when it cannot send or leaves
out layers. The dot is grey when off, green when on, and orange
when on but unable to send, such as when its display is unplugged; the Outputs
button shows one for outputs without a button of their own. Enter and Space
operate the focused output button. Selecting Stage in More views opens the
stage editor. Settings is a full screen. The router eagerly loads Show and
lazily loads editors and Settings.

## 3. Screen Layouts

### Show (`show-*` split-panel ids)

- Left: `PlaylistPanels`, containing playlists and flat item/separator rows.
- Center: `DeckBrowserToolbar` and the current item's `SlideBrowserContent`,
  or the empty logo state; `ResourceDrawer` occupies the collapsible bottom pane.
- Right: `ProgramPanel`, including program surfaces and its lower resource tabs.

Activating or taking a slide reports “Live slide x of n” in the status bar,
counting the slides in that item, including generated lyric blanks.

The drawer tabs are Deck, Themes, Images, Videos, and Audio. Playlist tabs in
the browser toolbar depend on the current browsing state.

### Item Editor (`data-ui-region="item-editor-layout"`)

- Left: searchable item picker, slide list, and `ItemEditorLayersPanel`.
- Center: `StagePanel` and the collapsible notes textarea
  (`data-ui-region="slide-notes-panel"`).
- Right: `ItemEditorInspectorPanel` (`data-ui-region="inspector-panel"`).

### Overlay, Theme, and Stage Editors (`data-ui-region="editor-layout"`)

Each composes a list/layers pane, stage, and inspector. Their layers panel
comes from `apps/cast/renderer/screens/shared/element-layers-panel.tsx`
(`data-ui-region="object-list-panel"`); their inspector region is
`inspector-panel`.

### Automation Editor (`data-ui-region="editor-layout"`)

Composes automation selection, an outline of the steps, a top-to-bottom flow
(`automation-flow`) and its own property panel (`automation-inspector-panel`).
Cards on the flow change the screen; labels on its lines say when and whether.
`features/automation/flow-layout.ts` places every step for both the flow and the
thumbnails, so nothing is positioned by hand.

### Settings (`data-ui-region="settings-layout"`)

Sidebar entries, each with an icon, in five groups:

- Preferences: Appearance, Hotkeys
- Production: Outputs, Overlays, Media
- Stream: Channels, Encoding, Recording, Video, Audio, Advanced
- Agentic: Assistant
- System: Import & Export, Observability

The selected entry is stored as `settingsTab` in the workbench context. Hotkeys
opens the Stream host's page. Appearance offers the themes as stacked cards,
each with a small drawing of Show in that theme.

## 4. Keyboard Shortcuts

[Keyboard shortcuts](./keyboard-shortcuts.md) is the authoritative native-menu
and in-app shortcut map. Scope automation to the relevant toolbar, menu, or
panel when a label is reused across output controls and editor navigation.

## 5. UI Verification and Diagnostics

The maintained Cast Electron checks live in `tests/apps/cast/e2e` and run with
`npm run test:e2e`. Add `-- --trace on` to retain Playwright diagnostics.
The media-crop checks also write screenshots under `test-results/`.

There is no maintained full-screen documentation screenshot generator or
committed `docs/ui-spec-assets` set. The obsolete `capture:ui-screenshots`
alias and its failing stub have been removed; they did not capture any UI.
Use current accessible labels and the region list in
[UI code design](./ui-code-design-spec.md#6-screens) when extending the existing
tests, and inspect the resulting renders before treating them as visual proof.

## 6. Data and Rendering Contracts

Presentations and lyrics are separate entities, referenced through `ItemRef`;
see `packages/composition/src/domain/items.ts`. Playlists contain flat item and
separator rows. Renderer terminology does not change persisted contracts.
Stage/editor rendering and NDI outputs share rendering and media components;
their ownership is documented in [renderer taxonomy](./renderer-taxonomy.md)
and [architecture](./ARCHITECTURE.md).
