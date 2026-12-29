import net from 'node:net';
import { assertJsonRequestBudget } from '@lumacast/desktop';
import type { Id } from '@lumacast/kernel';
import {
  SESSION_ROLES,
  SNAPSHOT_TABLE_KEYS,
  decodeSessionActionResult,
  decodeSessionLiveIntent,
  decodeSessionLiveState,
  decodeSessionRole,
  decoders as d,
  fail,
  isSnapshotPatch,
  type AppSnapshot,
  type CodecContext,
  type Decoder,
  type Infer,
  type SessionMember,
  type SessionProjectChange,
  type SessionRole,
  type SessionRoster,
} from '@lumacast/protocol';
import { isPublicKey, memberIdOf } from './identity';

// Everything LumaCast machines say to each other in a session. Row contents are
// checked by the project side; the shape around them is checked here.

export const MAX_MEMBERS = 32;
export const MAX_ADDRESSES = 8;
export const MEDIA_FILE_NAME = /^[0-9a-f]{64}(?:\.[a-z0-9]{1,12})?$/;

/** A member as machines know it: how to reach it and how to recognise it. */
export interface WireMember extends SessionMember {
  publicKey: string;
  addresses: string[];
  port: number;
}

export interface WireRoster {
  /** Increases with every change the host makes. */
  revision: number;
  hostId: Id;
  members: WireMember[];
  owners: Record<SessionRole, Id>;
}

export function publicRoster(roster: WireRoster): SessionRoster {
  return {
    hostId: roster.hostId,
    members: roster.members.map(({ id, name, joinOrder, canHost, online }) => ({ id, name, joinOrder, canHost, online })),
    owners: roster.owners,
  };
}

const text = (max: number): Decoder<string> => (value, context) => {
  const result = d.nonEmptyString(value, context);
  if (result.length > max) fail(context, 'is too long');
  return result;
};
const id = text(128);
const token = text(128);
const count: Decoder<number> = (value, context) => {
  if (!Number.isSafeInteger(value) || (value as number) < 0) fail(context, 'must be a whole number');
  return value as number;
};
const port: Decoder<number> = (value, context) => {
  const result = count(value, context);
  if (result < 1 || result > 65_535) fail(context, 'must be a port');
  return result;
};
const publicKey: Decoder<string> = (value, context) => {
  const result = d.string(value, context);
  if (!isPublicKey(result)) fail(context, 'must be a public key');
  return result;
};
const address: Decoder<string> = (value, context) => {
  const result = d.string(value, context);
  if (net.isIP(result) === 0) fail(context, 'must be an IP address');
  return result;
};
/** Longer than any name shown, because a character can take several units. */
const name = text(320);
/** Also names the folder of the session's project copy, so it can never spell a path. */
const sessionId: Decoder<string> = (value, context) => {
  const result = d.string(value, context);
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(result)) fail(context, 'must be a session id');
  return result;
};
const limited = <T>(item: Decoder<T>, max: number): Decoder<T[]> => (value, context) => {
  if (Array.isArray(value) && value.length > max) fail(context, 'has too many entries');
  return d.arrayOf(item)(value, context);
};

const member: Decoder<WireMember> = d.object({
  required: {
    id, name, joinOrder: count, canHost: d.boolean, online: d.boolean, publicKey,
    addresses: limited(address, MAX_ADDRESSES), port,
  },
}, {
  refine(value, context) {
    if (memberIdOf(value.publicKey) !== value.id) fail(context, 'has a key that is not its own');
  },
});

const roster: Decoder<WireRoster> = d.object({
  required: {
    revision: count, hostId: id, members: limited(member, MAX_MEMBERS),
    owners: d.object({ required: { show: id, stream: id, automation: id } }),
  },
}, {
  refine(value, context) {
    const ids = new Set(value.members.map((entry) => entry.id));
    if (ids.size !== value.members.length) fail(context, 'lists a member twice');
    if (!ids.has(value.hostId) || SESSION_ROLES.some((role) => !ids.has(value.owners[role]))) fail(context, 'names somebody it does not list');
  },
});

type Tagged<T extends Record<string, Decoder<object>>> = { [K in keyof T & string]: { t: K } & Infer<T[K]> }[keyof T & string];

function tagged<T extends Record<string, Decoder<object>>>(cases: T): Decoder<Tagged<T>> {
  return (value, context) => {
    const { t, ...body } = d.record(value, context);
    if (typeof t !== 'string' || !Object.hasOwn(cases, t)) fail(context, 'is not a message this version knows');
    return { t, ...cases[t]!(body, context) } as Tagged<T>;
  };
}

const empty = d.object({});
const opaque: Decoder<unknown> = (value) => value;
const roleRequest = d.object({ required: { id, role: decodeSessionRole, memberId: id } });

export const decodeHostControl = tagged({
  pong: d.object({ required: { at: d.finiteNumber, now: d.finiteNumber } }),
  declined: empty,
  /** The member is in. `resync` means a snapshot follows. */
  admitted: d.object({ required: { sessionName: name, epoch: count, roster, resync: d.boolean } }),
  roster: d.object({ required: { roster } }),
  live: d.object({ required: { state: decodeSessionLiveState } }),
  stream: d.object({ required: { state: opaque } }),
  roleRequests: d.object({ required: { requests: limited(roleRequest, 256) } }),
  performResult: d.object({ required: { id, result: decodeSessionActionResult } }),
  /** This host gives way to another host of the same session. */
  moved: d.object({ required: { hostId: id, address, port } }),
  end: empty,
});
export type HostControl = Infer<typeof decodeHostControl>;

/** What a returning member still has, so an unchanged copy need not be sent again. */
const position = d.object({ required: { hostId: id, epoch: count, seq: count } });
export type HeldPosition = Infer<typeof position>;

export const decodeMemberControl = tagged({
  auth: d.object({ required: { signature: text(128), port, held: d.nullable(position) } }),
  ping: d.object({ required: { at: d.finiteNumber } }),
  rosterAck: d.object({ required: { revision: count } }),
  follows: d.object({ required: { epoch: count, at: count, signature: text(128) } }),
  /** Its copy of the project is open. */
  ready: empty,
  live: d.object({ required: { id, intent: decodeSessionLiveIntent } }),
  stream: d.object({ required: { id, command: opaque } }),
  requestRole: d.object({ required: { role: decodeSessionRole } }),
  watch: d.object({ required: { watching: d.boolean } }),
  resync: empty,
  leave: empty,
});
export type MemberControl = Infer<typeof decodeMemberControl>;

const snapshot: Decoder<AppSnapshot> = (value, context) => {
  const tables = d.record(value, context);
  for (const key of SNAPSHOT_TABLE_KEYS) {
    if (tables[key] !== undefined && !Array.isArray(tables[key])) fail(context, `${key} must be a list`);
  }
  return value as AppSnapshot;
};

const change: Decoder<SessionProjectChange> = (value, context) => {
  const { epoch, seq, kind, ...rest } = d.record(value, context);
  const at = { epoch: count(epoch, context), seq: count(seq, context) };
  if (kind === 'reset') return { ...at, kind, snapshot: snapshot(rest.snapshot, context) };
  if (kind !== 'patch' || !isSnapshotPatch(rest.patch) || rest.patch.version !== at.seq) fail(context, 'is not a change');
  return { ...at, kind, patch: rest.patch };
};

export const decodeHostProject = tagged({
  snapshot: d.object({ required: { epoch: count, seq: count, changedAt: count, snapshot } }),
  change: d.object({ required: { change, changedAt: count } }),
  written: d.object({ required: { id, seq: d.nullable(count) }, optional: { result: opaque } }),
  refused: d.object({ required: { id, error: d.string } }),
});
export type HostProject = Infer<typeof decodeHostProject>;

export const decodeMemberProject = tagged({
  write: d.object({ required: { id, operation: text(64), args: limited(opaque, 32) } }),
});

const BUDGET = { maxBatchMessages: Number.MAX_SAFE_INTEGER, maxElements: 50_000_000, maxDepth: 64 };

/** Throws for anything that is not a well-formed message. */
export function readMessage<T>(decode: Decoder<T>, bytes: Buffer): T {
  const value: unknown = JSON.parse(bytes.toString('utf8'));
  assertJsonRequestBudget(value, { ...BUDGET, maxBytes: bytes.length });
  return decode(value, context('message'));
}

export function context(operation: string): CodecContext {
  return { boundary: 'session', operation, path: '' };
}

// ─── HTTP ───────────────────────────────────────────────────────────

/** The body exactly as signed, with its signature. */
export interface SignedText { body: string; signature: string }
export const decodeSignedText: Decoder<SignedText> = d.object({ required: { body: text(8_192), signature: text(128) } });

export const decodeJoinCommit = d.object({
  required: { version: count, sessionId, hostId: id, name, port, commitment: token },
});
export type JoinCommit = Infer<typeof decodeJoinCommit>;

export const decodeJoinOffer = d.object({
  required: { requestId: id, commitment: token, publicKey, nonce: token, sessionName: name, hostName: name },
});

export const decodeJoinReveal = d.object({
  required: {
    requestId: id, publicKey, nonce: token,
    /** Who is asking, beyond this session, with their signature under this very request. The host lets in whom it invited. */
    personKey: publicKey, personProof: text(128),
  },
});

export const decodeDialerHello = d.object({
  required: { version: count, sessionId, from: id, to: id, key: publicKey, nonce: token },
});
export const decodeListenerHello = d.object({ required: { key: publicKey, nonce: token } });

export const decodeProbeRequest = d.object({
  required: { sessionId, from: id, to: id, publicKey, nonce: token, sentAt: d.finiteNumber, hosting: d.boolean, port },
});

/** A host that took over because its operator chose to, to a member that says it hosts. */
export const decodeContinued = d.object({
  required: { sessionId, from: id, to: id, nonce: token, sentAt: d.finiteNumber, port },
});

export const decodeProbeReply = d.object({
  required: {
    nonce: token,
    /** False when the one asking is not in this machine's roster. */
    known: d.boolean,
    hosting: d.boolean,
    /** Whom this machine follows, and whether it is connected to it right now. */
    hostId: d.nullable(id),
    connected: d.boolean,
    epoch: count,
    online: count,
    /** It slept, or took over after a sleep, so somebody else may have hosted since or have newer changes. */
    doubted: d.boolean,
    /** When the project it has open was last changed. */
    changedAt: count,
    /** A host's proof of `online`: who follows it, in their own word. */
    followers: limited(d.object({ required: { id, at: count, signature: text(128) } }), MAX_MEMBERS),
  },
});
export type ProbeReply = Infer<typeof decodeProbeReply>;

export const decodeBeacon = d.object({
  required: {
    version: count, sessionId, epoch: count, name, hostName: name, hostKey: publicKey, memberCount: count, port,
    /** This host's last one: it no longer hosts the session. */
    ended: d.boolean,
  },
});
export type Beacon = Infer<typeof decodeBeacon>;

/** Somebody running LumaCast, whether or not they are in a session. */
export const decodePresence = d.object({
  required: { version: count, personKey: publicKey, name, sessionId: d.nullable(sessionId) },
});
export type Presence = Infer<typeof decodePresence>;

/** Sent for as long as the invitation stands. `to` is a person's id. */
export const decodeInviteNote = d.object({ required: { sessionId, hostKey: publicKey, to: id, token } });
export type InviteNote = Infer<typeof decodeInviteNote>;

export const decodeDeclineNote = d.object({ required: { sessionId, personKey: publicKey, token } });
export type DeclineNote = Infer<typeof decodeDeclineNote>;
