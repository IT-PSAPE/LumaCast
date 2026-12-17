# ADR-0148: Lyrics save in one transaction

## Status

Accepted

## Date

2026-12-17

## Context

The lyric editor saved a song as a loop of per-slide calls: `createSlide` for
each new slide, `updateElementsBatch` and `createElementsBatch` for text,
`deleteSlide` for each removed slide, `setSlideOrder` for each moved slide, and
`setLyricBlankSlides`. Each call was its own IPC round trip and its own
transaction. A failure partway left a half-saved song, and a 100-slide song
cost hundreds of calls.

## Decision

`saveLyric(input)` is one repository operation, exposed as `castApi.saveLyric`
(channel `cast:saveLyric`), that creates or updates a whole lyric in a single
SQLite transaction. If any step throws, nothing is written.

```ts
interface LyricSaveInput {
  lyricId?: Id | null;            // null or omitted creates
  title: string;                  // trimmed, empty becomes 'New Lyric'
  themeId: Id | null;
  blankSlideMode: LyricBlankSlideMode;
  slides: { id?: Id | null; text?: string; textElementId?: Id }[]; // complete, ordered
  playlistId?: Id | null;         // new lyrics only
  position?: number;              // new lyrics only
}
interface LyricSaveResult { itemId: Id; patch: SnapshotPatch }
```

- `slides` is the whole list. Stored slides left out are deleted with their
  elements, exactly as `deleteSlide` does (it touches nothing else). Every id
  must belong to the lyric and appear once. Final `order_index` is 0..n-1.
- A changed theme goes through `applyThemeToItem` (or `detachThemeFromItem` for
  none) inside the same transaction; an unchanged theme leaves the link and
  local overrides alone. Removals run first so the theme change rewrites less.
- A slide's lyric text is its first top-level text element in the resolved
  view (ADR-0026). When that element has no stored row it is stored under its
  derived id. A plain text write replaces rich content (`format` becomes
  `plain`, `richBody` is dropped), and `themeOverrideKeys` stay as they were.
  Retained slides omit `text` when unchanged, preserving their authored payloads.
  An edit on an unchanged theme can identify the resolved `textElementId`.
  A missing or foreign identity is rejected. New slides require `text`.
- Switching themes carries the resolved authored text and its formatting into
  the new text elements. Unmatched stored text remains as local elements.
  Unstored inherited text is discarded unless it is the primary lyric.
- New slides on a themed lyric take the theme's size, background and elements,
  with the slide's text in the first text element. Unthemed slides, and kept
  slides with text but no text element, get `createLyricTextElement`, whose
  box is `DEFAULT_LYRIC_TEXT_BOX` in `@lumacast/composition`, the one source the
  renderer measures and previews with.
- The patch lists every touched row; deleted and recreated ids appear only as
  upserts. It is built inside the transaction.
- The decoder rejects an empty `slides`, unknown keys, and `playlistId` or
  `position` together with `lyricId`.

## Consequences

- One call, one patch, one undo step; no half-saved lyrics.
- There is no per-slide progress to report, so the interface shows a plain
  saving state.
- The item creation dialog and the lyric editor can share one path.
- `createSlide`, `deleteSlide` and `setSlideOrder` stay for single-slide edits.
