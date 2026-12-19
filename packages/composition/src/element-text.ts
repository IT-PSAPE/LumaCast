import type { GroupElementPayload, SlideElement, TextElementPayload } from './domain/slide-elements';
import { richBodyToText } from './rich-text/serialize';

/**
 * Read visible text in scene order. Groups retain their children in painting
 * order, and hiding a group also hides every descendant.
 */
export function slideElementsText(elements: readonly SlideElement[]): string {
  const lines: string[] = [];
  const visit = (items: readonly SlideElement[]) => {
    for (const element of items) {
      if (element.payload.visible === false) continue;
      if (element.type === 'group') {
        visit((element.payload as GroupElementPayload).children ?? []);
      } else if (element.type === 'text') {
        const payload = element.payload as TextElementPayload;
        const text = payload.format === 'rich' && payload.richBody ? richBodyToText(payload.richBody) : payload.text ?? '';
        if (text.trim().length > 0) lines.push(text);
      }
    }
  };
  visit(elements);
  return lines.join('\n');
}
