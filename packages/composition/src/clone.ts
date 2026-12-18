import { createId } from '@lumacast/kernel';
import type { Id } from '@lumacast/kernel';
import type { GroupElementPayload, SlideElement } from './domain/slide-elements';

export function cloneElement(element: SlideElement): SlideElement {
  return JSON.parse(JSON.stringify(element)) as SlideElement;
}

export function cloneElements(elements: SlideElement[]): SlideElement[] {
  return elements.map(cloneElement);
}

/**
 * Copy elements into a new owner, including every nested group child. Theme
 * references identify source theme elements and must survive the copy.
 */
export function cloneElementsWithNewIds(
  elements: readonly SlideElement[],
  slideId: Id,
  timestamp: string,
  options: { detachFromTheme?: boolean } = {},
): SlideElement[] {
  return elements.map((element) => {
    const payload = element.type === 'group'
      ? {
        ...(element.payload as GroupElementPayload),
        children: cloneElementsWithNewIds((element.payload as GroupElementPayload).children ?? [], slideId, timestamp, options),
      }
      : JSON.parse(JSON.stringify(element.payload)) as SlideElement['payload'];
    return {
      ...element, id: createId(), slideId, payload, createdAt: timestamp, updatedAt: timestamp,
      ...(options.detachFromTheme ? { sourceThemeElementId: null, themeOverrideKeys: null } : {}),
    };
  });
}
