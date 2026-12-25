import { ProviderError } from './types';
import type { AssistantPart, ProviderErrorCode, ProviderPicture } from './types';

type ErrorClass = abstract new (...args: never[]) => Error;

/** The error classes the Anthropic and OpenAI SDKs both expose under these names. */
export interface SdkErrorClasses {
  APIUserAbortError: ErrorClass;
  AuthenticationError: ErrorClass;
  PermissionDeniedError: ErrorClass;
  RateLimitError: ErrorClass;
  NotFoundError: ErrorClass;
  APIConnectionError: ErrorClass;
}

/** Codes providers put in an error body, whatever its HTTP status, for a model they don't offer. */
const UNKNOWN_MODEL_CODES: ReadonlySet<string> = new Set(['model_not_found', 'ModelError', 'model_not_available']);
/** OpenCode Zen answers a spent balance with the 401 it also uses for a bad key. */
const LIMIT_TYPES = /^(CreditsError|\w*(Usage|Rate)?LimitError)$/;
const DROPPED_CONNECTION = /^(E(CONN|HOST|NET|PIPE|TIMEDOUT|AI_)|UND_ERR_)/;

/**
 * What the body of a refused request says went wrong, when its HTTP status
 * alone would name the wrong cause. `body` is whatever the provider sent.
 */
export function errorCodeFromBody(status: number | undefined, body: string, codes: readonly unknown[] = []): ProviderErrorCode | null {
  if (codes.some((code) => typeof code === 'string' && LIMIT_TYPES.test(code))) return 'rate_limit';
  if (codes.some((code) => typeof code === 'string' && UNKNOWN_MODEL_CODES.has(code))) return 'invalid_model';
  if (status !== 400) return null;
  // Google refuses a bad key with a 400.
  if (/API_KEY_INVALID|valid API key|API key (not valid|not found|expired)/i.test(body)) return 'auth';
  if (/not a valid model|model\b.{0,80}\b(does not exist|not found|not supported)/i.test(body)) return 'invalid_model';
  return null;
}

/** Something is wrong with this picture, or with how many there are. Another one could be fine. */
const BAD_PICTURE = /exceed|too (many|large|big)|m(ax|in)imum|up to|at most|(more|less) than|\b(one|\d+) (image|picture)|base64|\bmime\b|data url|\burls?\b|format|corrupt|dimension|resolution|pixel|\bsize\b|\b(png|jpe?g|gif|webp|tiff|heic)\b/i;

/** Whether a provider refused a request because its model takes no pictures. Each says so in its own words, with no code for it. */
export function refusesPictures(message: string): boolean {
  if (/unknown variant .?image_url|content (must be|should be|is not) a (valid )?string/i.test(message)) return true;
  // Without the HTTP status in front: "400 image…" is not about 400 images.
  if (BAD_PICTURE.test(message.replace(/^\d{3} /, ''))) return false;
  return /\b(image|vision|multi-?modal|image_url|input_image|inline_?data)/i.test(message)
    && /(\b(not|only|no|cannot)|n[’']t)\b.{0,80}\b(support|allow|accept|take|enabled?|endpoints?)|\bunsupported (content|input|message)\b/i.test(message);
}

export function pictureUrl({ mimeType, data }: ProviderPicture): string {
  return `data:${mimeType};base64,${data}`;
}

/** A request that lost its connection part-way surfaces as a bare `fetch` error, not an SDK one. */
export function isConnectionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error instanceof TypeError && /^(terminated|fetch failed|network error)$/i.test(error.message)) return true;
  const code = (error as NodeJS.ErrnoException).code;
  return (typeof code === 'string' && DROPPED_CONNECTION.test(code)) || isConnectionError(error.cause);
}

export function classifySdkError(error: unknown, signal: AbortSignal | undefined, sdk: SdkErrorClasses): { code: ProviderErrorCode; message: string } {
  const message = error instanceof Error ? error.message : String(error);
  if ((signal?.aborted ?? false) || error instanceof sdk.APIUserAbortError || (error instanceof Error && error.name === 'AbortError')) {
    return { code: 'aborted', message };
  }
  if (error instanceof ProviderError) return { code: error.code, message };
  const { status, code, type, error: body } = (error ?? {}) as { status?: number; code?: unknown; type?: unknown; error?: { type?: unknown; error?: { type?: unknown } } };
  const fromBody = errorCodeFromBody(status, message, [code, type, body?.type, body?.error?.type]);
  if (fromBody) return { code: fromBody, message };
  if (error instanceof sdk.AuthenticationError || error instanceof sdk.PermissionDeniedError) return { code: 'auth', message };
  if (error instanceof sdk.RateLimitError) return { code: 'rate_limit', message };
  if (error instanceof sdk.NotFoundError) return { code: 'invalid_model', message };
  if (error instanceof sdk.APIConnectionError || isConnectionError(error)) return { code: 'network', message };
  return { code: 'provider', message };
}

/**
 * Builds the finished tool call from the exact argument string the model streamed. A tool with an empty input
 * schema can stream no arguments at all, which counts as `{}` rather than a parse failure.
 */
export function toolCallPart(id: string, name: string, rawArguments: string): Extract<AssistantPart, { type: 'tool_call' }> {
  if (rawArguments.trim().length === 0) return { type: 'tool_call', id, name, arguments: {}, rawArguments, parseError: null };
  try {
    return { type: 'tool_call', id, name, arguments: JSON.parse(rawArguments) as unknown, rawArguments, parseError: null };
  } catch (error) {
    return { type: 'tool_call', id, name, arguments: null, rawArguments, parseError: error instanceof Error ? error.message : String(error) };
  }
}
