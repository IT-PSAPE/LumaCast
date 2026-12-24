import fs from 'node:fs';
import type { Id } from '@lumacast/kernel';
import type { AppSnapshot, SessionLiveState, SessionProjectChange, SnapshotPatch } from '@lumacast/protocol';
import type { MediaDerivativePatchReconcilePlan } from '../../ipc/media-reconcile';
import type { MediaAdoption } from '../../media-adoption';
import type { MediaDerivativeService } from '../../media-derivatives';
import type { MediaLibraryService } from '../../media-library';
import { buildMediaLibraryReference, mediaLibraryFileName } from '../../media-source-path';
import type { PersistenceServiceLike } from '../../persistence/persistence-protocol';
import type {
  SessionNetworkPort, SessionPeer, SessionProjectPort, SessionProjectPosition, SessionWriteResult,
} from '../ports';
import { FollowedProject, checkSnapshot } from './followed-project';
import { ALREADY_OPEN, HostedProject, type LiveGuard } from './hosted-project';
import { assertPeerFiles, decodePeerWrite } from './peer-writes';
import type { ProjectRouter } from './project-router';
import { SessionCopies } from './session-copies';
import { libraryReferences } from './wire-sources';

const DRAIN_TIMEOUT_MS = 3_000;
const NO_GUARD: LiveGuard = { live: null, selfOwnsShow: true };

export interface SessionDatabase extends PersistenceServiceLike {
  whenIdle(timeoutMs: number): Promise<void>;
  destroy(timeoutMs?: number): Promise<void>;
}

export interface SessionProjectOptions {
  router: ProjectRouter;
  userDataPath: string;
  mediaLibrary: MediaLibraryService;
  mediaDerivatives: Pick<MediaDerivativeService, 'pause' | 'resume' | 'scheduleBatch' | 'unfinished' | 'invalidateMany'>;
  adoption: Pick<MediaAdoption, 'start' | 'finish' | 'stop'>;
  network: SessionNetworkPort;
  /** Opens a session copy. `onFatal` means its database stopped answering. */
  openDatabase(databasePath: string, onFatal: (error: Error) => void): SessionDatabase;
  /** What a kept copy is called. */
  sessionName(): string;
  /** The copy's database failed. The session cannot go on here, but the app can. */
  onCopyLost(error: Error): void;
  /** The operator still sees a session. `openLibrary` follows as soon as they are told it is over. */
  isShown(): boolean;
  /** Asks where to save a kept copy. Null when the operator cancels. */
  chooseBackupPath(suggestedName: string): Promise<string | null>;
}

interface OpenCopy {
  id: string;
  sessionId: string;
  database: SessionDatabase;
  /** This copy became the project of record, so it outlives the session. */
  isRecord: boolean;
  files: Set<string>;
}

function libraryFilesIn(operation: 'applyPatch' | 'restoreFromSnapshot', value: SnapshotPatch | AppSnapshot): string[] {
  return [...libraryReferences(operation, [value])].map((source) => mediaLibraryFileName(source)!);
}

/** This machine's side of a shared project: which database is open, what changed in it, and its files. */
export class SessionProject implements SessionProjectPort {
  readonly #options: SessionProjectOptions;
  readonly #copies: SessionCopies;
  readonly #ready: Promise<void>;
  readonly #listeners = new Set<(change: SessionProjectChange) => void>();
  /** Opening, promoting and closing never overlap. */
  #transitions: Promise<unknown> = Promise.resolve();
  #hosted: HostedProject | null = null;
  /** The session this machine's own library was last hosted in. */
  #hostedSession: string | null = null;
  #followed: FollowedProject | null = null;
  #copy: OpenCopy | null = null;
  #arrived = new Set<string>();
  #scheduling = false;
  /** The session's project has been put away, and the library is not open yet. */
  #closed = false;
  #disposed = false;

  constructor(options: SessionProjectOptions) {
    this.#options = options;
    this.#copies = new SessionCopies(options.userDataPath);
    this.#ready = this.#copies.sweep().catch((error: unknown) => {
      console.error('[Session] Left-over project copies could not be removed:', error);
    });
    options.mediaLibrary.claimFiles({
      reclaimBlockedBy: () => (options.router.isLibrary ? null : 'Leave the session before freeing up space.'),
      claimedFiles: async () => (await this.#copies.list()).flatMap((copy) => copy.files),
    });
  }

  // ─── Host ───────────────────────────────────────────────────────────

  beginHosting(sessionId: string, epoch: number): Promise<void> {
    return this.#transition(async () => {
      const { router, adoption } = this.#options;
      // It gave way to another host, and that one was lost before its copy got here.
      if (this.#hosted && !this.#copy && this.#hostedSession === sessionId) {
        this.#hosted.hostAgain(epoch);
        return;
      }
      if (!router.isLibrary) throw new Error(ALREADY_OPEN);
      // A file still at its original path would reach everyone else as missing.
      await adoption.finish();
      // Waits for writes already under way, so none of them lands between two numbers.
      await this.#options.mediaLibrary.exclusively(async () => {
        this.#host(new HostedProject(router.library, epoch, 0, this.#emit));
        this.#hostedSession = sessionId;
      });
    });
  }

  async exportSnapshot(): Promise<SessionProjectPosition & { snapshot: AppSnapshot }> {
    return this.#requireHosted().exportSnapshot();
  }

  async executeForPeer(operation: string, args: unknown[], peer: SessionPeer): Promise<SessionWriteResult> {
    const hosted = this.#requireHosted();
    const { epoch } = hosted;
    const { mediaLibrary, mediaDerivatives, router } = this.#options;
    const decoded = decodePeerWrite(operation, hosted.sources.argumentsFromWire(operation, args));
    return mediaLibrary.withRepository(router.repository, async () => {
      if (this.#hosted !== hosted || hosted.epoch !== epoch) throw new Error('The session has ended.');
      await assertPeerFiles(decoded.operation, decoded.args, hosted.base);
      const { seq, result } = await hosted.write(decoded.operation, decoded.args, peer.ownsShow);

      const patch = (result as { patch?: SnapshotPatch } | null)?.patch ?? result as SnapshotPatch | null;
      mediaDerivatives.invalidateMany(patch?.deletes?.mediaAssets ?? []);
      mediaDerivatives.scheduleBatch((patch?.upserts?.mediaAssets ?? []).map((asset) => asset.id));

      // The other machine has the whole project already.
      const { snapshot: _snapshot, ...answer } = (result ?? {}) as Record<string, unknown>;
      return { seq, result: result ? hosted.sources.toWire(answer) : null };
    });
  }

  onChange(listener: (change: SessionProjectChange) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  setLiveGuard(guard: LiveGuard): void {
    if (this.#hosted) this.#hosted.guard = guard;
  }

  /** A change as this machine's own renderer may see it: with its own files, still unmasked. */
  localize(change: SessionProjectChange): SessionProjectChange {
    return this.#hosted ? this.#hosted.sources.fromWire(change) : change;
  }

  // ─── Client ─────────────────────────────────────────────────────────

  openCopy(sessionId: string, position: SessionProjectPosition, snapshot: AppSnapshot): Promise<void> {
    return this.#transition(async () => {
      const checked = checkSnapshot(snapshot);
      if (this.#followed && this.#copy?.sessionId === sessionId) await this.#followed.replace(position, checked);
      else await this.#openNewCopy(sessionId, position, checked);
      this.#options.mediaDerivatives.scheduleBatch(await this.#options.mediaDerivatives.unfinished(checked.mediaAssets));
    });
  }

  async applyChange(change: SessionProjectChange): Promise<void> {
    if (!this.#followed) throw new Error('This machine has no session copy open.');
    await this.#followed.applyChange(change);
  }

  async promote(epoch: number): Promise<void> {
    // Writes still waiting for the old host would keep the repository busy for good.
    this.#followed?.release();
    return this.#transition(async () => {
      const followed = this.#followed;
      const copy = this.#copy;
      // As in `beginHosting`: the copy it hosted before is still open.
      if (this.#hosted && copy) {
        this.#hosted.hostAgain(epoch);
        return;
      }
      if (!followed || !copy) throw new Error('This machine has no session copy to host.');
      await followed.settled();
      copy.isRecord = true;
      copy.files = new Set(libraryFilesIn('restoreFromSnapshot', await copy.database.getSnapshot()));
      await this.#keep(copy);
      // Nothing to wait for here: what was under way has been refused, and an import that is still
      // copying commits to the same database afterwards, with a number.
      this.#host(new HostedProject(copy.database, epoch, followed.position.seq, this.#emit));
      this.#followed = null;
    });
  }

  /** Closes the session's project. No project is open from here until `openLibrary`, or until the next copy. */
  async close({ keep }: { keep: boolean }): Promise<void> {
    this.#followed?.release();
    return this.#transition(async () => {
      const { router, isShown } = this.#options;
      if (router.isLibrary) return;
      try {
        if (router.isOpen) await this.#closeProject(keep);
      } finally {
        // Once detached, a failure putting away the copy must not strand library readers.
        this.#closed = !router.isOpen;
        if (!isShown()) this.openLibrary();
      }
    });
  }

  /** Call right before the operator is told that the session is over, so nothing they did in it can reach their library. */
  openLibrary(): void {
    if (!this.#closed || this.#disposed) return;
    this.#closed = false;
    this.#options.router.activate(null);
    this.#options.mediaDerivatives.resume();
    this.#options.adoption.start();
  }

  // ─── Kept copies ────────────────────────────────────────────────────

  async keptCopies(): Promise<{ id: string; name: string }[]> {
    const copies = await this.#copies.list();
    return copies.filter(({ id }) => id !== this.#copy?.id).map(({ id, name }) => ({ id, name }));
  }

  async saveCopy(id: string): Promise<boolean> {
    const copy = await this.#keptCopy(id);
    const target = await this.#options.chooseBackupPath(copy.name);
    if (!target) return false;
    const database = this.#options.openDatabase(this.#copies.databasePath(id), () => {});
    try {
      await fs.promises.writeFile(target, JSON.stringify(await database.exportProjectBackup()), 'utf8');
    } finally {
      await database.destroy();
    }
    return true;
  }

  async discardCopy(id: string): Promise<void> {
    await this.#keptCopy(id);
    await this.#copies.remove(id);
  }

  // ─── Media ──────────────────────────────────────────────────────────

  /**
   * Asked after every edit and take in the session, so it first looks at the files the copy is known to
   * have named. Reading a large project takes long enough to hold up the next edit, and is only needed
   * when one of those is not here: the project may have stopped using it, and what is live goes first.
   */
  async missingMedia(live: SessionLiveState | null): Promise<string[]> {
    const named = this.#followed?.namedFiles() ?? (this.#copy?.isRecord ? this.#copy.files : null);
    if (named && (await this.#notHere(named)).length === 0) return [];
    const snapshot = await this.#options.router.base.getSnapshot();
    return this.#notHere(new Set([...(live ? liveFiles(snapshot, live) : []), ...libraryFilesIn('restoreFromSnapshot', snapshot)]));
  }

  async #notHere(fileNames: Iterable<string>): Promise<string[]> {
    const missing: string[] = [];
    for (const fileName of fileNames) {
      if (!(await this.libraryFile(fileName))) missing.push(fileName);
    }
    return missing;
  }

  libraryFile(fileName: string): Promise<string | null> {
    return this.#options.mediaLibrary.file(fileName);
  }

  async receiveMedia(fileName: string, body: AsyncIterable<Uint8Array>, limitBytes: number): Promise<void> {
    await this.#options.mediaLibrary.receive(fileName, body, limitBytes);
    this.#arrived.add(fileName);
    void this.#scheduleArrivals();
  }

  /** For app quit, before the library itself is drained. */
  async dispose(): Promise<void> {
    this.#disposed = true;
    void this.#options.adoption.stop();
    await this.close({ keep: false });
    await this.#ready;
  }

  // ─── Internals ──────────────────────────────────────────────────────

  readonly #emit = (change: SessionProjectChange): void => {
    this.#noteFiles(change);
    for (const listener of this.#listeners) {
      try {
        listener(change);
      } catch (error) {
        // The write is committed; whoever listens cannot undo that.
        console.error('[Session] A project change could not be passed on:', error);
      }
    }
  };

  #transition<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#transitions.then(work);
    this.#transitions = run.catch(() => {});
    return run;
  }

  #requireHosted(): HostedProject {
    if (!this.#hosted) throw new Error('This machine is not hosting a session.');
    return this.#hosted;
  }

  async #keptCopy(id: string): Promise<{ id: string; name: string }> {
    const copy = (await this.keptCopies()).find((candidate) => candidate.id === id);
    if (!copy) throw new Error('This copy does not exist.');
    return copy;
  }

  #host(hosted: HostedProject): void {
    hosted.guard = NO_GUARD;
    this.#options.router.activate(hosted);
    this.#hosted = hosted;
  }

  async #openNewCopy(sessionId: string, position: SessionProjectPosition, snapshot: AppSnapshot): Promise<void> {
    const { router, adoption, mediaDerivatives, mediaLibrary, network } = this.#options;
    await this.#ready;
    if (router.isOpen && !router.isLibrary) await this.#closeProject(false);
    // Anything that fails from here on leaves no project open, unless it was the library.
    this.#closed = !router.isOpen;
    const id = await this.#copies.create(sessionId);
    const database = this.#options.openDatabase(this.#copies.databasePath(id), (error) => {
      if (this.#copy?.database === database) this.#options.onCopyLost(error);
    });
    try {
      await database.restoreFromSnapshot(snapshot);
      await adoption.stop();
      await mediaDerivatives.pause();
      const followed = new FollowedProject({
        base: database, position, snapshot, network,
        libraryFile: (fileName) => this.libraryFile(fileName),
        onMediaChanged: (plan) => this.#mediaChanged(plan),
      });
      await mediaLibrary.exclusively(async () => {
        router.activate(followed);
        this.#followed = followed;
        this.#copy = { id, sessionId, database, isRecord: false, files: new Set() };
        this.#closed = false;
      });
    } catch (error) {
      await database.destroy();
      await this.#copies.remove(id);
      if (router.isLibrary) adoption.start();
      throw error;
    } finally {
      if (router.isOpen) mediaDerivatives.resume();
    }
  }

  async #closeProject(keep: boolean): Promise<void> {
    const { router, mediaDerivatives, mediaLibrary } = this.#options;
    const copy = this.#copy;
    await mediaDerivatives.pause();
    await this.#followed?.settled();
    await mediaLibrary.exclusively(async () => {
      router.close();
      this.#hosted = null;
      this.#followed = null;
      this.#copy = null;
    });
    if (copy) await this.#putAway(copy, keep);
  }

  async #putAway(copy: OpenCopy, keep: boolean): Promise<void> {
    const { router, mediaDerivatives } = this.#options;
    try {
      const snapshot = await copy.database.getSnapshot();
      copy.files = new Set(libraryFilesIn('restoreFromSnapshot', snapshot));
      const ownIds = new Set((await router.library.getMediaAssets()).map((asset) => asset.id));
      mediaDerivatives.invalidateMany(snapshot.mediaAssets.map((asset) => asset.id).filter((id) => !ownIds.has(id)));
    } catch (error) {
      console.error('[Session] The session copy could not be read while closing:', error);
    }
    await copy.database.whenIdle(DRAIN_TIMEOUT_MS);
    await copy.database.destroy();
    // A copy the show ran on is never thrown away without asking.
    if (keep || copy.isRecord) await this.#keep(copy);
    else await this.#copies.remove(copy.id);
  }

  #keep(copy: OpenCopy): Promise<void> {
    return this.#copies.keep({ id: copy.id, name: this.#options.sessionName(), savedAt: Date.now(), files: [...copy.files] });
  }

  /** Keeps the record of a hosted copy up to date, so a crash does not cost it its files. */
  #noteFiles(change: SessionProjectChange): void {
    const copy = this.#copy;
    if (!copy?.isRecord) return;
    const files = change.kind === 'patch' ? libraryFilesIn('applyPatch', change.patch) : libraryFilesIn('restoreFromSnapshot', change.snapshot);
    const added = files.filter((fileName) => !copy.files.has(fileName));
    if (added.length === 0) return;
    for (const fileName of added) copy.files.add(fileName);
    void this.#transition(async () => {
      if (this.#copy === copy) await this.#keep(copy);
    }).catch((error: unknown) => console.error('[Session] The copy record could not be saved:', error));
  }

  #mediaChanged({ invalidateIds, scheduleIds }: MediaDerivativePatchReconcilePlan): void {
    this.#options.mediaDerivatives.invalidateMany(invalidateIds);
    this.#options.mediaDerivatives.scheduleBatch(scheduleIds);
  }

  /** One look at the media list covers every file that arrived while the last one was running. */
  async #scheduleArrivals(): Promise<void> {
    if (this.#scheduling) return;
    this.#scheduling = true;
    try {
      while (this.#arrived.size > 0) {
        const sources = new Set([...this.#arrived].map(buildMediaLibraryReference));
        this.#arrived.clear();
        const assets = await this.#options.router.base.getMediaAssets();
        const ids: Id[] = assets.filter((asset) => sources.has(asset.src)).map((asset) => asset.id);
        this.#options.mediaDerivatives.scheduleBatch(ids);
      }
    } catch (error) {
      console.error('[Session] Thumbnails for copied files could not be scheduled:', error);
    } finally {
      this.#scheduling = false;
    }
  }
}

/** Files on screen first, then files that are armed. */
function liveFiles(snapshot: AppSnapshot, live: SessionLiveState): string[] {
  const { slide } = live;
  const overlayIds = new Set(live.overlays.map((entry) => entry.overlayId));
  const asset = (id: Id | null) => snapshot.mediaAssets.filter((row) => row.id === id);
  const shown = {
    slides: snapshot.slides.filter((row) => row.id === slide?.slideId),
    slideElements: snapshot.slideElements.filter((row) => row.slideId === slide?.slideId),
    mediaAssets: asset(live.mediaAssetId),
    overlays: snapshot.overlays.filter((row) => overlayIds.has(row.id)),
    stages: snapshot.stages.filter((row) => row.id === live.stageId),
  };
  const transports = [live.video, live.audio].sort((left, right) => Number(right.playing) - Number(left.playing));
  const armed = { mediaAssets: transports.flatMap((transport) => asset(transport.assetId)) };
  return [shown, armed].flatMap((upserts) => libraryFilesIn('applyPatch', { version: 0, upserts, deletes: {} }));
}
