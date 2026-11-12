# @lumacast/composition

The visual-document domain model and the headless scene contract every rendering surface shares. Pure TypeScript: no React, Electron or Node built-ins.

## Public API (`src/index.ts`, `export *` per module)

| Area | Contents |
| --- | --- |
| `domain/*` | Entities: items (`Presentation`, `Lyric`, `ItemRef`), playlists and separators, slides, slide elements and payloads, backgrounds, themes, overlays, stages, media assets, slide tags, timers. `TypedSlideElement` / `asTypedSlideElement` give a payload narrowed by `type`. |
| `rich-text/*` | The Rich Body block/run model (ADR-0002): run resolution, serialization, edits, measurement, agent run helpers. |
| `scene/*` | `RenderScene` and `ResolvedRenderScene`: the normalized scene editor preview, NDI capture and thumbnails all draw from. |
| `theme-inheritance`, `themes` | Live linked theme inheritance (ADR-0026): resolving, stamping `themeOverrideKeys`, applying a theme to elements. |
| `items`, `playlist-item-reference`, `presentation-layers`, `element-geometry`, `element-payload`, `clone`, `binding-values` | Item-model helpers, playlist row references, layer rules, geometry and payload utilities. |

```ts
import { applyThemeToElements, parsePlaylistItemReference } from '@lumacast/composition';
```

## Invariants

- There is no unified deck item, collection or library grouping: items are `Presentation` or `Lyric`, playlists are global (see `CONTEXT.md`).
- Authored text and explicit local overrides always survive a theme change; only inherited properties follow the theme.
- Domain types describe persisted shapes. Validation of untrusted input lives in `@lumacast/protocol` codecs, not here.
- Everything is re-exported whole-module from `index.ts`; if a name collides, resolve it there rather than via deep imports.

## Depends on / used by

Depends on `@lumacast/kernel`. Used by `automation`, `canvas`, `persistence-sqlite`, `playback`, `protocol`, and the Cast and Chord apps.

Tests: `tests/packages/composition/`.
