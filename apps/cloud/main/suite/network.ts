// What LumaCloud does when a request fails: which failures are worth another
// try, how long to wait first, and the words the user sees. Requests are GETs
// of immutable release data, so repeating one is always safe.
import { formatBytes } from '@lumacast/kernel';

/** GitHub could not be reached, or stopped answering. `cause` keeps the technical reason for the log. */
export class NetworkError extends Error {
  readonly code = 'network';
  constructor(
    message: string,
    cause?: unknown,
    /** False when another try would end the same way. */
    readonly transient = true,
  ) {
    super(message, { cause });
    this.name = 'NetworkError';
  }
}

export class HttpError extends Error {
  readonly code = 'http';
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export class DiskFullError extends Error {
  readonly code = 'disk-full';
  constructor(needed: number, free: number | null) {
    super(free === null ? 'There is not enough space on this disk for the download.' : `The download needs ${formatBytes(needed)}, but this disk has only ${formatBytes(free)} free.`);
    this.name = 'DiskFullError';
  }
}

const UNREACHABLE = 'LumaCloud could not reach GitHub. Check the internet connection.';
const UNVERIFIED = "LumaCloud could not verify GitHub's identity. This network may be inspecting secure connections.";
const STALLED = 'GitHub stopped responding. Check the internet connection.';

/** What `response` means for the user, or null when it succeeded. */
export function httpFailure(response: Response, what: string): HttpError | null {
  if (response.ok) return null;
  const { status } = response;
  if (status === 429 || (status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) {
    const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000;
    const when = reset > Date.now() ? ` Try again after ${new Date(reset).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}.` : ' Try again later.';
    return new HttpError(status, `GitHub is limiting requests from this network.${when}`);
  }
  if (status >= 500) return new HttpError(status, `GitHub is having trouble right now (${status}). Try again in a few minutes.`);
  return new HttpError(status, `${what} failed: ${status} ${response.statusText}`.trimEnd());
}

const SYSTEM_NETWORK_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ENETDOWN', 'ENETUNREACH', 'EHOSTUNREACH', 'EHOSTDOWN', 'ENETRESET', 'EADDRNOTAVAIL', 'EPROTO',
]);

/** Failures inside undici, the TLS connection (a damaged record) and the HTTP parser. */
const CONNECTION_CODE = /^(UND_ERR_|ERR_SSL_|HPE_)/;
/** OpenSSL and Node name certificate failures this way: CERT_HAS_EXPIRED, UNABLE_TO_VERIFY_LEAF_SIGNATURE, ERR_TLS_…. */
const CERTIFICATE_CODE = /CERT|UNABLE_TO_|^ERR_TLS_/;

/**
 * fetch reports a failed connection as a TypeError whose cause carries a system
 * or undici (`UND_ERR_…`) code. A TypeError without one is a bug, not the network.
 */
export function asNetworkError(error: unknown): unknown {
  if (!(error instanceof Error) || error instanceof NetworkError) return error;
  for (const candidate of [error, error.cause]) {
    const code = (candidate as { code?: unknown } | undefined)?.code;
    if (typeof code !== 'string') continue;
    if (CERTIFICATE_CODE.test(code)) return new NetworkError(UNVERIFIED, candidate, false);
    if (SYSTEM_NETWORK_CODES.has(code) || CONNECTION_CODE.test(code)) return new NetworkError(UNREACHABLE, candidate);
  }
  return error;
}

export function isTransient(error: unknown): boolean {
  if (error instanceof NetworkError) return error.transient;
  return error instanceof HttpError && (error.status === 408 || error.status >= 500);
}

/** Resolves after `ms`; rejects with the signal's reason as soon as it aborts. */
export function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason as Error);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal!.reason as Error);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Aborts when nothing has happened for `idleMs`: a transfer of any length may
 * take its time, but not stand still. Call `beat` whenever data arrives.
 */
export function createWatchdog(idleMs: number, signal?: AbortSignal): { signal: AbortSignal; beat: () => void; stop: () => void } {
  const controller = new AbortController();
  const onAbort = (): void => controller.abort(signal!.reason);
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new NetworkError(STALLED)), idleMs);
  return {
    signal: controller.signal,
    beat: () => void timer.refresh(),
    stop: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
  };
}

const REQUEST_IDLE_MS = 20_000;
/** The waits between three tries at one small request. */
const REQUEST_DELAYS_MS: readonly number[] = [500, 2_000];

async function readBounded(response: Response, maxBytes: number, beat: () => void): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    beat();
    length += chunk.byteLength;
    if (length > maxBytes) throw new Error(`The response is larger than ${formatBytes(maxBytes)}`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Reads one small response whole. Gives up on a request that stands still, tries
 * again after a connection or server failure, and never reads past `maxBytes`.
 */
export async function requestBytes(options: {
  request: (signal: AbortSignal) => Promise<Response>;
  /** Names the request in an unexpected failure, e.g. "Downloading latest.yml". */
  what: string;
  maxBytes: number;
  signal?: AbortSignal;
  delaysMs?: readonly number[];
  idleMs?: number;
}): Promise<{ bytes: Uint8Array; headers: Headers }> {
  const delays = options.delaysMs ?? REQUEST_DELAYS_MS;
  for (let attempt = 0; ; attempt += 1) {
    const watchdog = createWatchdog(options.idleMs ?? REQUEST_IDLE_MS, options.signal);
    try {
      const response = await options.request(watchdog.signal);
      watchdog.beat();
      const failure = httpFailure(response, options.what);
      if (failure) {
        await response.body?.cancel().catch(() => {});
        throw failure;
      }
      return { bytes: await readBounded(response, options.maxBytes, watchdog.beat), headers: response.headers };
    } catch (raw) {
      options.signal?.throwIfAborted();
      const error = watchdog.signal.aborted ? watchdog.signal.reason : asNetworkError(raw);
      if (!isTransient(error) || attempt >= delays.length) throw error;
      await wait(delays[attempt]!, options.signal);
    } finally {
      watchdog.stop();
    }
  }
}
