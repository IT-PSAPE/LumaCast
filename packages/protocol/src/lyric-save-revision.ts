import type { Lyric, Slide, SlideElement } from '@lumacast/composition';

export const LYRIC_SAVE_CONFLICT_MESSAGE = 'This lyric changed elsewhere. Reopen it before saving.';

/** Media paths are replaced by capabilities in the renderer. Timestamps still
 * detect changes to those paths without sending either form in the revision. */
function revisionElement(element: SlideElement): unknown {
  const payload = element.payload;
  if ((element.type === 'image' || element.type === 'video') && 'src' in payload) {
    const { src: _src, ...rest } = payload;
    void _src;
    return { ...element, payload: rest };
  }
  if (element.type === 'group' && 'children' in payload) {
    return { ...element, payload: { ...payload, children: payload.children.map(revisionElement) } };
  }
  return element;
}

/**
 * Describes the stored lyric at the time the editor opened. Use stored elements,
 * never resolved theme elements or media URLs, which can differ in the renderer.
 */
export function lyricSaveRevision(
  lyric: Lyric,
  slides: readonly Slide[],
  elementsBySlideId: ReadonlyMap<string, readonly SlideElement[]>,
): string {
  const ordered = [...slides].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  return JSON.stringify([
    lyric.id, lyric.title, lyric.themeId ?? null, lyric.blankSlideMode ?? 'none', lyric.updatedAt,
    ordered.map((slide) => {
      const background = slide.background;
      const safeBackground = background?.type === 'image' || background?.type === 'video'
        ? { ...background, src: undefined }
        : background;
      return [
        { ...slide, background: safeBackground },
        [...(elementsBySlideId.get(slide.id) ?? [])].sort((a, b) => a.id.localeCompare(b.id)).map(revisionElement),
      ];
    }),
  ]);
}
