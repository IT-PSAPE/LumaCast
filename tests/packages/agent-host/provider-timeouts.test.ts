import { afterEach, describe, expect, it, vi } from 'vitest';
import { withIdleTimeout, withRequestTimeout } from '../../../packages/agent-host/src/providers/request-timeout';
import { classifySdkError, toolCallPart } from '../../../packages/agent-host/src/providers/sdk-shared';
import { ProviderError } from '../../../packages/agent-host/src/providers/types';

class AbortError extends Error {}
class AuthError extends Error {}
class DeniedError extends Error {}
class RateError extends Error {}
class MissingError extends Error {}
class ConnectionError extends Error {}
const sdk = {
  APIUserAbortError: AbortError, AuthenticationError: AuthError, PermissionDeniedError: DeniedError, RateLimitError: RateError,
  NotFoundError: MissingError, APIConnectionError: ConnectionError,
};

afterEach(() => vi.useRealTimers());

describe('Provider timeouts', () => {
  it('resets an idle deadline and latches after it expires', () => {
    vi.useFakeTimers();
    const timeout = withIdleTimeout(undefined, 100);
    vi.advanceTimersByTime(80);
    timeout.reset();
    vi.advanceTimersByTime(80);
    expect(timeout.signal.aborted).toBe(false);
    vi.advanceTimersByTime(20);
    expect(timeout.didTimeout()).toBe(true);
    expect(timeout.signal.reason).toMatchObject({ name: 'TimeoutError', message: 'Stream produced no data for 100ms' });
    timeout.reset();
    expect(vi.getTimerCount()).toBe(0);
    timeout.dispose();
  });

  it('forwards cancellation and its reason without reporting a timeout', () => {
    vi.useFakeTimers();
    const input = new AbortController();
    const timeout = withIdleTimeout(input.signal, 100);
    input.abort('cancelled');
    timeout.reset();
    vi.advanceTimersByTime(500);
    expect(timeout.signal.reason).toBe('cancelled');
    expect(timeout.didTimeout()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    timeout.dispose();
    const alreadyAborted = withIdleTimeout(input.signal, 100);
    expect(alreadyAborted.signal.reason).toBe('cancelled');
    expect(alreadyAborted.didTimeout()).toBe(false);
    alreadyAborted.dispose();
  });

  it('cleans up timers and listeners on disposal', () => {
    vi.useFakeTimers();
    const input = new AbortController();
    const timeout = withIdleTimeout(input.signal, 25);
    timeout.dispose();
    timeout.reset();
    input.abort('too late');
    vi.advanceTimersByTime(100);
    expect(timeout.signal.aborted).toBe(false);
    expect(timeout.didTimeout()).toBe(false);
    const expired = withRequestTimeout(undefined, 5);
    vi.advanceTimersByTime(5);
    expect(expired.signal.reason).toMatchObject({ message: 'Request timed out after 5ms' });
    expired.dispose();
  });
});

describe('Provider SDK error and argument mapping', () => {
  it('classifies typed, named, provider and unknown failures', () => {
    const cases = [
      [new AbortError('abort'), 'aborted'], [new AuthError('auth'), 'auth'], [new DeniedError('no access'), 'auth'],
      [new RateError('rate'), 'rate_limit'], [new MissingError('missing'), 'invalid_model'],
      [new ConnectionError('offline'), 'network'], [new ProviderError('rate_limit', 'busy'), 'rate_limit'],
      [new DOMException('cancelled', 'AbortError'), 'aborted'], [new Error('unexpected'), 'provider'], ['oops', 'provider'],
    ] as const;
    for (const [error, code] of cases) expect(classifySdkError(error, undefined, sdk)).toMatchObject({ code });
    const controller = new AbortController();
    controller.abort();
    expect(classifySdkError(new AuthError('auth'), controller.signal, sdk)).toEqual({ code: 'aborted', message: 'auth' });
  });

  it('preserves raw tool arguments and reports malformed JSON', () => {
    expect(toolCallPart('id', 'tool', '  ')).toEqual({ type: 'tool_call', id: 'id', name: 'tool', arguments: {}, rawArguments: '  ', parseError: null });
    expect(toolCallPart('id', 'tool', 'null')).toMatchObject({ arguments: null, parseError: null, rawArguments: 'null' });
    expect(toolCallPart('id', 'tool', '{bad')).toMatchObject({ arguments: null, parseError: expect.any(String), rawArguments: '{bad' });
  });
});
