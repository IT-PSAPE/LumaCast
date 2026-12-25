import type { ProviderPicture } from '@lumacast/agent-host';
import { AGENT_PICTURE_TYPES } from '@lumacast/agent-model';

/**
 * A render comes from the window as a `dataUrl` among the ids it shows. This
 * takes it out, for the chat and for other apps alike: a model looks at a
 * picture, and would only read a wall of letters. Anything else is unchanged.
 */
export function takePicture(result: unknown): { result: unknown; picture: ProviderPicture | null } {
  if (typeof result !== 'object' || result === null || !('dataUrl' in result)) return { result, picture: null };
  const { dataUrl, ...rest } = result;
  const [, type, data] = (typeof dataUrl === 'string' && /^data:([^;,]+);base64,([\s\S]+)$/.exec(dataUrl)) || [];
  const mimeType = AGENT_PICTURE_TYPES.find((known) => known === type);
  return mimeType && data ? { result: rest, picture: { mimeType, data } } : { result, picture: null };
}
