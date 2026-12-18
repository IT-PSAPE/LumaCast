import { cloneElementsWithNewIds, type GroupElementPayload, type SlideElement } from '@lumacast/composition';
import { decodeSlideElementPayloadJson } from '@lumacast/protocol';
import type { Id } from '@lumacast/kernel';
import { persistedContext } from './support';

/** Preserve ordinary payloads and re-key every child when copying a group row. */
export function cloneElementPayloadJson(json: string, type: SlideElement['type'], slideId: Id, now: string, operation: string): string {
  if (type !== 'group') return json;
  const payload = decodeSlideElementPayloadJson(json, type, persistedContext(operation, 'slide_elements.payload_json')) as GroupElementPayload;
  return JSON.stringify({ ...payload, children: cloneElementsWithNewIds(payload.children ?? [], slideId, now) });
}
