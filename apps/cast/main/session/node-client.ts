import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Duplex } from 'node:stream';
import { SESSION_PROTOCOL_VERSION, type Decoder } from '@lumacast/protocol';
import {
  createEphemeralKey, deriveChannelKeys, randomToken, sign, verify,
  type ChannelKeys, type SessionIdentity,
} from './identity';
import {
  HELLO_HEADER, MEMBER_HEADER, NONCE_HEADER, PATHS, Refusal, SIGNATURE_HEADER, TIME_HEADER, UPGRADE_PROTOCOL,
  channelTranscript, mediaRequestParts,
} from './node-server';
import { context, decodeListenerHello, decodeProbeReply, decodeSignedText, type ProbeReply, type SignedText } from './wire';

const MAX_REPLY_BYTES = 16 * 1024;
const MEDIA_IDLE_MS = 15_000;

export interface Endpoint { address: string; port: number }
/** Somebody whose key is known, and where to find them. */
export interface Peer extends Endpoint { id: string; publicKey: string }

export interface NodeClientOptions {
  identity: SessionIdentity;
  sessionId: string;
  dialTimeoutMs: number;
  /** Undefined uses the platform's own. */
  connect: ((port: number, address: string) => net.Socket) | undefined;
}

export interface OpenedChannel {
  socket: Duplex;
  head: Buffer;
  keys: ChannelKeys;
  transcript: Buffer;
}

async function readText(response: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > MAX_REPLY_BYTES) throw new Error('The answer is too long.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function refusalOf(response: http.IncomingMessage): Promise<Refusal> {
  const message = await readText(response).catch(() => '');
  return new Refusal(response.statusCode ?? 0, message.slice(0, 200) || 'The other machine refused.');
}

/** Every request this machine makes to another one in the session. */
export class NodeClient {
  private readonly open = new Set<http.ClientRequest>();
  private closed = false;

  constructor(private readonly options: NodeClientOptions) {}

  /** Also refuses whatever would come next, so that nobody waits for a list of addresses to be tried. */
  close(): void {
    this.closed = true;
    for (const request of this.open) request.destroy();
  }

  private request(endpoint: Endpoint, method: string, path: string, headers: http.OutgoingHttpHeaders): http.ClientRequest {
    if (this.closed) throw new Error('This machine has left the session.');
    const connect = this.options.connect ?? ((port, address) => net.connect(port, address));
    const request = http.request({
      host: endpoint.address, port: endpoint.port, method, path, headers,
      createConnection: () => connect(endpoint.port, endpoint.address),
    });
    this.open.add(request);
    // Callers listen once; a second failure on the way down must not reach the process.
    request.on('error', () => undefined);
    request.once('close', () => this.open.delete(request));
    return request;
  }

  private post(endpoint: Endpoint, path: string, body: object): Promise<http.IncomingMessage> {
    return new Promise((resolve, reject) => {
      const bytes = Buffer.from(JSON.stringify(body));
      const request = this.request(endpoint, 'POST', path, { 'content-type': 'application/json', 'content-length': bytes.length });
      const timer = setTimeout(() => request.destroy(new Error('The other machine did not answer.')), this.options.dialTimeoutMs);
      request.once('close', () => clearTimeout(timer));
      request.once('error', reject);
      request.once('response', resolve);
      request.end(bytes);
    });
  }

  /** The signature is returned with the text because only the caller knows whose key it needs. */
  async postForSigned(endpoint: Endpoint, path: string, body: object): Promise<SignedText> {
    const response = await this.post(endpoint, path, body);
    if (response.statusCode !== 200) throw await refusalOf(response);
    return decodeSignedText(JSON.parse(await readText(response)), context('reply'));
  }

  async postSigned(endpoint: Endpoint, path: string, label: string, body: object): Promise<void> {
    const response = await this.post(endpoint, path, this.signed(label, body));
    if (response.statusCode !== 204) throw await refusalOf(response);
    response.resume();
  }

  private signed(label: string, value: object): SignedText {
    const body = JSON.stringify(value);
    return { body, signature: sign(this.options.identity, label, this.options.sessionId, body) };
  }

  verifySigned<T>(publicKey: string, label: string, signed: SignedText, decode: Decoder<T>): T {
    if (!verify(publicKey, signed.signature, label, this.options.sessionId, signed.body)) throw new Error('The answer is not from who it says.');
    return decode(JSON.parse(signed.body), context(label));
  }

  /** Asks a machine who it follows. Null unless the answer is signed with the key it is known by. */
  async probe(peer: Peer, self: { hosting: boolean; port: number; sentAt: number }): Promise<ProbeReply | null> {
    const { identity, sessionId } = this.options;
    const nonce = randomToken();
    try {
      const signed = await this.postForSigned(peer, PATHS.probe, this.signed('probe', {
        sessionId, from: identity.id, to: peer.id, publicKey: identity.publicKey, nonce, ...self,
      }));
      const reply = this.verifySigned(peer.publicKey, 'probe-reply', signed, decodeProbeReply);
      return reply.nonce === nonce ? reply : null;
    } catch {
      return null;
    }
  }

  /** Tells a member that says it hosts that this machine hosts without it, for its operator's sake. An earlier version refuses. */
  async tellContinued(peer: Peer, self: { port: number; sentAt: number }): Promise<void> {
    const { identity, sessionId } = this.options;
    await this.postSigned(peer, PATHS.continued, 'continued', { sessionId, from: identity.id, to: peer.id, nonce: randomToken(), ...self }).catch(() => undefined);
  }

  openChannel(peer: Peer): Promise<OpenedChannel> {
    const { identity, sessionId, dialTimeoutMs } = this.options;
    const ephemeral = createEphemeralKey();
    const dialerHello = JSON.stringify({
      version: SESSION_PROTOCOL_VERSION, sessionId, from: identity.id, to: peer.id, key: ephemeral.publicKey, nonce: randomToken(),
    });
    return new Promise((resolve, reject) => {
      const request = this.request(peer, 'GET', PATHS.channel, {
        connection: 'Upgrade', upgrade: UPGRADE_PROTOCOL, [HELLO_HEADER]: Buffer.from(dialerHello).toString('base64url'),
      });
      const timer = setTimeout(() => request.destroy(new Error('The host did not answer.')), dialTimeoutMs);
      const fail = (error: Error) => {
        clearTimeout(timer);
        reject(error);
      };
      request.once('error', fail);
      request.once('response', (response) => void refusalOf(response).then(fail));
      request.once('upgrade', (response, socket, head) => {
        clearTimeout(timer);
        socket.on('error', () => socket.destroy());
        try {
          const listenerHello = Buffer.from(String(response.headers[HELLO_HEADER] ?? ''), 'base64url').toString('utf8');
          const hello = decodeListenerHello(JSON.parse(listenerHello), context('hello'));
          const transcript = channelTranscript(dialerHello, listenerHello);
          if (!verify(peer.publicKey, String(response.headers[SIGNATURE_HEADER] ?? ''), 'channel-listener', transcript)) {
            throw new Error('Another machine answered in place of the host.');
          }
          resolve({ socket, head, keys: deriveChannelKeys(ephemeral, hello.key, transcript), transcript });
        } catch (error) {
          socket.destroy();
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
      request.end();
    });
  }

  private mediaRequest(peer: Peer, method: string, fileName: string, sentAt: number, range: string | null, length: number | null): http.ClientRequest {
    const { identity, sessionId } = this.options;
    const path = `${PATHS.media}${fileName}`;
    const time = String(sentAt);
    const nonce = randomToken();
    const parts = mediaRequestParts({
      sessionId, to: peer.id, from: identity.id, method, path, range: range ?? '', length: length === null ? '' : String(length), time, nonce,
    });
    const request = this.request(peer, method, path, {
      [MEMBER_HEADER]: identity.id, [TIME_HEADER]: time, [NONCE_HEADER]: nonce, [SIGNATURE_HEADER]: sign(identity, 'media', ...parts),
      ...(range === null ? {} : { range }), ...(length === null ? {} : { 'content-length': length, expect: '100-continue' }),
    });
    request.setTimeout(MEDIA_IDLE_MS, () => request.destroy(new Error('The file stopped arriving.')));
    return request;
  }

  /** Null when the peer does not have the file. */
  async getMedia(peer: Peer, fileName: string, options: { method: 'GET' | 'HEAD'; range: string | null; sentAt: number }): Promise<Response | null> {
    const request = this.mediaRequest(peer, options.method, fileName, options.sentAt, options.range, null);
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const timer = setTimeout(() => request.destroy(new Error('The other machine did not answer.')), this.options.dialTimeoutMs);
      request.once('close', () => clearTimeout(timer));
      request.once('error', reject);
      request.once('response', (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      request.end();
    });
    const status = response.statusCode ?? 0;
    if (status !== 200 && status !== 206 && status !== 416) {
      response.resume();
      if (status === 404) return null;
      throw new Refusal(status, 'The file could not be read.');
    }
    const headers = new Headers();
    for (const name of ['accept-ranges', 'content-length', 'content-range', 'content-type']) {
      const value = response.headers[name];
      if (typeof value === 'string') headers.set(name, value);
    }
    if (options.method === 'HEAD' || status === 416) {
      response.resume();
      return new Response(null, { status, headers });
    }
    return new Response(Readable.toWeb(response) as ReadableStream<Uint8Array>, { status, headers });
  }

  async putMedia(peer: Peer, fileName: string, filePath: string, sentAt: number): Promise<void> {
    const file = await fs.promises.open(filePath, 'r');
    try {
      const { size } = await file.stat();
      const request = this.mediaRequest(peer, 'PUT', fileName, sentAt, null, size);
      const answered = new Promise<http.IncomingMessage>((resolve, reject) => {
        request.once('response', resolve);
        request.once('error', reject);
        request.once('close', () => reject(new Error('The host did not answer.')));
      });
      let sent: Promise<void> | null = null;
      request.once('continue', () => {
        sent = pipeline(file.createReadStream({ autoClose: false, end: Math.max(0, size - 1) }), request);
        // The answer says more than the broken pipe that follows a refusal.
        sent.catch(() => undefined);
      });
      request.flushHeaders();
      try {
        const response = await answered;
        if (response.statusCode !== 204) throw await refusalOf(response);
        response.resume();
      } finally {
        request.destroy();
        await (sent as Promise<void> | null)?.catch(() => undefined);
      }
    } finally {
      await file.close();
    }
  }
}
