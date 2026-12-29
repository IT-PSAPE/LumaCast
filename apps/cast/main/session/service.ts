import os from 'node:os';
import {
  SESSION_REFUSALS,
  type SessionAccount,
  type SessionEventPayloads,
  type SessionPerson,
  type SessionJoinInput,
  type SessionListing,
  type SessionLiveState,
  type SessionStartInput,
  type SessionState,
  SESSION_OFF,
  SESSION_PROTOCOL_VERSION,
} from '@lumacast/protocol';
import { plainText } from '@lumacast/kernel';
import { ClientRole } from './client-role';
import { NOTES, createDatagramDiscovery, decodeNote, encodeBeacon, encodeNote, localAddresses } from './discovery';
import { RateLimiter } from './guards';
import { HostRole } from './host-role';
import { accountIdOf, createIdentity, digest, joinCode, joinCommitment, memberIdOf, personProofParts, randomToken, sign } from './identity';
import { startTicking } from './link';
import { MediaMirror } from './media-mirror';
import { errorMessage, peersOf, sessionNow, type SessionEnding, type SessionNode } from './node';
import { NodeClient, type Endpoint, type Peer } from './node-client';
import { NodeServer, PATHS } from './node-server';
import { createRoster, memberOf, onlineCount, promoteMember } from './roster';
import type { SessionClock, SessionService, SessionServiceOptions, SessionTiming } from './service-contract';
import { SessionSettingsStore } from './session-settings';
import { MAX_ADDRESSES, MEDIA_FILE_NAME, decodeJoinOffer, type Beacon, type InviteNote, type Presence, type WireMember, type WireRoster } from './wire';

export const SESSION_PORT = 47_820;
const MAX_LISTINGS = 64;
const MAX_LISTING_ENDPOINTS = 4;
const MAX_ENDED = 64;
const MAX_PEOPLE = 256;
const MAX_INVITES = 16;
const MAX_DECLINED = 64;
/** Datagrams get lost, so the last one is sent twice. */
const GOODBYE_AGAIN_MS = 250;
const DEFAULT_MAX_UPLOAD_BYTES = 16 * 1024 ** 3;

const DEFAULT_TIMING: SessionTiming = {
  beaconMs: 2_000,
  listingExpiryMs: 7_000,
  heartbeatMs: 1_000,
  lostMs: 4_000,
  retryMs: 1_000,
  dialTimeoutMs: 2_000,
  performTimeoutMs: 5_000,
  rosterAckMs: 1_000,
  joinAnswerMs: 5 * 60_000,
  mirrorRetryMs: 15_000,
};

const SYSTEM_CLOCK: SessionClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

const GONE = 'That session has ended, or its host can no longer be reached.';
const BROADCASTING = 'Stop streaming and recording before you join a session.';

interface Listing {
  id: string;
  beacon: Beacon;
  endpoints: Map<string, Endpoint>;
  seenAt: number;
  /** Another session was announced from the same place since, so this one is most likely over. */
  superseded: boolean;
  /** It was announced again after that, so it is not over, and the other announcement may be forged. */
  contested: boolean;
}

function listingId(sessionId: string, hostKey: string): string {
  return digest('listing', sessionId, hostKey).toString('base64url').slice(0, 24);
}

interface Person {
  presence: Presence;
  seenAt: number;
}

/** Received, and gone again once the host stops sending it. */
interface Invite {
  listingId: string;
  token: string;
  seenAt: number;
}

/** Which project this machine has open, and so what closing the session has to put back. */
type OpenProject =
  | 'library'
  /** Its own library, numbered for others to follow. */
  | 'hosted-library'
  | 'copy'
  /** A copy this machine took over with. It may hold work nobody else has, so it is never thrown away. */
  | 'copy-of-record';

interface ActiveSession {
  node: SessionNode;
  role: HostRole | ClientRole;
  project: OpenProject;
  mirror: MediaMirror | null;
  pendingMedia: number;
  stopBeacon: () => void;
  /** Names of the live media the mirror last put first. */
  urgent: string;
  /** Put away when this machine gave way to another host. */
  keptCopy: { id: string; name: string } | null;
}

type Phase =
  | { kind: 'off' }
  | { kind: 'opening' }
  | { kind: 'joining'; listingId: string; sessionName: string; hostName: string; code: string | null; session: ActiveSession | null }
  | { kind: 'in-session'; session: ActiveSession };

/** Until its operator gives one, a machine goes by its own name. */
function machineName(): string {
  return plainText(os.hostname().split('.')[0], 80) || 'LumaCast';
}

export function createSessionService(options: SessionServiceOptions): SessionService {
  return new LocalSessionService(options);
}

class LocalSessionService implements SessionService {
  private readonly timing: SessionTiming;
  private readonly clock: SessionClock;
  private readonly discovery;
  private readonly settings: SessionSettingsStore;
  private readonly datagramLimit = new RateLimiter(1_000, 100, 200);
  private readonly listings = new Map<string, Listing>();
  /** Listings whose host said it was over, and up to which epoch. A late or replayed beacon must not bring them back. */
  private readonly ended = new Map<string, number>();
  /** Everybody on the network who has used sessions, by person. */
  private readonly people = new Map<string, Person>();
  private readonly invites = new Map<string, Invite>();
  /** Tokens of the invitations this operator declined, so that they do not come back. */
  private readonly declined = new Set<string>();
  private phase: Phase = { kind: 'off' };
  private lastEnd: Extract<SessionState, { phase: 'off' }>['lastEnd'] = null;
  private keptCopy: Extract<SessionState, { phase: 'off' }>['keptCopy'] = null;
  private published = JSON.stringify(SESSION_OFF);
  /** Shown until this machine's own library is open again, because `off` tells the renderer to read it. */
  private closingState: SessionState | null = null;
  private entering: Promise<void> = Promise.resolve();
  private listening = false;
  private stopSweep: () => void = () => undefined;
  private closing: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(private readonly options: SessionServiceOptions) {
    this.timing = { ...DEFAULT_TIMING, ...options.timing };
    this.clock = options.clock ?? SYSTEM_CLOCK;
    this.discovery = options.discovery ?? createDatagramDiscovery();
    this.settings = new SessionSettingsStore(options.userDataPath);
    if (this.settings.hasBeenUsed()) this.listen();
    this.closing = Promise.resolve().then(() => this.refreshKeptCopy());
  }

  // ─── State ──────────────────────────────────────────────────────────

  getState(): SessionState {
    const { phase } = this;
    if (this.closingState) return this.closingState;
    if (phase.kind === 'off' || phase.kind === 'opening') return this.offState();
    const { session } = phase;
    if (!session || (session.role.kind === 'client' && session.role.stage !== 'active')) {
      if (phase.kind !== 'joining') return this.offState();
      const stage = session?.role.kind === 'client' && session.role.stage === 'copying' ? 'copying' : 'waiting';
      return { phase: 'joining', listingId: phase.listingId, listings: this.shownListings(), sessionName: phase.sessionName, hostName: phase.hostName, code: phase.code, stage };
    }
    const { node, role, pendingMedia } = session;
    const { members, hostId, owners } = node.roster!;
    return {
      phase: 'active',
      sessionId: node.sessionId,
      sessionName: node.sessionName,
      epoch: node.epoch,
      selfId: node.identity.id,
      roster: { hostId, owners, members: members.map(({ id, name, joinOrder, canHost, online }) => ({ id, name, joinOrder, canHost, online })) },
      connection: role.kind === 'client' ? role.connection : 'connected',
      keptOutBy: role.kind === 'client' ? role.keptOutBy : null,
      keptCopy: session.keptCopy,
      joinRequests: role.kind === 'host' ? role.joinRequests : [],
      people: role.kind === 'host' ? this.shownPeople(node.sessionId) : [],
      invitations: role.kind === 'host' ? role.invitations : [],
      roleRequests: role.roleRequests,
      clockOffsetMs: node.clockOffsetMs,
      pendingMedia,
    };
  }

  replay(): void {
    if (this.phase.kind === 'in-session') this.phase.session.role.replay();
  }

  private shownListings(): SessionListing[] {
    return [...this.listings.values()].filter((listing) => !listing.superseded).map(({ id, beacon }) => ({
      id, name: beacon.name, hostName: beacon.hostName, memberCount: beacon.memberCount, compatible: beacon.version === SESSION_PROTOCOL_VERSION,
    }));
  }

  /** Everybody but those in this machine's own session. */
  private shownPeople(ownSession: string | null): SessionPerson[] {
    return [...this.people].filter(([, { presence }]) => !presence.sessionId || presence.sessionId !== ownSession).map(([id, { presence }]) => {
      const { version, personKey, name, sessionId } = presence;
      const status = version !== SESSION_PROTOCOL_VERSION ? 'incompatible' : sessionId ? 'in-session' : 'available';
      return { id, name, accountId: accountIdOf(personKey), status };
    });
  }

  private offState(): SessionState {
    const listings = this.shownListings();
    const invites = [...this.invites].flatMap(([id, invite]) => {
      const listing = listings.find((entry) => entry.id === invite.listingId && entry.compatible);
      return listing ? [{ id, listingId: listing.id, sessionName: listing.name, hostName: listing.hostName }] : [];
    });
    return { phase: 'off', listings, people: this.shownPeople(null), invites, lastEnd: this.lastEnd, keptCopy: this.keptCopy };
  }

  private readonly stateChanged = (): void => {
    const state = this.getState();
    const text = JSON.stringify(state);
    if (text === this.published || this.disposed) return;
    this.published = text;
    this.options.onEvent('state', state);
  };

  private get session(): ActiveSession | null {
    return this.phase.kind === 'in-session' || this.phase.kind === 'joining' ? this.phase.session : null;
  }

  private get host(): HostRole | null {
    const role = this.session?.role;
    return role?.kind === 'host' ? role : null;
  }

  private get client(): ClientRole | null {
    const role = this.session?.role;
    return role?.kind === 'client' ? role : null;
  }

  // ─── Finding sessions ───────────────────────────────────────────────

  discover(): SessionAccount {
    this.settings.markUsed();
    this.listen();
    return { name: this.operatorName, id: accountIdOf(this.settings.person().publicKey) };
  }

  private get operatorName(): string {
    return this.settings.name ?? machineName();
  }

  setName({ name }: Parameters<SessionService['setName']>[0]): void {
    const plain = plainText(name, 80);
    if (!plain) throw new Error('Enter your name.');
    this.settings.setName(plain);
    if (this.listening) this.announcePresence();
  }

  private announcePresence(): void {
    const person = this.settings.person();
    const { phase } = this;
    this.discovery.send(encodeNote(NOTES.presence, {
      version: SESSION_PROTOCOL_VERSION, personKey: person.publicKey, name: this.operatorName,
      sessionId: phase.kind === 'in-session' ? phase.session.node.sessionId : null,
    }, person));
  }

  private listen(): void {
    if (this.listening || this.disposed) return;
    this.listening = true;
    this.discovery.listen((data, address) => this.heard(data, address));
    this.stopSweep = startTicking(this.clock, this.timing.beaconMs, (now) => {
      for (const [id, listing] of this.listings) if (now - listing.seenAt > this.timing.listingExpiryMs) this.listings.delete(id);
      for (const seen of [this.people, this.invites]) {
        for (const [id, { seenAt }] of seen) if (now - seenAt > this.timing.listingExpiryMs) seen.delete(id);
      }
      this.stateChanged();
      this.announcePresence();
    });
    this.announcePresence();
  }

  private heardPresence(presence: Presence, now: number): void {
    const id = memberIdOf(presence.personKey);
    const name = plainText(presence.name, 80);
    if (!name || id === this.settings.person().id || (!this.people.has(id) && this.people.size >= MAX_PEOPLE)) return;
    this.people.set(id, { presence: { ...presence, name }, seenAt: now });
    this.stateChanged();
  }

  private heardInvite(note: InviteNote, now: number): void {
    const person = this.settings.person();
    if (note.to !== person.id || this.phase.kind === 'in-session') return;
    if (this.declined.has(note.token)) {
      // Said again for as long as the host goes on asking, because the answer may have been lost.
      this.sendDecline(note.sessionId, note.token);
      return;
    }
    const id = listingId(note.sessionId, note.hostKey);
    if (!this.invites.has(id) && this.invites.size >= MAX_INVITES) return;
    this.invites.set(id, { listingId: id, token: note.token, seenAt: now });
    this.stateChanged();
  }

  private sendDecline(sessionId: string, token: string): void {
    const person = this.settings.person();
    this.discovery.send(encodeNote(NOTES.decline, { sessionId, personKey: person.publicKey, token }, person));
  }

  /**
   * Datagrams can come from anybody, so all they do is list a session or a person, show or answer an invitation,
   * or make a host ask a member a question.
   */
  private heard(data: Uint8Array, address: string): void {
    const now = this.clock.now();
    if (this.disposed || !this.datagramLimit.take(address, now)) return;
    const { session } = this;
    const presence = decodeNote(NOTES.presence, data);
    if (presence) return this.heardPresence(presence, now);
    const invite = decodeNote(NOTES.invite, data);
    if (invite) return this.heardInvite(invite, now);
    const decline = decodeNote(NOTES.decline, data);
    if (decline) {
      if (session?.node.sessionId === decline.sessionId) this.host?.inviteDeclined(memberIdOf(decline.personKey), decline.token);
      return;
    }
    const beacon = decodeNote(NOTES.beacon, data);
    if (!beacon) return;
    const hostId = memberIdOf(beacon.hostKey);
    const endpoint = { address, port: beacon.port };
    const id = listingId(beacon.sessionId, beacon.hostKey);
    if (beacon.ended) {
      // Signed with the key of the host it is about, so nobody else can take a session off the list.
      if (this.listings.has(id)) this.forget(id, beacon.epoch);
      return;
    }
    if (session && beacon.sessionId === session.node.sessionId) {
      // Anybody can sign one with a new key. Only where a member is matters to anyone.
      if (session.node.roster && memberOf(session.node.roster, hostId)) session.node.rumours.set(hostId, endpoint);
      if (session.role.kind === 'host') void session.role.checkRival(hostId, endpoint);
      return;
    }
    const name = plainText(beacon.name, 80);
    const hostName = plainText(beacon.hostName, 80);
    if (!name || !hostName) return;
    if (beacon.epoch <= (this.ended.get(id) ?? -1)) return;
    const listing = this.listings.get(id) ?? { id, beacon, endpoints: new Map<string, Endpoint>(), seenAt: now, superseded: false, contested: false };
    if (!this.listings.has(id) && this.listings.size >= MAX_LISTINGS) return;
    const key = `${address}:${beacon.port}`;
    for (const other of this.listings.values()) {
      if (other.id !== id && other.endpoints.has(key) && !other.contested) other.superseded = true;
    }
    this.listings.set(id, {
      ...listing, beacon: { ...beacon, name, hostName }, seenAt: now, superseded: false, contested: listing.contested || listing.superseded,
    });
    if (!listing.endpoints.has(key) && listing.endpoints.size >= MAX_LISTING_ENDPOINTS) {
      listing.endpoints.delete(listing.endpoints.keys().next().value!);
    }
    listing.endpoints.set(key, endpoint);
    this.stateChanged();
  }

  private forget(id: string, epoch: number): void {
    this.ended.delete(id);
    if (this.ended.size >= MAX_ENDED) this.ended.delete(this.ended.keys().next().value!);
    this.ended.set(id, epoch);
    this.listings.delete(id);
    this.stateChanged();
  }

  private startBeacon(session: ActiveSession): void {
    const beacon = (ended: boolean): Buffer => {
      const { node } = session;
      return encodeBeacon({
        version: SESSION_PROTOCOL_VERSION, sessionId: node.sessionId, epoch: node.epoch, name: node.sessionName, hostName: node.selfName,
        hostKey: node.identity.publicKey, memberCount: onlineCount(node.roster!), port: node.server.port, ended,
      }, node.identity);
    };
    const announce = () => {
      this.discovery.send(beacon(false));
      this.announceInvites(session);
    };
    announce();
    const stop = startTicking(this.clock, this.timing.beaconMs, announce);
    session.stopBeacon = () => {
      session.stopBeacon = () => undefined;
      stop();
      const goodbye = beacon(true);
      this.discovery.send(goodbye);
      this.clock.setTimeout(() => { if (!this.disposed) this.discovery.send(goodbye); }, GOODBYE_AGAIN_MS);
    };
  }

  private announceInvites({ node, role }: ActiveSession): void {
    if (role.kind !== 'host') return;
    for (const { personId, token } of role.openInvitations) {
      this.discovery.send(encodeNote(NOTES.invite, { sessionId: node.sessionId, hostKey: node.identity.publicKey, to: personId, token }, node.identity));
    }
  }

  // ─── Starting and joining ───────────────────────────────────────────

  private assertOff(): void {
    if (this.disposed) throw new Error('LumaCast is closing.');
    if (this.phase.kind !== 'off') throw new Error('This machine is already in a session.');
  }

  private enter(run: () => Promise<void>): Promise<void> {
    const entering = run();
    this.entering = entering.catch(() => undefined);
    return entering;
  }

  start(input: SessionStartInput): Promise<void> {
    return this.enter(() => this.startHosting(input));
  }

  join(input: SessionJoinInput): Promise<void> {
    return this.enter(() => this.startJoining(input));
  }

  private async startHosting(input: SessionStartInput): Promise<void> {
    this.assertOff();
    this.phase = { kind: 'opening' };
    let session: ActiveSession | null = null;
    try {
      await this.closing;
      this.discover();
      const node = this.createNode(randomToken(), input.name);
      await node.server.listen();
      node.epoch = 1;
      node.highestEpoch = 1;
      const local = (this.options.localAddresses ?? localAddresses)().slice(0, MAX_ADDRESSES);
      const self: WireMember = {
        id: node.identity.id, name: node.selfName, joinOrder: 0, canHost: true, online: true,
        publicKey: node.identity.publicKey, addresses: local.length > 0 ? local : ['127.0.0.1'], port: node.server.port,
      };
      node.roster = createRoster(self);
      session = this.createSession(node, this.createHost(node, false));
      session.project = 'hosted-library';
      await (session.role as HostRole).open([]);
      if (this.disposed) throw new Error('LumaCast is closing.');
      this.phase = { kind: 'in-session', session };
      this.lastEnd = null;
      this.invites.clear();
      this.startBeacon(session);
      this.announcePresence();
      this.stateChanged();
    } catch (error) {
      if (session) await this.dismantle(session, false);
      this.phase = { kind: 'off' };
      this.stateChanged();
      throw error;
    }
  }

  private async startJoining(input: SessionJoinInput): Promise<void> {
    this.assertOff();
    const listing = this.listings.get(input.listingId);
    if (!listing) throw new Error('That session is no longer on the network.');
    const { beacon } = listing;
    if (beacon.version !== SESSION_PROTOCOL_VERSION) throw new Error('The host runs a different version of LumaCast.');
    const joining: Extract<Phase, { kind: 'joining' }> = {
      kind: 'joining', listingId: listing.id, sessionName: beacon.name, hostName: beacon.hostName, code: null, session: null,
    };
    this.phase = joining;
    this.stateChanged();
    let node: SessionNode | null = null;
    const assertStillJoining = () => { if (this.phase !== joining) throw new Error('Joining was cancelled.'); };
    try {
      await this.closing;
      if (await this.options.isBroadcasting()) throw new Error(BROADCASTING);
      assertStillJoining();
      node = this.createNode(beacon.sessionId, beacon.name);
      this.asking = node.client;
      const hostId = memberIdOf(beacon.hostKey);
      this.joiningHost = { id: hostId, key: beacon.hostKey };
      await node.server.listen();
      assertStillJoining();
      const { peer, code } = await this.askToJoin(node, listing);
      const opened = await node.client.openChannel(peer);
      if (this.phase !== joining) opened.socket.destroy();
      assertStillJoining();
      const role = this.createClient(node, false);
      joining.session = this.createSession(node, role);
      joining.code = code;
      this.lastEnd = null;
      role.attach(peer, opened);
      this.stateChanged();
    } catch (error) {
      node?.client.close();
      await node?.server.close();
      if (this.phase === joining) {
        this.phase = { kind: 'off' };
        this.lastEnd = { reason: 'not-joined', message: error instanceof Error ? error.message : null };
        this.stateChanged();
      }
      throw error;
    } finally {
      if (this.asking === node?.client) this.asking = null;
    }
  }

  /** The host this machine is asking, which is not in any roster yet but must get an answer when it checks back. */
  private joiningHost: { id: string; key: string } | null = null;

  /** Asking for a place in a session that this machine is not connected to yet. */
  private asking: NodeClient | null = null;

  private async askToJoin(node: SessionNode, { beacon, endpoints }: Listing): Promise<{ peer: Peer; code: string }> {
    const { identity, sessionId, selfName, client, server } = node;
    const hostId = memberIdOf(beacon.hostKey);
    const nonce = randomToken();
    const person = this.settings.person();
    const commitment = joinCommitment(identity.publicKey, nonce, selfName, server.port);
    // Everywhere at once, so that a session that is gone says so after one timeout at most.
    const known = [...endpoints.values()].reverse();
    const answers = await Promise.all(known.map((endpoint) => (
      client.probe({ id: hostId, publicKey: beacon.hostKey, ...endpoint }, { hosting: true, port: server.port, sentAt: sessionNow(node) })
    )));
    let failure: unknown = new Error(GONE);
    // Newest first: a beacon replayed from another address leads nowhere, because its sender cannot sign the offer.
    for (const endpoint of known.filter((_, index) => answers[index]?.hosting)) {
      try {
        const signed = await client.postForSigned(endpoint, PATHS.join, {
          version: SESSION_PROTOCOL_VERSION, sessionId, hostId, name: selfName, port: server.port, commitment,
        });
        const offer = client.verifySigned(beacon.hostKey, 'join-offer', signed, decodeJoinOffer);
        if (offer.publicKey !== beacon.hostKey || offer.commitment !== commitment) throw new Error('The host sent an answer to another request.');
        await client.postSigned(endpoint, PATHS.reveal, 'join-reveal', {
          requestId: offer.requestId, publicKey: identity.publicKey, nonce, personKey: person.publicKey,
          personProof: sign(person, 'person', ...personProofParts({
            sessionId, hostKey: beacon.hostKey, requestId: offer.requestId, joinerKey: identity.publicKey,
          })),
        });
        return {
          peer: { id: hostId, publicKey: beacon.hostKey, ...endpoint },
          code: joinCode({ sessionId, hostKey: beacon.hostKey, joinerKey: identity.publicKey, hostNonce: offer.nonce, joinerNonce: nonce }),
        };
      } catch (error) {
        failure = error;
      }
    }
    throw new Error(errorMessage(failure));
  }

  // ─── Building a node ────────────────────────────────────────────────

  private createNode(sessionId: string, sessionName: string): SessionNode {
    const selfName = this.operatorName;
    const { clock, timing, options } = this;
    const identity = createIdentity();
    const maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
    const server = new NodeServer({
      identity, sessionId, maxUploadBytes, retryMs: timing.retryMs,
      bindAddress: options.bindAddress ?? '0.0.0.0',
      port: options.port ?? SESSION_PORT,
      onPortChange: options.onPortChange,
      now: () => clock.now(),
      sessionNow: () => sessionNow(node),
      rosterKey: (id) => {
        if (node.roster) return memberOf(node.roster, id)?.publicKey ?? null;
        return this.joiningHost?.id === id ? this.joiningHost.key : null;
      },
      channelKey: (id) => this.host?.channelKey(id) ?? null,
      isHosting: () => this.session?.node === node && this.phase.kind === 'in-session' && this.session.role.kind === 'host',
      joinCommit: (request, address) => this.host!.joinCommit(request, address),
      joinReveal: (request, address) => this.host!.joinReveal(request, address),
      probe: ({ id, known, fresh, hosting, address, port }) => {
        const role = this.session?.node === node ? this.session.role : null;
        const active = role?.kind === 'host' && this.phase.kind === 'in-session' ? role : null;
        // Taking over counts already, or a host that comes back meanwhile would collect the members again.
        const host = active ?? (role ? this.opening : null);
        if (active && known && hosting) void active.checkRival(id, { address, port });
        if (fresh && !hosting) node.searching.set(id, clock.now());
        return {
          known, hosting: host !== null, hostId: node.roster?.hostId ?? null, epoch: node.epoch,
          connected: host !== null || (role?.kind === 'client' && role.isConnected),
          changedAt: node.changedAt,
          ...(host ? host.standing() : { online: 0, doubted: role?.kind === 'client' && role.isBehind, followers: [] }),
        };
      },
      continued: ({ id, address, port }) => {
        const role = this.session?.node === node && this.phase.kind === 'in-session' ? this.session.role : null;
        if (role?.kind === 'host') void role.continuedWithout(id, { address, port });
      },
      onChannel: (channel) => {
        if (this.host) this.host.accept(channel);
        else channel.socket.destroy();
      },
      libraryFile: (fileName) => options.project.libraryFile(fileName),
      receiveMedia: (fileName, body, limit) => options.project.receiveMedia(fileName, body, limit),
    });
    const node: SessionNode = {
      sessionId, identity, selfName, sessionName: plainText(sessionName, 80) || 'Session', project: options.project, timing, clock, server,
      client: new NodeClient({ identity, sessionId, dialTimeoutMs: timing.dialTimeoutMs, connect: options.connect }),
      roster: null, epoch: 0, highestEpoch: 0, followedAt: 0, changedAt: 0, live: null, stream: null, clockOffsetMs: 0, hints: new Map(), rumours: new Map(), searching: new Map(), passedOver: new Set(), gaveWayTo: null, olderCopies: new Set(),
      emit: (event, payload) => {
        if (this.disposed || (this.session !== null && this.session.node !== node)) return;
        this.beforeEvent(event);
        options.onEvent(event, payload);
      },
      stateChanged: () => {
        this.entered(node);
        this.stateChanged();
      },
      finish: (ending) => { if (this.session?.node === node) void this.finish(ending); },
    };
    return node;
  }

  private createSession(node: SessionNode, role: HostRole | ClientRole): ActiveSession {
    return { node, role, project: 'library', mirror: null, pendingMedia: 0, stopBeacon: () => undefined, urgent: '', keptCopy: null };
  }

  private createHost(node: SessionNode, promoted: boolean, stale = false): HostRole {
    return new HostRole(node as SessionNode & { roster: WireRoster }, promoted, stale, (winner, known) => this.stepDown(node, winner, known));
  }

  private createClient(node: SessionNode, wasHost: boolean): ClientRole {
    return new ClientRole(node, {
      wasHost,
      keepCopy: async () => {
        const { session } = this;
        if (session?.node !== node) return;
        await this.options.project.close({ keep: true });
        await this.refreshKeptCopy();
        session.keptCopy = this.keptCopy;
      },
      beforeFirstCopy: async () => {
        const { session } = this;
        if (session?.node !== node) return;
        if (wasHost) {
          const keep = session.project === 'copy-of-record';
          await this.options.project.close({ keep });
          if (keep) {
            await this.refreshKeptCopy();
            session.keptCopy = this.keptCopy;
          }
        } else if (await this.options.isBroadcasting()) {
          throw new Error(BROADCASTING);
        }
        session.project = 'copy';
      },
      takeOver: (reachable) => void this.takeOver(node, reachable),
    });
  }

  /** A joiner is in the session from the moment its copy is open. */
  private entered(node: SessionNode): void {
    const { phase } = this;
    if (phase.kind !== 'joining' || phase.session?.node !== node) return;
    if (phase.session.role.kind !== 'client' || phase.session.role.stage !== 'active') return;
    this.phase = { kind: 'in-session', session: phase.session };
    this.joiningHost = null;
    this.invites.clear();
    this.announcePresence();
    this.startMirror(phase.session);
  }

  private beforeEvent(event: keyof SessionEventPayloads): void {
    const { session } = this;
    if (!session?.mirror) return;
    if (event === 'project') session.mirror.refresh();
    if (event === 'live') this.prioritise(session);
  }

  private prioritise(session: ActiveSession): void {
    const { live } = session.node;
    const urgent = JSON.stringify([live?.slide, live?.mediaAssetId, live?.audio.assetId, live?.video.assetId, live?.overlays.map((entry) => entry.overlayId)]);
    if (urgent === session.urgent) return;
    session.urgent = urgent;
    session.mirror?.refresh();
  }

  private startMirror(session: ActiveSession): void {
    session.mirror = new MediaMirror({
      clock: this.clock, retryMs: this.timing.mirrorRetryMs,
      missing: () => this.options.project.missingMedia(session.node.live),
      fetch: (fileName) => this.fetchMedia(fileName, { method: 'GET', range: null }),
      receive: (fileName, body) => this.options.project.receiveMedia(fileName, body, this.options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES),
      onPending: (count) => {
        session.pendingMedia = count;
        this.stateChanged();
      },
    });
  }

  // ─── Changing host ──────────────────────────────────────────────────

  private async takeOver(node: SessionNode, reachable: ReadonlySet<string>): Promise<void> {
    const { session } = this;
    if (session?.node !== node || !node.roster) return;
    const previous = session.role as ClientRole;
    try {
      await previous.settled();
      if (this.session !== session) return;
      const isCopy = session.project === 'copy' || session.project === 'copy-of-record';
      const epoch = node.highestEpoch + 1;
      const roster = promoteMember(node.roster, node.identity.id, reachable);
      // The studio of the lost host is gone with it.
      Object.assign(node, { epoch, highestEpoch: epoch, roster, clockOffsetMs: 0, stream: null });
      const host = this.createHost(node, isCopy, previous.isBehind || previous.hasChosen);
      if (isCopy) session.project = 'copy-of-record';
      this.opening = host;
      await host.open(reachable);
      if (this.session !== session) return;
      session.role = host;
      node.emit('streamWatched', false);
      this.startBeacon(session);
      this.stateChanged();
    } catch (error) {
      if (this.session !== session) return;
      console.error('[Session] Taking over failed:', error);
      await this.finish({ reason: 'failed', message: errorMessage(error), keepCopy: true });
    } finally {
      this.opening = null;
    }
  }

  /** A host still opening its project; it is not the session's role until that has worked. */
  private opening: HostRole | null = null;

  private stepDown(node: SessionNode, winner: Endpoint & { id: string }, known: boolean): void {
    const { session } = this;
    if (session?.node !== node || !node.roster) return;
    session.stopBeacon();
    if (!known) {
      void this.finish({ reason: 'replaced', message: 'Another machine is hosting now. Ask to join again.', keepCopy: true });
      return;
    }
    node.roster = { ...node.roster, hostId: winner.id };
    node.hints.set(winner.id, { address: winner.address, port: winner.port });
    const role = this.createClient(node, true);
    session.role = role;
    if (!session.mirror) this.startMirror(session);
    this.stateChanged();
    void role.search();
  }

  // ─── Ending ─────────────────────────────────────────────────────────

  async leave(): Promise<void> {
    const { phase } = this;
    if (phase.kind === 'off') return;
    if (phase.kind === 'opening') throw new Error('The session is still starting.');
    const { session } = phase;
    if (!session) {
      this.phase = { kind: 'off' };
      this.asking?.close();
      this.stateChanged();
      return;
    }
    const { role } = session;
    // Cut off from the host, this copy may be the only one that is still up to date.
    const keepCopy = role.kind === 'client' && role.stage === 'active' && role.connection !== 'connected';
    await this.finish({ reason: 'left', message: null, keepCopy });
  }

  continueWithout({ memberId }: Parameters<SessionService['continueWithout']>[0]): void {
    if (!this.client) throw new Error('The session has changed. Check it and try again.');
    this.client.continueWithout(memberId);
  }

  private finish(ending: SessionEnding): Promise<void> {
    const { session } = this;
    if (!session) return this.closing;
    if (ending.reason === 'ended-by-host') {
      for (const { id, beacon } of [...this.listings.values()]) if (beacon.sessionId === session.node.sessionId) this.forget(id, Infinity);
    }
    this.closingState = this.getState();
    this.phase = { kind: 'off' };
    this.lastEnd = { reason: ending.reason, message: ending.message };
    this.announcePresence();
    this.closing = this.dismantle(session, ending.keepCopy);
    return this.closing;
  }

  private async dismantle(session: ActiveSession, keepCopy: boolean): Promise<void> {
    const { node, role } = session;
    const opening = this.opening;
    session.stopBeacon();
    session.mirror?.stop();
    opening?.close();
    this.joiningHost = null;
    if (this.disposed && role.kind === 'host') role.close();
    else if (role.kind === 'host') await role.end();
    else await role.leave();
    if (role.kind === 'client') await role.settled();
    node.client.close();
    await node.server.close();
    if (session.project !== 'library') {
      try {
        await this.options.project.close({ keep: session.project === 'copy-of-record' || (session.project === 'copy' && keepCopy) });
      } catch (error) {
        console.error('[Session] The session project could not be closed:', error);
      }
    }
    this.closingState = null;
    await this.refreshKeptCopy();
    this.stateChanged();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.stopSweep();
    const { session } = this;
    this.phase = { kind: 'off' };
    this.asking?.close();
    if (session) this.closing = this.dismantle(session, session.role.kind === 'client' && session.role.connection !== 'connected');
    await this.entering;
    await this.closing;
    // Last, because the goodbye is sent through it.
    this.discovery.close();
  }

  // ─── Kept copies ────────────────────────────────────────────────────

  private async refreshKeptCopy(): Promise<void> {
    try {
      const [newest] = await this.options.project.keptCopies();
      this.keptCopy = newest ? { id: newest.id, name: newest.name } : null;
    } catch (error) {
      console.warn('[Session] Kept copies could not be listed:', error);
    }
    if (this.phase.kind === 'off') this.stateChanged();
  }

  async saveCopy(): Promise<boolean> {
    if (!this.keptCopy || !await this.options.project.saveCopy(this.keptCopy.id)) return false;
    await this.discardCopy();
    return true;
  }

  async discardCopy(): Promise<void> {
    if (!this.keptCopy) return;
    await this.options.project.discardCopy(this.keptCopy.id);
    await this.refreshKeptCopy();
  }

  // ─── Requests from this machine's operator ──────────────────────────

  private requireHost(): HostRole {
    if (!this.host) throw new Error('Only the host can do that.');
    return this.host;
  }

  invite({ personIds, roles }: Parameters<SessionService['invite']>[0]): void {
    const host = this.requireHost();
    const people = personIds.map((id) => {
      const person = this.people.get(id);
      if (!person) throw new Error('That person is no longer on this network.');
      const { name, sessionId, version } = person.presence;
      if (version !== SESSION_PROTOCOL_VERSION) throw new Error(`${name} runs a different version of LumaCast.`);
      if (sessionId) throw new Error(`${name} is in a session already.`);
      return { id, name };
    });
    host.invite(people, roles);
    this.announceInvites(this.session!);
  }

  cancelInvite({ personId }: Parameters<SessionService['cancelInvite']>[0]): void {
    this.requireHost().cancelInvite(personId);
  }

  declineInvite({ inviteId }: Parameters<SessionService['declineInvite']>[0]): void {
    const invite = this.invites.get(inviteId);
    if (!invite) return;
    this.invites.delete(inviteId);
    if (this.declined.size >= MAX_DECLINED) this.declined.delete(this.declined.values().next().value!);
    this.declined.add(invite.token);
    const listing = this.listings.get(invite.listingId);
    if (listing) this.sendDecline(listing.beacon.sessionId, invite.token);
    this.stateChanged();
  }

  answerJoin(input: Parameters<SessionService['answerJoin']>[0]): Promise<void> {
    return this.requireHost().answerJoin(input);
  }

  assignRole({ role, memberId }: Parameters<SessionService['assignRole']>[0]): void {
    this.requireHost().assignRole(role, memberId);
  }

  requestRole({ role }: Parameters<SessionService['requestRole']>[0]): void {
    this.session?.role.requestRole(role);
  }

  answerRole(input: Parameters<SessionService['answerRole']>[0]): void {
    this.requireHost().answerRole(input);
  }

  sendLive(intent: Parameters<SessionService['sendLive']>[0]): ReturnType<SessionService['sendLive']> {
    return this.session?.role.performLive(intent) ?? Promise.resolve({ ok: false, reason: 'This machine is not in a session.' });
  }

  sendStream(command: unknown): ReturnType<SessionService['sendStream']> {
    return this.session?.role.performStream(command) ?? Promise.resolve({ ok: false, reason: 'This machine is not in a session.' });
  }

  performed(input: Parameters<SessionService['performed']>[0]): void {
    this.host?.performed(input);
  }

  publishLive(state: SessionLiveState): void {
    this.host?.publishLive(state);
  }

  publishStream(state: unknown): void {
    this.host?.publishStream(state);
  }

  publishStreamFrame(frame: Parameters<SessionService['publishStreamFrame']>[0]): void {
    this.host?.publishStreamFrame(frame);
  }

  watchStream(watching: boolean): void {
    this.client?.watchStream(watching);
  }

  // ─── What the project side asks for ─────────────────────────────────

  write(operation: string, args: unknown[]): ReturnType<SessionService['write']> {
    return this.client?.write(operation, args) ?? Promise.reject(new Error('This machine is not following a session.'));
  }

  async uploadMedia(fileName: string, filePath: string): Promise<void> {
    const { client, session } = this;
    if (!client?.isConnected || !session?.node.roster) throw new Error(SESSION_REFUSALS.notConnected);
    const { node } = session;
    const [host] = peersOf(node, memberOf(session.node.roster, session.node.roster.hostId)!);
    if (await node.client.getMedia(host!, fileName, { method: 'HEAD', range: null, sentAt: sessionNow(node) })) return;
    await node.client.putMedia(host!, fileName, filePath, sessionNow(node));
  }

  async fetchMedia(fileName: string, request: Parameters<SessionService['fetchMedia']>[1]): Promise<Response | null> {
    const node = this.session?.node;
    if (!node?.roster || !MEDIA_FILE_NAME.test(fileName)) return null;
    const { hostId, members } = node.roster;
    const others = members
      .filter((member) => member.id !== node.identity.id && member.online)
      .sort((a, b) => Number(b.id === hostId) - Number(a.id === hostId));
    for (const member of others) {
      for (const peer of peersOf(node, member)) {
        try {
          const response = await node.client.getMedia(peer, fileName, { ...request, sentAt: sessionNow(node) });
          if (response) return response;
          break;
        } catch {
          // Unreachable there; it may have another address, and somebody else may have the file.
        }
      }
    }
    return null;
  }
}
