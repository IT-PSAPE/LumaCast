import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { JsonRequestLimitError, readBoundedJsonRequest } from '@lumacast/desktop';
import { SESSION_PROTOCOL_VERSION, type Decoder } from '@lumacast/protocol';
import { RateLimiter, ReplayGuard } from './guards';
import {
  createEphemeralKey, deriveChannelKeys, digest, memberIdOf, randomToken, sign, verify,
  type ChannelKeys, type SessionIdentity,
} from './identity';
import {
  MEDIA_FILE_NAME, context, decodeContinued, decodeDialerHello, decodeJoinCommit, decodeProbeRequest, decodeSignedText,
  type JoinCommit, type ProbeReply, type SignedText,
} from './wire';

export const PATHS = {
  join: '/session/join',
  reveal: '/session/reveal',
  probe: '/session/probe',
  channel: '/session/channel',
  /** Not in 0.6.2 and before, which answer that there is nothing here. */
  continued: '/session/continued',
  media: '/media/',
} as const;
export const HELLO_HEADER = 'x-lumacast-hello';
export const SIGNATURE_HEADER = 'x-lumacast-signature';
export const MEMBER_HEADER = 'x-lumacast-member';
export const TIME_HEADER = 'x-lumacast-time';
export const NONCE_HEADER = 'x-lumacast-nonce';
export const UPGRADE_PROTOCOL = 'lumacast-session';

const SMALL_BODY = { maxBytes: 8 * 1024, maxBatchMessages: 1, maxElements: 64, maxDepth: 4 };
const MEDIA_WINDOW_MS = 30_000;
const MAX_CONNECTIONS = 256;
/** Half of them, so one machine that holds connections open cannot keep everybody else out. */
const MAX_CONNECTIONS_PER_ADDRESS = 128;
const IDLE_MS = 30_000;
const MAX_UPLOADS_PER_MEMBER = 4;

/** An answer other than success. The message is for the other machine's operator. */
export class Refusal extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'Refusal';
  }
}

export interface IncomingChannel {
  memberId: string;
  publicKey: string;
  address: string;
  socket: Duplex;
  head: Buffer;
  keys: ChannelKeys;
  /** The dialer proves its identity by signing this in its first encrypted message. */
  transcript: Buffer;
}

export interface NodeServerOptions {
  identity: SessionIdentity;
  sessionId: string;
  bindAddress: string;
  port: number;
  onPortChange?(port: number): void;
  maxUploadBytes: number;
  /** How often another machine asks again. */
  retryMs: number;
  now(): number;
  /** The host's clock, which signed media requests are timed against. */
  sessionNow(): number;
  /** The key of somebody in the roster. */
  rosterKey(memberId: string): string | null;
  /** The key of somebody who may open a channel: in the roster, or asking to join. */
  channelKey(memberId: string): string | null;
  isHosting(): boolean;
  joinCommit(request: JoinCommit, address: string): object;
  joinReveal(request: SignedText, address: string): void;
  probe(from: { id: string; known: boolean; fresh: boolean; hosting: boolean; address: string; port: number }): Omit<ProbeReply, 'nonce'>;
  onChannel(channel: IncomingChannel): void;
  /** A member's operator chose to go on without this host. */
  continued(from: { id: string; address: string; port: number }): void;
  libraryFile(fileName: string): Promise<string | null>;
  receiveMedia(fileName: string, body: AsyncIterable<Uint8Array>, limitBytes: number): Promise<void>;
}

export function channelTranscript(dialerHello: string, listenerHello: string): Buffer {
  return digest('channel-transcript', dialerHello, listenerHello);
}

export function mediaRequestParts(request: {
  sessionId: string; to: string; from: string; method: string; path: string; range: string; length: string; time: string; nonce: string;
}): string[] {
  const { sessionId, to, from, method, path, range, length, time, nonce } = request;
  return [sessionId, to, from, method, path, range, length, time, nonce];
}

function remoteAddress(request: http.IncomingMessage): string {
  return (request.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
}

function header(request: http.IncomingMessage, name: string): string {
  const value = request.headers[name];
  return typeof value === 'string' ? value : '';
}

function parseRange(value: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(value);
  if (!match || size === 0 || (!match[1] && !match[2])) return null;
  const last = size - 1;
  if (!match[1]) return Number(match[2]) === 0 ? null : { start: Math.max(0, size - Number(match[2])), end: last };
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), last) : last;
  return start > last || end < start ? null : { start, end };
}

/** One per machine, only while it is in a session. Everything here faces the local network. */
export class NodeServer {
  private readonly server: http.Server;
  private readonly sockets = new Map<Duplex, string>();
  private readonly uploads = new Map<string, number>();
  /** Everything an unadmitted machine can cause: join requests and questions. */
  private readonly joinLimit = new RateLimiter(60_000, 6, 20);
  private readonly probeLimit: RateLimiter;
  private readonly helloLimit: RateLimiter;
  private readonly replay = new ReplayGuard(MEDIA_WINDOW_MS, 50_000);
  private boundPort = 0;

  constructor(private readonly options: NodeServerOptions) {
    this.probeLimit = new RateLimiter(options.retryMs, 20, 100);
    this.helloLimit = new RateLimiter(options.retryMs, 20, 100);
    this.server = http.createServer({ maxHeaderSize: 16 * 1024, headersTimeout: 10_000, requestTimeout: 0 });
    this.server.maxConnections = MAX_CONNECTIONS;
    this.server.timeout = IDLE_MS;
    this.server.on('connection', (socket) => {
      const address = socket.remoteAddress ?? '';
      if ([...this.sockets.values()].filter((other) => other === address).length >= MAX_CONNECTIONS_PER_ADDRESS) {
        socket.destroy();
        return;
      }
      this.sockets.set(socket, address);
      socket.once('close', () => this.sockets.delete(socket));
    });
    this.server.on('request', (request, response) => void this.handle(request, response));
    // An upload waits to be told to go ahead, so a refusal arrives before the file does.
    this.server.on('checkContinue', (request, response) => void this.handle(request, response));
    this.server.on('upgrade', (request, socket, head) => {
      socket.on('error', () => socket.destroy());
      try {
        this.upgrade(request, socket, head);
      } catch (error) {
        const { status, message } = error instanceof Refusal ? error : new Refusal(400, 'Bad request');
        // No timeout applies to an upgraded socket, so a peer that never closes its side would hold it for ever.
        socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nconnection: close\r\ncontent-type: text/plain\r\ncontent-length: ${Buffer.byteLength(message)}\r\n\r\n${message}`, () => socket.destroy());
      }
    });
  }

  get port(): number {
    return this.boundPort;
  }

  async listen(): Promise<void> {
    try {
      await this.bind(this.options.port);
    } catch (error) {
      if (this.options.port === 0 || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
      await this.bind(0);
    }
    this.boundPort = (this.server.address() as AddressInfo).port;
    this.server.on('error', () => undefined);
    this.options.onPortChange?.(this.boundPort);
  }

  private bind(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen({ port, host: this.options.bindAddress }, () => {
        this.server.off('error', reject);
        resolve();
      });
    });
  }

  async close(): Promise<void> {
    if (!this.server.listening) return;
    const closed = new Promise<void>((resolve) => this.server.close(() => resolve()));
    this.options.onPortChange?.(0);
    for (const socket of this.sockets.keys()) socket.destroy();
    await closed;
  }

  private async handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    response.on('error', () => undefined);
    try {
      // No LumaCast sends an Origin, so this is a web page reaching into the local network.
      if (request.headers.origin !== undefined) throw new Refusal(403, 'Forbidden');
      const path = request.url ?? '/';
      if (path.startsWith(PATHS.media)) {
        await this.media(request, response, path);
        return;
      }
      if (request.method !== 'POST') throw new Refusal(404, 'Not found');
      const address = remoteAddress(request);
      if (path === PATHS.join) {
        this.requireHost();
        if (!this.joinLimit.take(address, this.options.now())) throw new Refusal(429, 'Too many requests to join. Try again in a minute.');
        const commit = await this.readBody(request, decodeJoinCommit);
        if (commit.version !== SESSION_PROTOCOL_VERSION) throw new Refusal(426, 'The host runs a different version of LumaCast.');
        if (commit.sessionId !== this.options.sessionId || commit.hostId !== this.options.identity.id) throw new Refusal(404, 'That session has ended.');
        this.requireHost();
        this.reply(response, 'join-offer', this.options.joinCommit(commit, address));
      } else if (path === PATHS.reveal) {
        this.requireHost();
        this.options.joinReveal(await this.readBody(request, decodeSignedText), address);
        response.writeHead(204).end();
      } else if (path === PATHS.probe) {
        if (!this.probeLimit.take(address, this.options.now())) throw new Refusal(429, 'Too many requests');
        this.reply(response, 'probe-reply', this.probe(await this.readBody(request, decodeSignedText), address));
      } else if (path === PATHS.continued) {
        if (!this.probeLimit.take(address, this.options.now())) throw new Refusal(429, 'Too many requests');
        this.continued(await this.readBody(request, decodeSignedText), address);
        response.writeHead(204).end();
      } else {
        throw new Refusal(404, 'Not found');
      }
    } catch (error) {
      this.refuse(request, response, error);
    }
  }

  private requireHost(): void {
    if (!this.options.isHosting()) throw new Refusal(409, 'This machine is not hosting.');
  }

  private refuse(request: http.IncomingMessage, response: http.ServerResponse, error: unknown): void {
    if (response.headersSent) {
      response.destroy();
      return;
    }
    const refusal = error instanceof Refusal ? error
      : error instanceof JsonRequestLimitError ? new Refusal(error.status, error.message) : new Refusal(400, 'Bad request');
    // The rest of a refused body is not worth reading, but the answer has to arrive first.
    response.writeHead(refusal.status, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' });
    response.end(refusal.message, () => request.socket.destroySoon());
  }

  private async readBody<T>(request: http.IncomingMessage, decode: Decoder<T>): Promise<T> {
    return decode(await readBoundedJsonRequest(request, SMALL_BODY), context('request'));
  }

  private reply(response: http.ServerResponse, label: string, value: object): void {
    const body = JSON.stringify(value);
    const signed: SignedText = { body, signature: sign(this.options.identity, label, this.options.sessionId, body) };
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(signed));
  }

  private probe(signed: SignedText, address: string): ProbeReply {
    const request = decodeProbeRequest(JSON.parse(signed.body), context('probe'));
    const { identity, sessionId } = this.options;
    if (request.sessionId !== sessionId || request.to !== identity.id) throw new Refusal(404, 'Not found');
    if (memberIdOf(request.publicKey) !== request.from) throw new Refusal(403, 'Forbidden');
    if (!verify(request.publicKey, signed.signature, 'probe', sessionId, signed.body)) throw new Refusal(403, 'Forbidden');
    const known = this.options.rosterKey(request.from) === request.publicKey;
    const fresh = known && this.replay.accept(request.from, request.nonce, request.sentAt, this.options.sessionNow());
    return { nonce: request.nonce, ...this.options.probe({ id: request.from, known, fresh, hosting: request.hosting, address, port: request.port }) };
  }

  private continued(signed: SignedText, address: string): void {
    const { sessionId, from, to, port } = decodeContinued(JSON.parse(signed.body), context('continued'));
    const { options } = this;
    const { identity } = options;
    if (sessionId !== options.sessionId || to !== identity.id) throw new Refusal(404, 'Not found');
    const key = options.rosterKey(from);
    if (!key || !verify(key, signed.signature, 'continued', sessionId, signed.body)) throw new Refusal(403, 'Forbidden');
    // Two hosts may have different clocks, so it has no time. Said again it does no harm: whoever sent it is asked first.
    options.continued({ id: from, address, port });
  }

  private upgrade(request: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    const { identity, sessionId } = this.options;
    if (request.headers.origin !== undefined) throw new Refusal(403, 'Forbidden');
    if (request.url !== PATHS.channel || request.headers.upgrade !== UPGRADE_PROTOCOL) throw new Refusal(404, 'Not found');
    const address = remoteAddress(request);
    if (!this.helloLimit.take(address, this.options.now())) throw new Refusal(429, 'Too many requests');
    const dialerHello = Buffer.from(header(request, HELLO_HEADER), 'base64url').toString('utf8');
    const hello = decodeDialerHello(JSON.parse(dialerHello), context('hello'));
    if (hello.version !== SESSION_PROTOCOL_VERSION) throw new Refusal(426, 'The host runs a different version of LumaCast.');
    if (hello.sessionId !== sessionId || hello.to !== identity.id) throw new Refusal(404, 'Not found');
    this.requireHost();
    // The host is in its own roster, and its id is public, so a stranger could hold a place open under it.
    if (hello.from === identity.id) throw new Refusal(403, 'Forbidden');
    const publicKey = this.options.channelKey(hello.from);
    if (!publicKey) throw new Refusal(403, 'Forbidden');

    const ephemeral = createEphemeralKey();
    const listenerHello = JSON.stringify({ key: ephemeral.publicKey, nonce: randomToken() });
    const transcript = channelTranscript(dialerHello, listenerHello);
    const keys = deriveChannelKeys(ephemeral, hello.key, transcript);
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'connection: Upgrade',
      `upgrade: ${UPGRADE_PROTOCOL}`,
      `${HELLO_HEADER}: ${Buffer.from(listenerHello).toString('base64url')}`,
      `${SIGNATURE_HEADER}: ${sign(identity, 'channel-listener', transcript)}`,
      '', '',
    ].join('\r\n'));
    this.options.onChannel({ memberId: hello.from, publicKey, address, socket, head, keys, transcript });
  }

  private async media(request: http.IncomingMessage, response: http.ServerResponse, path: string): Promise<void> {
    const fileName = path.slice(PATHS.media.length);
    if (!MEDIA_FILE_NAME.test(fileName)) throw new Refusal(404, 'Not found');
    const method = request.method ?? '';
    if (method !== 'GET' && method !== 'HEAD' && method !== 'PUT') throw new Refusal(405, 'Not allowed');
    const from = header(request, MEMBER_HEADER);
    const key = this.options.rosterKey(from);
    const time = header(request, TIME_HEADER);
    const nonce = header(request, NONCE_HEADER);
    const parts = mediaRequestParts({
      sessionId: this.options.sessionId, to: this.options.identity.id, from, method, path,
      range: header(request, 'range'), length: header(request, 'content-length'), time, nonce,
    });
    if (!key || nonce.length > 64 || !verify(key, header(request, SIGNATURE_HEADER), 'media', ...parts)) throw new Refusal(403, 'Forbidden');
    if (!this.replay.accept(from, nonce, Number(time), this.options.sessionNow())) throw new Refusal(403, 'Forbidden');
    if (method === 'PUT') await this.upload(request, response, fileName, from);
    else await this.download(request, response, fileName, method);
  }

  private async download(request: http.IncomingMessage, response: http.ServerResponse, fileName: string, method: 'GET' | 'HEAD'): Promise<void> {
    const filePath = await this.options.libraryFile(fileName);
    const file = filePath ? await fs.promises.open(filePath, 'r').catch(() => null) : null;
    if (!file) throw new Refusal(404, 'Not found');
    try {
      const { size } = await file.stat();
      const base = { 'accept-ranges': 'bytes', 'content-type': 'application/octet-stream' };
      const wanted = header(request, 'range');
      const range = wanted ? parseRange(wanted, size) : null;
      if (wanted && !range) {
        response.writeHead(416, { ...base, 'content-range': `bytes */${size}` }).end();
        return;
      }
      response.writeHead(range ? 206 : 200, {
        ...base,
        'content-length': range ? range.end - range.start + 1 : size,
        ...(range ? { 'content-range': `bytes ${range.start}-${range.end}/${size}` } : {}),
      });
      if (method === 'HEAD' || size === 0) {
        response.end();
        return;
      }
      await pipeline(file.createReadStream({ autoClose: false, ...(range ?? {}) }), response);
    } finally {
      await file.close();
    }
  }

  private async upload(request: http.IncomingMessage, response: http.ServerResponse, fileName: string, from: string): Promise<void> {
    this.requireHost();
    const { maxUploadBytes } = this.options;
    const declared = header(request, 'content-length');
    if (!/^\d{1,15}$/.test(declared)) throw new Refusal(411, 'The file size is missing.');
    if (Number(declared) > maxUploadBytes) throw new Refusal(413, 'That file is too large to share.');
    const active = this.uploads.get(from) ?? 0;
    if (active >= MAX_UPLOADS_PER_MEMBER) throw new Refusal(429, 'Too many uploads at once.');
    this.uploads.set(from, active + 1);
    try {
      if (!await this.options.libraryFile(fileName)) {
        if (request.headers.expect !== undefined) response.writeContinue();
        await this.options.receiveMedia(fileName, request.iterator({ destroyOnReturn: false }), maxUploadBytes);
      }
      response.writeHead(204, { connection: 'close' }).end();
    } catch {
      throw new Refusal(422, 'The file did not arrive intact.');
    } finally {
      const left = (this.uploads.get(from) ?? 1) - 1;
      if (left > 0) this.uploads.set(from, left);
      else this.uploads.delete(from);
    }
  }
}
