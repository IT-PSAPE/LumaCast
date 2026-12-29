import type net from 'node:net';
import type {
  SessionAccount,
  SessionActionResult,
  SessionAnswerJoinInput,
  SessionAnswerRoleInput,
  SessionAssignRoleInput,
  SessionCancelInviteInput,
  SessionContinueWithoutInput,
  SessionDeclineInviteInput,
  SessionEventPayloads,
  SessionInviteInput,
  SessionJoinInput,
  SessionLiveIntent,
  SessionLiveState,
  SessionPerformedInput,
  SessionRequestRoleInput,
  SessionSetNameInput,
  SessionStartInput,
  SessionState,
  SessionStreamFrame,
} from '@lumacast/protocol';
import type { SessionNetworkPort, SessionProjectPort } from './ports';

/** What the RPC handlers call. Inputs are already decoded. */
export interface SessionRpcTarget {
  getState(): SessionState;
  /** Sends again what is otherwise only sent when it changes, for a window that has just started listening. */
  replay(): void;
  discover(): SessionAccount;
  setName(input: SessionSetNameInput): void;
  start(input: SessionStartInput): Promise<void>;
  /** Resolves once the host has the request. */
  join(input: SessionJoinInput): Promise<void>;
  leave(): Promise<void>;
  continueWithout(input: SessionContinueWithoutInput): void;
  invite(input: SessionInviteInput): void;
  cancelInvite(input: SessionCancelInviteInput): void;
  declineInvite(input: SessionDeclineInviteInput): void;
  answerJoin(input: SessionAnswerJoinInput): Promise<void>;
  assignRole(input: SessionAssignRoleInput): void;
  requestRole(input: SessionRequestRoleInput): void;
  answerRole(input: SessionAnswerRoleInput): void;
  saveCopy(): Promise<boolean>;
  discardCopy(): Promise<void>;
  sendLive(intent: SessionLiveIntent): Promise<SessionActionResult>;
  sendStream(command: unknown): Promise<SessionActionResult>;
  performed(input: SessionPerformedInput): void;
  publishLive(state: SessionLiveState): void;
  publishStream(state: unknown): void;
  publishStreamFrame(frame: SessionStreamFrame): void;
  watchStream(watching: boolean): void;
}

export interface SessionService extends SessionRpcTarget, SessionNetworkPort {
  /** For app quit. Quitting as the host is not "End session": the next in line takes over. */
  dispose(): Promise<void>;
}

/** Datagrams to and from every LumaCast on the local network. */
export interface SessionDiscoveryTransport {
  listen(onMessage: (data: Uint8Array, address: string) => void): void;
  send(data: Uint8Array): void;
  close(): void;
}

export interface SessionClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface SessionTiming {
  beaconMs: number;
  listingExpiryMs: number;
  heartbeatMs: number;
  /** Silence after which the other side is considered gone. */
  lostMs: number;
  retryMs: number;
  dialTimeoutMs: number;
  performTimeoutMs: number;
  rosterAckMs: number;
  /** How long a request to join may wait for the host's answer. */
  joinAnswerMs: number;
  mirrorRetryMs: number;
}

export interface SessionServiceOptions {
  userDataPath: string;
  /** Not called while `createSessionService` is still running, so it may refer back to the service. */
  project: SessionProjectPort;
  /**
   * One callback for every `SESSION_EVENTS` payload, in the order the renderer must receive them.
   * `project` payloads are in wire form: mask their media sources before they reach the renderer.
   * Every session and every new epoch opens with a `project` reset, on the host too. Going back to
   * `off` sends none: this machine's own library is active again and has to be read afresh.
   */
  onEvent<K extends keyof SessionEventPayloads>(event: K, payload: SessionEventPayloads[K]): void;
  /** Joining is refused while this machine is streaming or recording. */
  isBroadcasting(): boolean | Promise<boolean>;

  /** The rest is for tests. */
  discovery?: SessionDiscoveryTransport;
  bindAddress?: string;
  /** Tried first; an ephemeral port is used when it is taken. */
  port?: number;
  /** Route test connections to the port actually bound, or zero once closed. */
  onPortChange?(port: number): void;
  localAddresses?(): string[];
  /** Opens every outgoing connection. */
  connect?(port: number, address: string): net.Socket;
  clock?: SessionClock;
  timing?: Partial<SessionTiming>;
  maxUploadBytes?: number;
}

export type CreateSessionService = (options: SessionServiceOptions) => SessionService;
