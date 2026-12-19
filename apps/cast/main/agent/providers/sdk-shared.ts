import { ProviderError } from './types';
import type { AssistantPart, ProviderErrorCode } from './types';

type ErrorClass = abstract new (...args: never[]) => Error;

/** The error classes the Anthropic and OpenAI SDKs both expose under these names. */
export interface SdkErrorClasses {
  APIUserAbortError: ErrorClass;
  AuthenticationError: ErrorClass;
  RateLimitError: ErrorClass;
  NotFoundError: ErrorClass;
  APIConnectionError: ErrorClass;
}

export function classifySdkError(error: unknown, signal: AbortSignal | undefined, sdk: SdkErrorClasses): { code: ProviderErrorCode; message: string } {
  const message = error instanceof Error ? error.message : String(error);
  if ((signal?.aborted ?? false) || error instanceof sdk.APIUserAbortError || (error instanceof Error && error.name === 'AbortError')) {
    return { code: 'aborted', message };
  }
  if (error instanceof ProviderError) return { code: error.code, message };
  if (error instanceof sdk.AuthenticationError) return { code: 'auth', message };
  if (error instanceof sdk.RateLimitError) return { code: 'rate_limit', message };
  if (error instanceof sdk.NotFoundError) return { code: 'invalid_model', message };
  if (error instanceof sdk.APIConnectionError) return { code: 'network', message };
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
