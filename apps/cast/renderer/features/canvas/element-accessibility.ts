import type { SlideElement, TextElementPayload } from '@lumacast/composition';
import { compactText } from '../../utils/slides';

const TYPE_LABELS: Record<SlideElement['type'], string> = {
  text: 'Text',
  image: 'Image',
  video: 'Video',
  shape: 'Shape',
  group: 'Group',
};

/**
 * The screen-reader name of a slide element: "Text element: Hello wor…", or
 * just "Shape element" when there is nothing more specific to say. A custom
 * layer name (set in the layers panel) wins over the text content.
 */
export function describeElement(element: SlideElement): string {
  const base = `${TYPE_LABELS[element.type] ?? 'Slide'} element`;
  const custom = element.payload?.name?.trim();
  let detail = custom ? compactText(custom, 40) : '';
  if (!detail && element.type === 'text') {
    detail = compactText(String((element.payload as TextElementPayload | undefined)?.text ?? ''), 40);
  }
  const flags = [element.payload?.locked === true ? 'locked' : '', element.payload?.visible === false ? 'hidden' : ''].filter(Boolean);
  return `${detail ? `${base}: ${detail}` : base}${flags.length > 0 ? ` (${flags.join(', ')})` : ''}`;
}

/** Position/size sentence announced after a keyboard move or resize. */
export function describeGeometry(element: SlideElement): string {
  return `${describeElement(element)}, position ${Math.round(element.x)}, ${Math.round(element.y)}, size ${Math.round(element.width)} by ${Math.round(element.height)}`;
}

/** The polite announcement for a selection change. */
export function describeSelection(elements: SlideElement[], selectedIds: readonly string[]): string {
  const selected = elements.filter((element) => selectedIds.includes(element.id));
  if (selected.length === 0) return 'Selection cleared';
  if (selected.length > 1) return `${selected.length} elements selected`;
  const index = elements.findIndex((element) => element.id === selected[0].id);
  return `${describeElement(selected[0])}, selected, ${index + 1} of ${elements.length}`;
}
