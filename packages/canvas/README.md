# @lumacast/canvas

The Konva-based slide stage: rendering a resolved scene, the interactive editor (selection, transform, snapping, marquee, inline text editing, media crop) and the media caches behind them. This is the only package that imports `konva`.

## Public API (`src/index.ts`)

Everything an app shell needs is re-exported from the root; the architecture checker fails deep imports.

| Area | Exports |
| --- | --- |
| Editor sources | `EditorWorkbenchMode`, `ItemEditorSource`, `OverlayEditorSource`, `ThemeEditorSource`, `StageEditorSource`, `isEditorWorkbenchMode`: what the stage is editing. |
| Stage components and hooks | `SceneOutputStage`, `SceneSlideBackground`, `useSceneStageEditor`, viewport controllers, draft buffer, marquee and media-crop hooks. |
| Geometry and layout | `resolveSnap`, `resolveTransformSnap`, `collectMarqueeHits`, `scaleGroupChildren`, `resolveMediaFit`, `resolveMediaCover`, text measurement and auto-fit helpers. |
| Caches | `warmImage`, `retainImage`, `peekImageEntry`, `getImageCacheStats`, `subscribeImageCacheStats`; `useKVideo` for video layers. |

```tsx
import { warmImage, retainImage } from '@lumacast/canvas';

const handle = retainImage(src); // release on unmount
```

## Invariants and lifetimes

- Heavy imperative state is module-scoped on purpose: `image-cache.ts` is bounded at 128 entries and 96 MB with refcounts and soft pins, and evicted state is surfaced to handles so layers show a placeholder instead of a stale bitmap.
- `use-k-video.ts` holds video entries released by symmetric `removeEventListener` cleanup on unmount; a layer that never unmounts keeps its entry.
- Text drawn on the canvas and text edited inline must use the same layout (`prepareRichLayout`), so the editing DOM never shifts the result (ADR-0032).
- Rendering is driven by the `ResolvedRenderScene` from `@lumacast/composition`; the stage never reads persistence.

## Depends on / used by

Depends on `@lumacast/composition`, `kernel`, `protocol`, `selection`, `react`, `konva`. Used by `apps/cast` (editor and output) and `apps/chord` (preview).

Tests: `tests/packages/canvas/` (jsdom).
