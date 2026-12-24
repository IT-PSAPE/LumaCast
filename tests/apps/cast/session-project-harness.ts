import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SlideElement } from '@lumacast/composition';
import type { SessionLiveState, SessionProjectChange, SessionTransportState } from '@lumacast/protocol';
import { onTestFinished, vi } from 'vitest';
import type { PersistenceHostCommand, PersistenceHostEvent } from '../../../apps/cast/main/persistence/persistence-protocol';
import type { SessionDatabase } from '../../../apps/cast/main/session/project/session-project';
import type { SessionNetworkPort, SessionPeer } from '../../../apps/cast/main/session/ports';
import type { WindowProjects } from '../../../apps/cast/main/session/project/window-projects';
import type { SessionServiceOptions } from '../../../apps/cast/main/session/service-contract';

export const EPOCH = 1;
const IDLE_TRANSPORT: SessionTransportState = {
  assetId: null, playing: false, loop: false, muted: false, volume: 1, positionSeconds: 0, sampledAtMs: 0,
};

export function liveState(fields: Partial<SessionLiveState> = {}): SessionLiveState {
  return {
    contentSeq: 0, slide: null, contentVisible: false, mediaAssetId: null, overlayMode: 'single', overlays: [], stageId: null, stageMessage: null,
    audio: { ...IDLE_TRANSPORT }, video: { ...IDLE_TRANSPORT }, timers: {}, activeSyncKind: null, scheduleSuspended: false, automationRuns: [], ...fields,
  };
}

export function elementInput(id: string, slideId: string, text?: string) {
  const { createdAt: _createdAt, updatedAt: _updatedAt, ...input } = textElement(id, slideId, text);
  return input;
}

export const overTheWire = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)) as T);
export const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

export function textElement(id: string, slideId: string, text = 'Hello'): SlideElement {
  return {
    id, slideId, type: 'text', x: 0, y: 0, width: 200, height: 80, rotation: 0, opacity: 1, zIndex: 1,
    layer: 'content', createdAt: '2026-01-01', updatedAt: '2026-01-01',
    payload: { text, fontFamily: 'Arial', fontSize: 18, color: '#000000', alignment: 'left' },
  };
}

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
export const pngBytes = (label: string) => Buffer.concat([PNG, Buffer.from(label)]);

/**
 * One computer: its own user data, its own copy of every module (the library folder is
 * module state), real SQLite behind the real persistence proxy, and the real media library.
 */
export async function machine(name: string) {
  vi.resetModules();
  const { CastRepository } = await import('@lumacast/persistence-sqlite');
  const { PersistenceHostDispatcher } = await import('../../../apps/cast/main/persistence/persistence-host-dispatcher');
  const { PersistenceServiceProxy } = await import('../../../apps/cast/main/persistence/persistence-service-proxy');
  const { MediaLibraryService } = await import('../../../apps/cast/main/media-library');
  const { MediaAdoption } = await import('../../../apps/cast/main/media-adoption');
  const { ProjectRouter } = await import('../../../apps/cast/main/session/project/project-router');
  const { SessionProject } = await import('../../../apps/cast/main/session/project/session-project');
  const security = await import('../../../apps/cast/main/security');

  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `cast-session-${name}-`)));
  const databases = new Set<SessionDatabase>();
  let failure: Error | null = null;

  function openDatabase(dbPath: string, onFatal?: (error: Error) => void): SessionDatabase {
    if (failure) throw failure;
    let emit: (event: PersistenceHostEvent) => void = () => {};
    const host = new PersistenceHostDispatcher({
      createRepository: (options, onProgress) => {
        const repository = new CastRepository({ ...options, onProgress });
        return { repository, close: () => repository.close() };
      },
      emit: (event) => emit(structuredClone(event)),
    });
    const database = new PersistenceServiceProxy({
      transport: {
        postMessage: (command: PersistenceHostCommand) => { void host.accept(structuredClone(command)); },
        onMessage: (listener) => { emit = listener; return () => {}; },
        onExit: () => () => {},
        kill: () => true,
      },
      repositoryOptions: { dbPath, userDataPath: root, documentsPath: root, seed: false },
      onFatal,
    });
    databases.add(database);
    return database;
  }

  const library = openDatabase(path.join(root, 'lumacast.sqlite'));
  const mediaLibrary = new MediaLibraryService(root);
  const router = new ProjectRouter(library);
  const repo = mediaLibrary.coordinateRepository(router.repository);
  const derivatives = {
    pause: vi.fn(async () => {}), resume: vi.fn(), scheduleBatch: vi.fn(), invalidateMany: vi.fn(),
    unfinished: vi.fn(async (assets: ReadonlyArray<{ id: string }>) => assets.map((asset) => asset.id)),
  };
  const adoption = new MediaAdoption({
    mediaLibrary, mediaDerivatives: derivatives, repo, onProgress: () => {}, isWindowGone: () => false,
  });
  const network = {
    write: vi.fn<SessionNetworkPort['write']>(async () => { throw new Error('no host'); }),
    uploadMedia: vi.fn<SessionNetworkPort['uploadMedia']>(async () => {}),
    fetchMedia: vi.fn<SessionNetworkPort['fetchMedia']>(async () => null),
  };
  const chooseBackupPath = vi.fn<(suggested: string) => Promise<string | null>>(async () => null);
  const onCopyLost = vi.fn();
  /** Whether the operator is told of a session: then its project closes first, and the library opens with the news. */
  const session = { shown: false };
  const project = new SessionProject({
    router, userDataPath: root, mediaLibrary, mediaDerivatives: derivatives, adoption, network, openDatabase,
    isShown: () => session.shown, sessionName: () => 'Sunday', onCopyLost, chooseBackupPath,
  });

  onTestFinished(async () => {
    await adoption.stop();
    await Promise.all([...databases].map((database) => database.destroy()));
    fs.rmSync(root, { recursive: true, force: true });
  });

  return {
    root, library, repo, router, mediaLibrary, adoption, derivatives, network, project, session, chooseBackupPath, onCopyLost, openDatabase, security,
    sessionFolders: () => (fs.existsSync(path.join(root, 'sessions')) ? fs.readdirSync(path.join(root, 'sessions')) : []),
    openDatabaseFails(): void { failure = new Error('no room'); },
    /** A file on this computer's disk, outside the library. */
    file(fileName: string, bytes: string | Buffer): string {
      const target = path.join(root, fileName);
      fs.writeFileSync(target, bytes);
      return target;
    },
    /** A file already in this computer's library. */
    libraryFile(bytes: Buffer, extension = 'png'): { fileName: string; src: string } {
      const fileName = `${sha256(bytes)}.${extension}`;
      fs.mkdirSync(path.join(root, 'media'), { recursive: true });
      fs.writeFileSync(path.join(root, 'media', fileName), bytes);
      return { fileName, src: `cast-media://library/${fileName}` };
    },
  };
}

export type Machine = Awaited<ReturnType<typeof machine>>;

/** Everything between the two crosses as JSON, in order, the way the network side does it. */
export async function join(host: Machine, client: Machine, peer: SessionPeer = { memberId: 'client', ownsShow: false }) {
  const changes: SessionProjectChange[] = [];
  let delivery: Promise<void> = Promise.resolve();
  let connected = true;
  const gate = { hold: Promise.resolve() as Promise<void> };
  await host.project.beginHosting('session', EPOCH);
  const { snapshot, ...position } = await host.project.exportSnapshot();
  await client.project.openCopy('session', position, overTheWire(snapshot));
  host.project.onChange((change) => {
    const sent = overTheWire(change);
    changes.push(sent);
    if (!connected) return;
    delivery = delivery.then(async () => {
      await gate.hold;
      await client.project.applyChange(sent);
    });
  });
  client.network.write.mockImplementation(async (operation, args) => (
    overTheWire(await host.project.executeForPeer(operation, overTheWire(args), peer))
  ));
  client.network.uploadMedia.mockImplementation((fileName, filePath) => (
    host.project.receiveMedia(fileName, fs.createReadStream(filePath), 1_000_000)
  ));
  return {
    changes, gate, peer,
    settle: () => delivery,
    disconnect: () => { connected = false; },
  };
}

/** A window with the preload's one answer in it. Nothing reaches the page until it is told to `hear` it. */
class TestWindow extends EventEmitter {
  readonly sent: unknown[][] = [];
  readonly answers: unknown[] = [];
  readonly #unheard: unknown[][] = [];
  destroyed = false;
  readonly webContents = Object.assign(this as EventEmitter, {
    send: (...message: unknown[]) => { this.sent.push(message); this.#unheard.push(message); },
  }) as never;

  constructor(private readonly windows: () => WindowProjects, private readonly repo: Machine['repo']) { super(); }

  isDestroyed(): boolean { return this.destroyed; }

  hear(count = this.#unheard.length): void {
    for (const [, , change] of this.#unheard.splice(0, count)) if (change !== undefined) this.answer(change);
  }

  answer(change: unknown): void {
    this.answers.push(change);
    this.windows().answer(this.webContents, change);
  }

  /** One of the page's requests, as `registerRpcHandlers` runs it. */
  call<K extends keyof Machine['repo']>(operation: K, ...args: Parameters<Machine['repo'][K]>): Promise<Awaited<ReturnType<Machine['repo'][K]>>> {
    return this.ask(operation, () => (this.repo[operation] as (...values: unknown[]) => Promise<never>)(...args));
  }

  async ask<T>(operation: string, work: () => Promise<T>): Promise<T> {
    return this.windows().run(this.webContents, operation, work);
  }

  /** The page goes, and with it everything it had not heard yet. */
  lose(event: string): void {
    this.#unheard.length = 0;
    this.emit(event);
  }

  another(): TestWindow {
    return new TestWindow(this.windows, this.repo);
  }
}

/** One computer with the project side wired to its main window, and the network side left to the test. */
export async function wired() {
  const here = await machine('wired');
  let options: SessionServiceOptions | null = null;
  const service = { ...here.network, dispose: vi.fn(async () => {}), leave: vi.fn(async () => {}) };
  vi.doMock('../../../apps/cast/main/session/service', () => ({
    createSessionService: (given: SessionServiceOptions) => { options = given; return service; },
  }));
  onTestFinished(() => { vi.doUnmock('../../../apps/cast/main/session/service'); });
  const { startSessions } = await import('../../../apps/cast/main/session/project/start-sessions');
  const { WindowProjects: Windows } = await import('../../../apps/cast/main/session/project/window-projects');
  const window = new TestWindow(() => windows, here.repo);
  const open: { window: TestWindow | null } = { window };
  const windows: WindowProjects = new Windows(here.router, () => open.window);
  const onFollowHost = vi.fn(() => { window.sent.push(['follow']); });
  const sessions = startSessions({
    userDataPath: here.root, router: here.router, windows, adoption: here.adoption, openDatabase: here.openDatabase,
    isBroadcasting: () => false, onFollowHost,
    context: {
      mediaLibrary: here.mediaLibrary, mediaDerivatives: { ...here.derivatives, attachToResult: (result: unknown) => result },
      getMainWindow: () => open.window,
      sanitizeSuggestedFileBaseName: (name: string) => name, ensureFileExtension: (name: string) => name,
    } as never,
  });
  const { project, onEvent } = options! as SessionServiceOptions;
  return { here, sessions, service, project, onEvent, window, closeWindow: () => { open.window = null; }, log: window.sent, onFollowHost };
}
