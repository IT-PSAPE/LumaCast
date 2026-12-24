import crypto from 'node:crypto';

// A member's identity for one session is an Ed25519 key pair, and its id is the
// fingerprint of the public key, so nobody can be listed under somebody else's key.
// A person has one more pair that stays on their machine, by which they can be invited.

export interface SessionIdentity {
  id: string;
  publicKey: string;
  privateKey: crypto.KeyObject;
}

type Part = string | Uint8Array;

const KEY_BYTES = 32;

/** Length-prefixed, so no two lists of parts share an encoding. */
function encodeParts(label: string, parts: readonly Part[]): Buffer {
  const encoded: Buffer[] = [];
  for (const part of [`lumacast-session-1/${label}`, ...parts]) {
    const bytes = typeof part === 'string' ? Buffer.from(part, 'utf8') : Buffer.from(part);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    encoded.push(length, bytes);
  }
  return Buffer.concat(encoded);
}

export function digest(label: string, ...parts: Part[]): Buffer {
  return crypto.createHash('sha256').update(encodeParts(label, parts)).digest();
}

export function randomToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function isPublicKey(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value) && Buffer.from(value, 'base64url').length === KEY_BYTES;
}

export function memberIdOf(publicKey: string): string {
  return digest('member', publicKey).toString('base64url').slice(0, 24);
}

/** No I, L, O or U, so an id survives being read out. */
const ACCOUNT_ID_LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** How people name a person's key to each other, such as `AN7K 42QF`. */
export function accountIdOf(personKey: string): string {
  const letters = [...digest('account', personKey).subarray(0, 8)].map((byte) => ACCOUNT_ID_LETTERS[byte % 32]).join('');
  return `${letters.slice(0, 4)} ${letters.slice(4)}`;
}

function identityOf(privateKey: crypto.KeyObject): SessionIdentity {
  const publicKey = rawPublicKey(crypto.createPublicKey(privateKey));
  return { id: memberIdOf(publicKey), publicKey, privateKey };
}

export function createIdentity(): SessionIdentity {
  return identityOf(crypto.generateKeyPairSync('ed25519').privateKey);
}

export function exportIdentity({ privateKey }: SessionIdentity): string {
  return privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url');
}

/** Throws unless the text is an Ed25519 key from `exportIdentity`. */
export function importIdentity(text: string): SessionIdentity {
  const key = crypto.createPrivateKey({ key: Buffer.from(text, 'base64url'), format: 'der', type: 'pkcs8' });
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Not an Ed25519 key');
  return identityOf(key);
}

function rawPublicKey(key: crypto.KeyObject): string {
  return key.export({ format: 'jwk' }).x!;
}

function importPublicKey(raw: string, curve: 'Ed25519' | 'X25519'): crypto.KeyObject {
  if (!isPublicKey(raw)) throw new Error('Not a public key');
  return crypto.createPublicKey({ key: { kty: 'OKP', crv: curve, x: raw }, format: 'jwk' });
}

export function sign(identity: SessionIdentity, label: string, ...parts: Part[]): string {
  return crypto.sign(null, encodeParts(label, parts), identity.privateKey).toString('base64url');
}

export function verify(publicKey: string, signature: string, label: string, ...parts: Part[]): boolean {
  try {
    return crypto.verify(null, encodeParts(label, parts), importPublicKey(publicKey, 'Ed25519'), Buffer.from(signature, 'base64url'));
  } catch {
    return false;
  }
}

/**
 * The joiner fixes its key and nonce with a commitment before it sees the host's, so neither side
 * nor anyone between them can search for keys that give a chosen code.
 */
export function joinCommitment(publicKey: string, nonce: string, name: string, port: number): string {
  return digest('join-commitment', publicKey, nonce, name, String(port)).toString('base64url');
}

export function joinCode(input: { sessionId: string; hostKey: string; joinerKey: string; hostNonce: string; joinerNonce: string }): string {
  const hash = digest('join-code', input.sessionId, input.hostKey, input.joinerKey, input.hostNonce, input.joinerNonce);
  return String(hash.readUIntBE(0, 6) % 1_000_000).padStart(6, '0');
}

/** Ties a person to one request to join, so that the proof is worth nothing to anybody who sees it. */
export function personProofParts(request: { sessionId: string; hostKey: string; requestId: string; joinerKey: string }): string[] {
  return [request.sessionId, request.hostKey, request.requestId, request.joinerKey];
}

export interface EphemeralKey {
  publicKey: string;
  privateKey: crypto.KeyObject;
}

export function createEphemeralKey(): EphemeralKey {
  const pair = crypto.generateKeyPairSync('x25519');
  return { publicKey: rawPublicKey(pair.publicKey), privateKey: pair.privateKey };
}

export interface ChannelKeys {
  dialer: Buffer;
  listener: Buffer;
}

export function deriveChannelKeys(own: EphemeralKey, peerPublicKey: string, transcript: Uint8Array): ChannelKeys {
  const secret = crypto.diffieHellman({ privateKey: own.privateKey, publicKey: importPublicKey(peerPublicKey, 'X25519') });
  const keys = Buffer.from(crypto.hkdfSync('sha256', secret, transcript, 'lumacast-session-1/channel', KEY_BYTES * 2));
  return { dialer: keys.subarray(0, KEY_BYTES), listener: keys.subarray(KEY_BYTES) };
}

/** `at` comes from the member's own clock and only ever grows, so its newest word overrules the earlier ones. */
export interface Allegiance { at: number; signature: string }

const allegianceParts = (sessionId: string, hostId: string, epoch: number, at: number): string[] => [sessionId, hostId, String(epoch), String(at)];

/** A member's word that it follows this host. A host shows these to another one instead of just claiming a number. */
export function signAllegiance(identity: SessionIdentity, sessionId: string, hostId: string, epoch: number, at: number): Allegiance {
  return { at, signature: sign(identity, 'follows', ...allegianceParts(sessionId, hostId, epoch, at)) };
}

export function verifyAllegiance(publicKey: string, { at, signature }: Allegiance, sessionId: string, hostId: string, epoch: number): boolean {
  return verify(publicKey, signature, 'follows', ...allegianceParts(sessionId, hostId, epoch, at));
}
