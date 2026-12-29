// Multi-operator sessions (#260): what main, the renderer and other LumaCast
// machines say to each other. Peer data is untrusted; every shape that crosses
// the network has a decoder here. Stream payloads stay opaque in this package
// and are decoded with `@lumacast/stream-model`'s remote-studio decoders.
import { fail, type CodecContext, type Id } from '@lumacast/kernel';
import type { AutomationRunView } from '@lumacast/automation';
import type { ItemRef, TimerRunState } from '@lumacast/composition';
import * as d from './decoder';
import type { Decoder } from './decoder';
import type { AppSnapshot } from './rpc-results';
import type { SnapshotPatch } from './snapshot-patch';

/** Bumped whenever two versions could misread each other. Machines on different versions cannot join. */
export const SESSION_PROTOCOL_VERSION = 3;

// ─── People and roles ───────────────────────────────────────────────

/** Each role owns one set of live controls and has exactly one owner. No role means View only. */
export const SESSION_ROLES = ['show', 'stream', 'automation'] as const;
export type SessionRole = (typeof SESSION_ROLES)[number];

export interface SessionMember {
  id: Id;
  /** The operator's or machine's name, as shown to everyone. */
  name: string;
  /** Lower is earlier. The host has the lowest at start; it also decides who takes over next. */
  joinOrder: number;
  /** The host could connect back to this member, so it can take over. */
  canHost: boolean;
  online: boolean;
}

export interface SessionRoster {
  hostId: Id;
  members: SessionMember[];
  owners: Record<SessionRole, Id>;
}

// ─── What the renderer sees ─────────────────────────────────────────

export interface SessionListing {
  /** Stable while the session is announced; pass it to `sessionJoin`. */
  id: Id;
  name: string;
  hostName: string;
  memberCount: number;
  /** False when the host runs an incompatible LumaCast version. */
  compatible: boolean;
}

/** This machine's operator, as others on the network know them. */
export interface SessionAccount {
  name: string;
  /** Eight characters in two groups. Stays the same on this machine, so somebody can be invited by it. */
  id: string;
}

/** Somebody running LumaCast on this network. */
export interface SessionPerson {
  id: Id;
  name: string;
  /** Their account id, as they read it out. */
  accountId: string;
  /** Only somebody available can be invited. */
  status: 'available' | 'in-session' | 'incompatible';
}

/** An invitation this machine has received. Accept it by joining its listing. */
export interface SessionInvite {
  id: Id;
  listingId: Id;
  sessionName: string;
  hostName: string;
}

/** Somebody the host has invited who is not in the session yet. */
export interface SessionInvitation {
  personId: Id;
  name: string;
  status: 'waiting' | 'declined';
}

export interface SessionJoinRequest {
  id: Id;
  name: string;
  /** Six digits that are the same on both machines when nobody stands between them. Not shown at the moment. */
  code: string;
}

export interface SessionRoleRequest {
  id: Id;
  role: SessionRole;
  memberId: Id;
}

export type SessionEndReason = 'left' | 'ended-by-host' | 'declined' | 'host-lost' | 'replaced' | 'failed' | 'not-joined';

export type SessionState =
  | {
    phase: 'off';
    listings: SessionListing[];
    people: SessionPerson[];
    invites: SessionInvite[];
    /** Why the last session ended, until the next one starts. */
    lastEnd: { reason: SessionEndReason; message: string | null } | null;
    /** A project copy this machine kept after a takeover; `sessionSaveCopy` turns it into a backup file. */
    keptCopy: { id: Id; name: string } | null;
  }
  | {
    phase: 'joining';
    /** The one being joined. */
    listingId: Id;
    listings: SessionListing[];
    sessionName: string;
    hostName: string;
    code: string | null;
    stage: 'waiting' | 'copying';
  }
  | {
    phase: 'active';
    sessionId: Id;
    sessionName: string;
    epoch: number;
    selfId: Id;
    roster: SessionRoster;
    connection: 'connected' | 'reconnecting' | 'taking-over';
    /**
     * A member that says it hosts has kept this machine out for a while, and nobody is known to follow it. It may be
     * slow or it may not be a host at all, which only the operator can find out; see `sessionContinueWithout`.
     */
    keptOutBy?: { memberId: Id; /** Others whose copy of the project is newer than this machine's. */ newerCopies: Id[] } | null;
    /** A project copy this machine kept because it gave way to another host. Saved after leaving. */
    keptCopy?: { id: Id; name: string } | null;
    /** Host only: people waiting to be let in. */
    joinRequests: SessionJoinRequest[];
    /** Host only: people on the network who are not in this session. */
    people: SessionPerson[];
    /** Host only. */
    invitations: SessionInvitation[];
    /** On the host everybody's, elsewhere this member's own. */
    roleRequests: SessionRoleRequest[];
    /** Host clock minus this machine's clock. Zero on the host. */
    clockOffsetMs: number;
    /** Library files this machine still has to copy. */
    pendingMedia: number;
  };

export const SESSION_OFF: SessionState = { phase: 'off', listings: [], people: [], invites: [], lastEnd: null, keptCopy: null };

export function isSessionHost(state: SessionState): boolean {
  return state.phase === 'active' && state.roster.hostId === state.selfId;
}

export function isSessionClient(state: SessionState): boolean {
  return state.phase === 'active' && state.roster.hostId !== state.selfId;
}

/** Outside a session every control is yours. */
export function ownsSessionRole(state: SessionState, role: SessionRole): boolean {
  return state.phase !== 'active' || state.roster.owners[role] === state.selfId;
}

/** Everyone's name, numbered when two people share one, so nobody mistakes who holds a role. */
export function sessionMemberNames(roster: SessionRoster): ReadonlyMap<Id, string> {
  const seen = new Map<string, number>();
  const names = new Map<Id, string>();
  for (const member of [...roster.members].sort((left, right) => left.joinOrder - right.joinOrder)) {
    const count = (seen.get(member.name) ?? 0) + 1;
    seen.set(member.name, count);
    names.set(member.id, count === 1 ? member.name : `${member.name} (${count})`);
  }
  return names;
}

/** Who holds a role, as everyone sees them named. */
export function sessionRoleOwnerName(roster: SessionRoster, role: SessionRole): string {
  return sessionMemberNames(roster).get(roster.owners[role]) ?? 'Someone else';
}

// ─── Live intents (operator → host) ─────────────────────────────────

export type SessionLayerKey = 'media' | 'video' | 'content' | 'overlay';
export type SessionTransport = 'audio' | 'video';

/** Absolute and self-contained: nothing here depends on what the sender is browsing. */
export type SessionLiveIntent =
  | { type: 'slide.take'; itemRef: ItemRef; slideId: Id; playlistEntryId: Id | null; kind: 'activate' | 'take' }
  | { type: 'layer.clear'; layer: SessionLayerKey }
  | { type: 'layer.clearAll' }
  | { type: 'layer.showContent' }
  | { type: 'media.set'; assetId: Id }
  | { type: 'overlay.activate'; overlayId: Id }
  | { type: 'overlay.clear'; overlayId: Id }
  | { type: 'overlay.clearAll' }
  | { type: 'overlay.setMode'; mode: 'single' | 'multiple' }
  | { type: 'stage.set'; stageId: Id | null }
  | { type: 'stage.message'; text: string; seconds: number | null }
  | { type: 'stage.clearMessage' }
  | { type: 'transport.arm'; transport: SessionTransport; assetId: Id }
  | { type: 'transport.clear'; transport: SessionTransport }
  | { type: 'transport.setPlaying'; transport: SessionTransport; playing: boolean }
  | { type: 'transport.seek'; transport: SessionTransport; seconds: number }
  | { type: 'transport.setLoop'; transport: SessionTransport; loop: boolean }
  | { type: 'transport.setMuted'; transport: SessionTransport; muted: boolean }
  | { type: 'transport.setVolume'; transport: SessionTransport; volume: number }
  | { type: 'timer.start'; timerId: Id }
  | { type: 'timer.pause'; timerId: Id }
  | { type: 'timer.reset'; timerId: Id }
  | { type: 'schedule.resume'; kind: 'audio-sync' | 'video-sync' | null }
  | { type: 'automation.run'; automationId: Id }
  | { type: 'automation.stop'; automationId: Id; action: 'cancel' | 'revert' }
  | { type: 'automation.cancelAll' }
  | { type: 'cue.run'; cueId: Id };

export function liveIntentRole(intent: SessionLiveIntent): SessionRole {
  return intent.type.startsWith('automation.') || intent.type === 'cue.run' ? 'automation' : 'show';
}

export type SessionActionResult = { ok: true } | { ok: false; reason: string };

/** Something the host's renderer has to run for another operator. Main has already checked the sender's role. */
/** `receivedAtMs` is main's clock, so a window that was busy can tell which requests have already been given up on. */
export type SessionPerformRequest = { requestId: Id; memberId: Id; receivedAtMs: number } & (
  | { kind: 'live'; intent: SessionLiveIntent }
  | { kind: 'stream'; command: unknown }
);

// ─── Live state (host → everyone) ───────────────────────────────────

export interface SessionTransportState {
  assetId: Id | null;
  playing: boolean;
  loop: boolean;
  muted: boolean;
  volume: number;
  /** Position at `sampledAtMs`, host clock. */
  positionSeconds: number;
  sampledAtMs: number;
}

export interface SessionOverlayEntry {
  overlayId: Id;
  state: 'entering' | 'live' | 'exiting';
  startedAt: number;
  exitStartedAt: number | null;
  exitStartOpacity: number;
  stackOrder: number;
  autoClearAt: number | null;
}

/** Long enough for a few sentences, which is already more than a stage can read at a glance. */
export const STAGE_MESSAGE_MAX_LENGTH = 500;

/** What the operator last sent to the people on stage. */
export interface StageMessage {
  text: string;
  sentAtMs: number;
  /** When the host takes it down. Null keeps it up until it is replaced or cleared. */
  clearAtMs: number | null;
}

export interface SessionLiveState {
  /** The content change this state relies on. Hold the state until that change has been applied. */
  contentSeq: number;
  slide: { itemRef: ItemRef; slideId: Id | null; playlistEntryId: Id | null } | null;
  contentVisible: boolean;
  mediaAssetId: Id | null;
  overlayMode: 'single' | 'multiple';
  overlays: SessionOverlayEntry[];
  stageId: Id | null;
  stageMessage: StageMessage | null;
  audio: SessionTransportState;
  video: SessionTransportState;
  timers: Record<Id, TimerRunState>;
  /** Slides following media, and whether an operator has taken over from the schedule. */
  activeSyncKind: 'audio-sync' | 'video-sync' | null;
  scheduleSuspended: boolean;
  automationRuns: AutomationRunView[];
}

// ─── Content changes (host → everyone, and main → renderer) ─────────

/** In a session, `patch.version` equals `seq`. */
export type SessionProjectChange =
  | { epoch: number; seq: number; kind: 'patch'; patch: SnapshotPatch }
  | { epoch: number; seq: number; kind: 'reset'; snapshot: AppSnapshot };

export type SessionStreamView = 'program' | 'preview';

export interface SessionStreamFrame {
  view: SessionStreamView;
  /** JPEG bytes. */
  data: Uint8Array;
}

// ─── RPC inputs ─────────────────────────────────────────────────────

export interface SessionSetNameInput { name: string }
export interface SessionStartInput { name: string }
export interface SessionJoinInput { listingId: Id }
/** Everybody gets the same roles, as far as the host still has them once they are in. */
export interface SessionInviteInput { personIds: Id[]; roles: SessionRole[] }
export interface SessionCancelInviteInput { personId: Id }
export interface SessionDeclineInviteInput { inviteId: Id }
export interface SessionAnswerJoinInput { requestId: Id; accept: boolean; roles: SessionRole[] }
export interface SessionAssignRoleInput { role: SessionRole; memberId: Id }
export interface SessionRequestRoleInput { role: SessionRole }
export interface SessionContinueWithoutInput { memberId: Id }
export interface SessionAnswerRoleInput { requestId: Id; accept: boolean }
export interface SessionPerformedInput { requestId: Id; result: SessionActionResult }

export interface SessionEventPayloads {
  state: SessionState;
  /** Clients, for every change; the host only when its window has reloaded, with the last one it published. */
  live: SessionLiveState;
  /** Everyone in a session, for every content change, including this machine's own. */
  project: SessionProjectChange;
  /** Host only. Answer with `sessionPerformed`. */
  perform: SessionPerformRequest;
  /** Clients only. A `RemoteStudioState`, or null while the host's Stream page is not running. */
  stream: unknown;
  /** Clients only. */
  streamFrame: SessionStreamFrame;
  /** Host only. Whether any operator is watching the Stream page. */
  streamWatched: boolean;
}

// ─── Refusals ───────────────────────────────────────────────────────

/** Why main turned a change down for now. They cross IPC as error text, so both sides use these exact sentences. */
export const SESSION_REFUSALS = {
  notConnected: 'Reconnecting to the host.',
  lostBeforeSaved: 'The host was lost before this change was saved.',
  connectionLost: 'The connection to the host was lost. This change was not saved.',
  tooMany: 'Too many changes at once.',
  removesLive: 'Only the Show operator can remove it.',
  turnsOnLive: 'Only the Show operator can turn it on.',
} as const;

/** The same change could go through later: something is live, or the host cannot be reached. */
export function isPassingRefusal(message: string): boolean {
  return Object.values(SESSION_REFUSALS).some((sentence) => message.includes(sentence));
}

// ─── Decoders ───────────────────────────────────────────────────────

const MAX_NAME = 80;

const name: Decoder<string> = (value, context) => {
  const text = d.nonEmptyString(value, context).trim();
  if (text.length === 0 || text.length > MAX_NAME) fail(context, `must be 1 to ${MAX_NAME} characters`);
  return text;
};
const id: Decoder<Id> = (value, context) => {
  const text = d.nonEmptyString(value, context);
  if (text.length > 128) fail(context, 'is too long');
  return text;
};
const literal = <const T extends string>(expected: T): Decoder<T> => d.enumOf([expected]) as Decoder<T>;
const unitNumber: Decoder<number> = (value, context) => {
  const number = d.nonNegativeNumber(value, context);
  if (number > 1) fail(context, 'must be within [0, 1]');
  return number;
};

const stageMessageText: Decoder<string> = (value, context) => {
  const text = d.nonEmptyString(value, context);
  if (text.length > STAGE_MESSAGE_MAX_LENGTH) fail(context, 'is too long');
  return text;
};

const role = d.enumOf(SESSION_ROLES);
const layer = d.enumOf(['media', 'video', 'content', 'overlay']);
const transport = d.enumOf(['audio', 'video']);
const itemRef: Decoder<ItemRef> = d.object({ required: { type: d.enumOf(['presentation', 'lyric']), id } });

export const decodeSessionRole: Decoder<SessionRole> = role;

const LIVE_INTENTS: { [K in SessionLiveIntent['type']]: Decoder<Extract<SessionLiveIntent, { type: K }>> } = {
  'slide.take': d.object({
    required: {
      type: literal('slide.take'), itemRef, slideId: id, playlistEntryId: d.nullable(id),
      kind: d.enumOf(['activate', 'take']),
    },
  }),
  'layer.clear': d.object({ required: { type: literal('layer.clear'), layer } }),
  'layer.clearAll': d.object({ required: { type: literal('layer.clearAll') } }),
  'layer.showContent': d.object({ required: { type: literal('layer.showContent') } }),
  'media.set': d.object({ required: { type: literal('media.set'), assetId: id } }),
  'overlay.activate': d.object({ required: { type: literal('overlay.activate'), overlayId: id } }),
  'overlay.clear': d.object({ required: { type: literal('overlay.clear'), overlayId: id } }),
  'overlay.clearAll': d.object({ required: { type: literal('overlay.clearAll') } }),
  'overlay.setMode': d.object({ required: { type: literal('overlay.setMode'), mode: d.enumOf(['single', 'multiple']) } }),
  'stage.set': d.object({ required: { type: literal('stage.set'), stageId: d.nullable(id) } }),
  'stage.message': d.object({
    required: { type: literal('stage.message'), text: stageMessageText, seconds: d.nullable(d.nonNegativeNumber) },
  }),
  'stage.clearMessage': d.object({ required: { type: literal('stage.clearMessage') } }),
  'transport.arm': d.object({ required: { type: literal('transport.arm'), transport, assetId: id } }),
  'transport.clear': d.object({ required: { type: literal('transport.clear'), transport } }),
  'transport.setPlaying': d.object({ required: { type: literal('transport.setPlaying'), transport, playing: d.boolean } }),
  'transport.seek': d.object({ required: { type: literal('transport.seek'), transport, seconds: d.nonNegativeNumber } }),
  'transport.setLoop': d.object({ required: { type: literal('transport.setLoop'), transport, loop: d.boolean } }),
  'transport.setMuted': d.object({ required: { type: literal('transport.setMuted'), transport, muted: d.boolean } }),
  'transport.setVolume': d.object({ required: { type: literal('transport.setVolume'), transport, volume: unitNumber } }),
  'timer.start': d.object({ required: { type: literal('timer.start'), timerId: id } }),
  'timer.pause': d.object({ required: { type: literal('timer.pause'), timerId: id } }),
  'timer.reset': d.object({ required: { type: literal('timer.reset'), timerId: id } }),
  'schedule.resume': d.object({
    required: { type: literal('schedule.resume'), kind: d.nullable(d.enumOf(['audio-sync', 'video-sync'])) },
  }),
  'automation.run': d.object({ required: { type: literal('automation.run'), automationId: id } }),
  'automation.stop': d.object({
    required: { type: literal('automation.stop'), automationId: id, action: d.enumOf(['cancel', 'revert']) },
  }),
  'automation.cancelAll': d.object({ required: { type: literal('automation.cancelAll') } }),
  'cue.run': d.object({ required: { type: literal('cue.run'), cueId: id } }),
};

export const decodeSessionLiveIntent: Decoder<SessionLiveIntent> = (value, context) => {
  const type = d.record(value, context).type;
  if (typeof type !== 'string' || !Object.hasOwn(LIVE_INTENTS, type)) fail(context, 'is not a live action');
  return LIVE_INTENTS[type as SessionLiveIntent['type']](value, context);
};

const transportState: Decoder<SessionTransportState> = d.object({
  required: {
    assetId: d.nullable(id), playing: d.boolean, loop: d.boolean, muted: d.boolean, volume: unitNumber,
    positionSeconds: d.nonNegativeNumber, sampledAtMs: d.finiteNumber,
  },
});

const timerRunState: Decoder<TimerRunState> = d.object({
  required: {
    status: d.enumOf(['idle', 'running', 'paused']), startedAtMs: d.nullable(d.finiteNumber), accumulatedMs: d.finiteNumber,
  },
});

function mapOf<T>(item: Decoder<T>): Decoder<Record<Id, T>> {
  return (value, context) => Object.fromEntries(
    Object.entries(d.record(value, context)).map(([key, entry]) => [key, item(entry, { ...context, path: `${context.path}.${key}` })]),
  );
}

const automationRun: Decoder<AutomationRunView> = (value, context) => {
  d.object({
    required: {
      runId: id, automationId: id, startedAt: d.finiteNumber, endedAt: d.nullable(d.finiteNumber),
      steps: mapOf(d.object({
        required: { status: d.enumOf(['running', 'done', 'failed', 'stopped']) },
        optional: { endsAt: d.finiteNumber, error: d.string },
      })),
      paths: mapOf(d.string),
    },
    optional: { outcome: d.nullable(d.enumOf(['finished', 'failed', 'cancelled'])) },
  })(value, context);
  // Checked field by field above; the union of step marks is display-only.
  return value as AutomationRunView;
};

export const decodeSessionLiveState: Decoder<SessionLiveState> = d.object({
  required: {
    contentSeq: d.nonNegativeNumber,
    slide: d.nullable(d.object({ required: { itemRef, slideId: d.nullable(id), playlistEntryId: d.nullable(id) } })),
    contentVisible: d.boolean,
    mediaAssetId: d.nullable(id),
    overlayMode: d.enumOf(['single', 'multiple']),
    overlays: d.arrayOf(d.object({
      required: {
        overlayId: id, state: d.enumOf(['entering', 'live', 'exiting']), startedAt: d.finiteNumber,
        exitStartedAt: d.nullable(d.finiteNumber), exitStartOpacity: d.finiteNumber, stackOrder: d.finiteNumber,
        autoClearAt: d.nullable(d.finiteNumber),
      },
    })),
    stageId: d.nullable(id),
    stageMessage: d.nullable(d.object({
      required: { text: stageMessageText, sentAtMs: d.finiteNumber, clearAtMs: d.nullable(d.finiteNumber) },
    })),
    audio: transportState,
    video: transportState,
    timers: mapOf(timerRunState),
    activeSyncKind: d.nullable(d.enumOf(['audio-sync', 'video-sync'])),
    scheduleSuspended: d.boolean,
    automationRuns: d.arrayOf(automationRun),
  },
});

export const decodeSessionActionResult: Decoder<SessionActionResult> = (value, context) => (
  d.record(value, context).ok === true
    ? { ok: true }
    : { ok: false, reason: d.object({ required: { ok: d.boolean, reason: d.string } })(value, context).reason }
);

export const decodeSessionStartInput: Decoder<SessionStartInput> = d.object({ required: { name } });
export const decodeSessionSetNameInput: Decoder<SessionSetNameInput> = d.object({ required: { name } });
export const decodeSessionJoinInput: Decoder<SessionJoinInput> = d.object({ required: { listingId: id } });
export const decodeSessionInviteInput: Decoder<SessionInviteInput> = d.object({ required: { personIds: d.arrayOf(id), roles: d.arrayOf(role) } });
export const decodeSessionCancelInviteInput: Decoder<SessionCancelInviteInput> = d.object({ required: { personId: id } });
export const decodeSessionDeclineInviteInput: Decoder<SessionDeclineInviteInput> = d.object({ required: { inviteId: id } });
export const decodeSessionAnswerJoinInput: Decoder<SessionAnswerJoinInput> = d.object({
  required: { requestId: id, accept: d.boolean, roles: d.arrayOf(role) },
});
export const decodeSessionAssignRoleInput: Decoder<SessionAssignRoleInput> = d.object({ required: { role, memberId: id } });
export const decodeSessionRequestRoleInput: Decoder<SessionRequestRoleInput> = d.object({ required: { role } });
export const decodeSessionContinueWithoutInput: Decoder<SessionContinueWithoutInput> = d.object({ required: { memberId: id } });
export const decodeSessionAnswerRoleInput: Decoder<SessionAnswerRoleInput> = d.object({ required: { requestId: id, accept: d.boolean } });
export const decodeSessionPerformedInput: Decoder<SessionPerformedInput> = d.object({
  required: { requestId: id, result: decodeSessionActionResult },
});

/** One picture, capped well above a low-rate 960×540 JPEG. */
export const MAX_SESSION_FRAME_BYTES = 512 * 1024;

export function decodeSessionStreamFrame(value: unknown, context: CodecContext): SessionStreamFrame {
  const frame = d.record(value, context);
  const view = d.enumOf(['program', 'preview'])(frame.view, { ...context, path: 'view' });
  if (!(frame.data instanceof Uint8Array) || frame.data.byteLength === 0 || frame.data.byteLength > MAX_SESSION_FRAME_BYTES) {
    fail({ ...context, path: 'data' }, 'must be a JPEG within the size limit');
  }
  return { view, data: frame.data };
}
