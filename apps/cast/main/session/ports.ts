// The seam between the session's network half and its project half. The network
// side decides who may do what and when; the project side owns the database,
// the change order and the media library. Neither reaches past this file.
import type { AppSnapshot, SessionLiveState, SessionProjectChange } from '@lumacast/protocol';

export interface SessionWriteResult {
  /** The change this write committed, or null when it changed nothing. */
  seq: number | null;
  /** The operation's own result, with sources in wire form. */
  result: unknown;
}

/** Who is asking. Edits that would change what is live need the Show role. */
export interface SessionPeer {
  memberId: string;
  ownsShow: boolean;
}

export interface SessionProjectPosition {
  epoch: number;
  seq: number;
}

/** Everything here uses wire form: library references or opaque tokens, never local paths. */
export interface SessionProjectPort {
  /** Host: finish media adoption, then start numbering committed changes from this machine's own library. */
  beginHosting(sessionId: string, epoch: number): Promise<void>;
  /** Host: a snapshot and the exact position it represents. */
  exportSnapshot(): Promise<SessionProjectPosition & { snapshot: AppSnapshot }>;
  /** Host: decode, refuse what a peer may not do, run it, and record what was committed. */
  executeForPeer(operation: string, args: unknown[], peer: SessionPeer): Promise<SessionWriteResult>;
  /** Host: every committed change in order, whoever made it. */
  onChange(listener: (change: SessionProjectChange) => void): () => void;
  /** Host: rows that are live now, refused for deletion by anyone who does not own the Show role. */
  setLiveGuard(guard: { live: SessionLiveState | null; selfOwnsShow: boolean }): void;

  /** Client: open (or replace) the session copy and switch this machine to it. */
  openCopy(sessionId: string, position: SessionProjectPosition, snapshot: AppSnapshot): Promise<void>;
  /** Client: apply the next change. Rejects on a gap; the network side then resyncs. */
  applyChange(change: SessionProjectChange): Promise<void>;
  /** Client becoming host: the copy is now the project of record. */
  promote(epoch: number): Promise<void>;
  /** Back to this machine's own library. `keep` leaves the copy on disk for `saveCopy`. */
  close(options: { keep: boolean }): Promise<void>;
  /** Copies kept from earlier sessions, newest first. */
  keptCopies(): Promise<{ id: string; name: string }[]>;
  /** Writes a kept copy as a project backup. False when the operator cancelled. */
  saveCopy(id: string): Promise<boolean>;
  discardCopy(id: string): Promise<void>;

  /** Library files this machine's project uses, most urgent (live, then armed) first. */
  missingMedia(live: SessionLiveState | null): Promise<string[]>;
  /** Absolute path for a validated `<sha256>.<ext>` name, or null when absent. */
  libraryFile(fileName: string): Promise<string | null>;
  /** Stream a file into the library; verifies the hash before it becomes visible. */
  receiveMedia(fileName: string, body: AsyncIterable<Uint8Array>, limitBytes: number): Promise<void>;
}

/** What the project side asks of the network. Arguments and results travel as JSON, so they cannot hold bytes. */
export interface SessionNetworkPort {
  /** Client: run a write on the host. Resolves after its change has been applied here; rejects if the host is lost. */
  write(operation: string, args: unknown[]): Promise<SessionWriteResult>;
  /** Client: make sure the host has this library file before a write refers to it. */
  uploadMedia(fileName: string, filePath: string): Promise<void>;
  /** Fetch a library file from the host, or from another member after a takeover. Null when nobody has it. */
  fetchMedia(fileName: string, request: { method: 'GET' | 'HEAD'; range: string | null }): Promise<Response | null>;
}
