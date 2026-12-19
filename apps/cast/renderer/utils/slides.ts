import type { MediaAsset, OverlayAnimation, Slide, SlideElement } from '@lumacast/composition';
import type { SlideVisualState } from '../types/ui';
import { LAYER_ORDER } from '../types/ui';
import { isAvContainer, isAvContainerMime, MEDIA_FILE_EXTENSIONS, mediaFileExtension } from '../../shared/media-file-kinds';
export { clamp } from './math';

export function sortSlides(slides: Slide[]): Slide[] {
  return slides.slice().sort((a, b) => a.order - b.order);
}

export function sortElements(elements: SlideElement[]): SlideElement[] {
  return elements.slice().sort((a, b) => {
    const layerDiff = LAYER_ORDER[a.layer] - LAYER_ORDER[b.layer];
    if (layerDiff !== 0) return layerDiff;
    return a.zIndex - b.zIndex;
  });
}

export function compactText(value: string, maxLength: number): string {
  const cleaned = value.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, maxLength - 1)}\u2026`;
}

export interface SlideTextDetails {
  textElement: SlideElement | null;
  text: string;
  primaryLine: string;
  secondaryLine: string;
}

export function slideTextDetails(elements: SlideElement[]): SlideTextDetails {
  const textElement = elements.find((el) => el.type === 'text' && 'text' in el.payload) ?? null;
  if (!textElement || !('text' in textElement.payload)) {
    return { textElement: null, text: '', primaryLine: 'No text content', secondaryLine: '' };
  }

  const raw = String(textElement.payload.text ?? '');
  const lines = raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const primaryLine = lines[0] ?? 'No text content';
  const secondaryLine = lines.slice(1).join(' ');
  return { textElement, text: raw, primaryLine, secondaryLine };
}

export function getSlideVisualState(index: number, liveSlideIndex: number, currentSlideIndex: number, elements: SlideElement[]): SlideVisualState {
  if (index === liveSlideIndex) return 'live';
  if (index === currentSlideIndex) return 'selected';
  if (elements.length === 0) return 'warning';
  return 'queued';
}

export function detectMediaFileType(file: Pick<File, 'type' | 'name'>): MediaAsset['type'] | null {
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('video/')) return 'video';
  if (file.type.startsWith('audio/')) return 'audio';
  const extension = mediaFileExtension(file.name);
  if (MEDIA_FILE_EXTENSIONS.image.includes(extension)) return 'image';
  if (MEDIA_FILE_EXTENSIONS.audio.includes(extension) && ['m4a', 'm4b', 'ogg'].includes(extension)) return 'audio';
  if (MEDIA_FILE_EXTENSIONS.video.includes(extension)) return 'video';
  if (MEDIA_FILE_EXTENSIONS.audio.includes(extension)) return 'audio';
  return null;
}

/** Container files are candidates for either kind until main inspects their tracks. */
export function isMediaFileCandidate(file: Pick<File, 'type' | 'name'>, kind: MediaAsset['type']): boolean {
  return detectMediaFileType(file) === kind
    || ((kind === 'audio' || kind === 'video') && (isAvContainer(file.name) || isAvContainerMime(file.type)));
}

/** Keep only files for the current media bin or picker when a drop is mixed. */
export function filterMediaFiles(files: Iterable<File>, kind: MediaAsset['type']): File[] {
  return Array.from(files).filter((file) => isMediaFileCandidate(file, kind));
}

/**
 * Builds the *import capability* form of a media source: the encoded path of a
 * file the user just selected in a dialog or dropped on the window, addressed
 * to main so it can be persisted.
 *
 * This is not a renderable URL (issue #159). The `cast-media:` protocol handler
 * only serves opaque managed media ids minted by main, so fetching this string
 * is denied; the renderable source for a persisted asset is the `src` main
 * returns on the asset itself. Pass the result of this function to an IPC
 * mutation and render what comes back.
 *
 * The scheme prefix is overridable via `window.__castMediaBase`, a global the
 * browser-preview shim (tool/browser-preview/shim.ts) sets before this module
 * evaluates. The Electron app never sets that global, so `CAST_MEDIA_BASE`
 * resolves to the literal `cast-media://` prefix and this function's behavior
 * there is byte-identical to before.
 */
const CAST_MEDIA_BASE: string =
  (globalThis as { __castMediaBase?: string }).__castMediaBase ?? 'cast-media://';

export function castMediaSrc(filePath: string): string {
  return `${CAST_MEDIA_BASE}${encodeURIComponent(filePath)}`;
}

export function parseNumber(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}


interface OverlayDefaultOptions {
  animationKind?: OverlayAnimation['kind'];
  durationMs?: number;
  autoClearDurationMs?: number | null;
}

export function getOverlayDefaults(options: OverlayDefaultOptions = {}) {
  return {
    name: 'New Overlay',
    elements: [],
    animation: {
      kind: options.animationKind ?? 'dissolve',
      durationMs: options.durationMs ?? 400,
      autoClearDurationMs: options.autoClearDurationMs ?? null,
    },
  };
}
