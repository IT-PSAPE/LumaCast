// @vitest-environment node
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RenderPool } from '../../../../packages/photo-imaging/src/pool';
import { neutralRecipe, type ImageInfo } from '../../../../packages/photo-model/src/model';
import type { RenderWorkerRequest } from '../../../../packages/photo-imaging/src/worker-protocol';

describe('RenderPool', () => {
  it('workers return decodable buffers under concurrent load and reject after shutdown', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lumaflux-pool-'));
    const file = path.join(dir, 'p.png');
    await sharp({
      create: { width: 16, height: 8, channels: 3, background: 'blue' },
    })
      .png()
      .toFile(file);
    const pool = new RenderPool();
    try {
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          pool.render(file, neutralRecipe(), { format: 'png' }),
        ),
      );
      for (const result of results) {
        expect(Buffer.isBuffer(result)).toBe(true);
        expect((await sharp(result).metadata()).width).toBe(16);
      }
    } finally {
      await pool.close();
    }
    await expect(pool.render(file, neutralRecipe())).rejects.toThrow(/closed/);
  }, 15_000);
});

type SpawnedWorker = {
  entry: URL | string;
  execArgv: string[];
  terminated: boolean;
};

/**
 * Loads a fresh copy of the pool module with `existsSync` and `Worker` stubbed,
 * so the entry-selection and loader decisions can be asserted without spawning
 * a real thread. `present` decides which worker files exist next to the module.
 */
async function loadPool(
  present: (candidate: string) => boolean,
): Promise<{
  RenderPool: typeof RenderPool;
  spawned: SpawnedWorker[];
}> {
  const spawned: SpawnedWorker[] = [];
  class FakeWorker {
    private readonly record: SpawnedWorker;
    constructor(entry: URL | string, options?: { execArgv?: string[] }) {
      this.record = { entry, execArgv: options?.execArgv ?? [], terminated: false };
      spawned.push(this.record);
    }
    on() {
      return this;
    }
    postMessage() {}
    async terminate() {
      this.record.terminated = true;
      return 0;
    }
  }
  vi.resetModules();
  vi.doMock('node:fs', () => ({
    existsSync: (candidate: string) => present(String(candidate)),
  }));
  vi.doMock('node:worker_threads', () => ({ Worker: FakeWorker }));
  const module = await import('../../../../packages/photo-imaging/src/pool');
  return { RenderPool: module.RenderPool, spawned };
}

const isCompiledWorker = (candidate: string) => candidate.endsWith('worker.js');
const isSourceWorker = (candidate: string) => candidate.endsWith('worker.ts');
const nothingExists = () => false;

const entryPath = (entry: URL | string) =>
  typeof entry === 'string' ? entry : entry.pathname;

describe('RenderPool worker entry selection', () => {
  afterEach(() => {
    vi.doUnmock('node:fs');
    vi.doUnmock('node:worker_threads');
    vi.resetModules();
  });

  it('uses the compiled worker with no source loader when worker.js exists', async () => {
    const { RenderPool: Pool, spawned } = await loadPool(isCompiledWorker);
    const pool = new Pool(1);
    await pool.close();

    expect(spawned).toHaveLength(1);
    expect(entryPath(spawned[0]!.entry)).toMatch(/worker\.js$/);
    expect(spawned[0]!.execArgv).toEqual([]);
  });

  it('falls back to the package source worker through tsx when only worker.ts exists', async () => {
    const { RenderPool: Pool, spawned } = await loadPool(isSourceWorker);
    const pool = new Pool(1);
    await pool.close();

    expect(entryPath(spawned[0]!.entry)).toMatch(/worker\.ts$/);
    expect(spawned[0]!.execArgv).toEqual(['--require', 'tsx/cjs']);
  });

  it('fails at construction with an actionable error when a bundle carries no worker', async () => {
    // A bundled build has neither worker.js nor worker.ts beside the module, so
    // silently falling back to a missing source file would surface later as an
    // opaque worker exit per render.
    const { RenderPool: Pool, spawned } = await loadPool(nothingExists);

    expect(() => new Pool(1)).toThrow(/Image worker not found/);
    expect(() => new Pool(1)).toThrow(/renderWorkerEntry/);
    expect(spawned).toEqual([]);
  });

  it('loads an explicit .ts entry through tsx, exactly like the default source path', async () => {
    const { RenderPool: Pool, spawned } = await loadPool(nothingExists);
    const entry = path.join(tmpdir(), 'explicit-worker.ts');
    const pool = new Pool(1, entry);
    await pool.close();

    expect(spawned[0]!.entry).toBe(entry);
    expect(spawned[0]!.execArgv).toEqual(['--require', 'tsx/cjs']);
  });

  it('runs an explicit emitted .js entry with no source loader', async () => {
    const { RenderPool: Pool, spawned } = await loadPool(nothingExists);
    const entry = path.join(tmpdir(), 'imaging', 'render-worker.js');
    const pool = new Pool(1, entry);
    await pool.close();

    expect(spawned[0]!.entry).toBe(entry);
    expect(spawned[0]!.execArgv).toEqual([]);
  });

  it('accepts an explicit entry as a URL as well as a path string', async () => {
    const { RenderPool: Pool, spawned } = await loadPool(nothingExists);
    const entry = pathToFileURL(
      path.join(tmpdir(), 'imaging', 'render-worker.js'),
    );
    const pool = new Pool(1, entry);
    await pool.close();

    expect(entryPath(spawned[0]!.entry)).toMatch(/render-worker\.js$/);
    expect(spawned[0]!.execArgv).toEqual([]);
  });

  it('caps concurrency and terminates every worker on close', async () => {
    const { RenderPool: Pool, spawned } = await loadPool(isSourceWorker);
    const pool = new Pool(3);
    await pool.close();

    expect(spawned).toHaveLength(2);
    for (const worker of spawned) expect(worker.terminated).toBe(true);
  });
});

type Handler = (...args: never[]) => void;
class ScriptedWorker {
  handlers = new Map<string, Handler>();
  posted: RenderWorkerRequest[] = [];
  terminated = false;
  on(event: string, handler: Handler) {
    this.handlers.set(event, handler);
    return this;
  }
  postMessage(message: RenderWorkerRequest) {
    this.posted.push(message);
  }
  async terminate() {
    this.terminated = true;
    return 0;
  }
  emit(event: string, ...args: unknown[]) {
    (this.handlers.get(event) as (...a: unknown[]) => void)?.(...args);
  }
  reply(buf: number[]) {
    const request = this.posted.at(-1)!;
    this.emit('message', {
      id: request.id,
      type: 'rendered',
      buf: new Uint8Array(buf),
    });
  }
  replyInspect(info: ImageInfo) {
    const request = this.posted.at(-1)!;
    this.emit('message', { id: request.id, type: 'inspected', info });
  }
}

function fakePool(options: { maxCrashes?: number; jobTimeoutMs?: number } = {}) {
  const workers: ScriptedWorker[] = [];
  const pool = new RenderPool(2, 'worker.js', {
    createWorker: () => {
      const worker = new ScriptedWorker();
      workers.push(worker);
      return worker as never;
    },
    backoffMs: 5,
    maxBackoffMs: 5,
    ...options,
  });
  return { pool, workers };
}

const settled = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

describe('RenderPool inspection affinity', () => {
  const rawPath = '/camera/photo.arw';
  const info: ImageInfo = {
    width: 64,
    height: 48,
    format: 'arw',
    size: 128,
    metadata: { Decoder: 'LibRaw' },
  };

  it('inspects RAW in a render slot and sends the next preview to that same slot', async () => {
    const { pool, workers } = fakePool();
    try {
      const inspected = pool.inspect(rawPath);
      expect(workers[0]!.posted[0]).toMatchObject({
        id: expect.any(String),
        type: 'inspect',
        filePath: rawPath,
      });
      workers[0]!.replyInspect(info);
      await expect(inspected).resolves.toEqual(info);

      const preview = pool.render(rawPath, neutralRecipe(), {
        preview: true,
        maxDimension: 1600,
      });
      expect(workers[0]!.posted[1]).toMatchObject({ type: 'render', filePath: rawPath });
      expect(workers[1]!.posted).toHaveLength(0);
      workers[0]!.reply([1, 2, 3]);
      await expect(preview).resolves.toEqual(Buffer.from([1, 2, 3]));
    } finally {
      await pool.close();
    }
  });

  it('uses another free slot when the preferred slot is busy and keeps queue order', async () => {
    const { pool, workers } = fakePool();
    try {
      const occupyingZero = pool.render('/camera/busy-zero.jpg', neutralRecipe());
      const inspect = pool.inspect(rawPath);
      expect(workers[1]!.posted[0]).toMatchObject({ type: 'inspect', filePath: rawPath });
      workers[1]!.replyInspect(info);
      await expect(inspect).resolves.toEqual(info);

      const occupyingOne = pool.render('/camera/busy-one.jpg', neutralRecipe());
      const olderQueued = pool.render('/camera/older.jpg', neutralRecipe());
      const affinityQueued = pool.render(rawPath, neutralRecipe());
      expect(workers[0]!.posted).toHaveLength(1);
      expect(workers[1]!.posted).toHaveLength(2);

      workers[0]!.reply([1]);
      await expect(occupyingZero).resolves.toEqual(Buffer.from([1]));
      expect(workers[0]!.posted[1]).toMatchObject({
        type: 'render',
        filePath: '/camera/older.jpg',
      });
      workers[0]!.reply([2]);
      await expect(olderQueued).resolves.toEqual(Buffer.from([2]));
      // The affinity target remains busy, so the queue head proceeds on slot 0.
      expect(workers[0]!.posted[2]).toMatchObject({ type: 'render', filePath: rawPath });
      workers[0]!.reply([3]);
      await expect(affinityQueued).resolves.toEqual(Buffer.from([3]));

      workers[1]!.reply([4]);
      await expect(occupyingOne).resolves.toEqual(Buffer.from([4]));
    } finally {
      await pool.close();
    }
  });

  it('clears affinity when its worker fails and does not create affinity for closed work', async () => {
    const { pool, workers } = fakePool();
    const inspect = pool.inspect(rawPath);
    workers[0]!.replyInspect(info);
    await expect(inspect).resolves.toEqual(info);

    workers[0]!.emit('error', new Error('worker failed'));
    await settled();
    const render = pool.render(rawPath, neutralRecipe());
    // The old slot's preference was dropped, so the remaining live slot serves it.
    expect(workers[1]!.posted.at(-1)).toMatchObject({ type: 'render', filePath: rawPath });
    workers[1]!.reply([7]);
    await expect(render).resolves.toEqual(Buffer.from([7]));
    await pool.close();

    const closed = fakePool();
    const pending = closed.pool.inspect(rawPath);
    await closed.pool.close();
    closed.workers[0]!.replyInspect(info);
    await expect(pending).rejects.toThrow(/closed/);
    await expect(closed.pool.inspect(rawPath)).rejects.toThrow(/closed/);
  });

  it('retries a job instead of orphaning it on a malformed worker response', async () => {
    const { pool, workers } = fakePool();
    try {
      const inspect = pool.inspect(rawPath);
      workers[0]!.emit('message', {
        id: workers[0]!.posted[0]!.id,
        type: 'unknown-result',
      });

      expect(workers[0]!.terminated).toBe(true);
      expect(workers[1]!.posted[0]).toMatchObject({
        type: 'inspect',
        filePath: rawPath,
      });
      workers[1]!.replyInspect(info);
      await expect(inspect).resolves.toEqual(info);
    } finally {
      await pool.close();
    }
  });
});

describe('RenderPool crash recovery', () => {
  it('replaces a crashed worker, retries its job once and keeps the queued backlog', async () => {
    const { pool, workers } = fakePool();
    const results = ['a', 'b', 'c', 'd'].map((f) =>
      pool.render(f, neutralRecipe()).then(
        (b) => ({ ok: [...b] }),
        (e: Error) => ({ error: e.message }),
      ),
    );
    expect(workers).toHaveLength(2);
    expect(workers[0]!.posted.map((p) => p.filePath)).toEqual(['a']);
    workers[0]!.emit('exit', 1);
    await settled();
    // A replacement exists and the in-flight job `a` was re-queued, not lost.
    expect(workers).toHaveLength(3);
    const replacement = workers[2]!;
    expect(replacement.posted.map((p) => p.filePath)).toEqual(['a']);
    replacement.reply([1]);
    workers[1]!.reply([2]);
    await settled();
    replacement.reply([3]);
    workers[1]!.reply([4]);
    const settledResults = await Promise.all(results);
    expect(settledResults.every((r) => 'ok' in r)).toBe(true);
    await pool.close();
  });

  it('fails only the in-flight job when it crashes a worker twice', async () => {
    const { pool, workers } = fakePool();
    const poison = pool.render('poison', neutralRecipe()).catch((e: Error) => e);
    const other = pool.render('other', neutralRecipe());
    const queued = pool.render('queued', neutralRecipe());
    workers[0]!.emit('error', new Error('boom'));
    await settled();
    workers[2]!.emit('error', new Error('boom again'));
    expect(await poison).toBeInstanceOf(Error);
    workers[1]!.reply([2]);
    await settled();
    expect(workers[1]!.posted.map((p) => p.filePath)).toContain('queued');
    workers[1]!.reply([3]);
    await expect(other).resolves.toBeDefined();
    await expect(queued).resolves.toBeDefined();
    await pool.close();
  });

  it('stops respawning after a crash loop and rejects the backlog', async () => {
    const { pool, workers } = fakePool({ maxCrashes: 2 });
    const first = pool.render('a', neutralRecipe()).catch((e: Error) => e);
    const second = pool.render('b', neutralRecipe()).catch((e: Error) => e);
    const third = pool.render('c', neutralRecipe()).catch((e: Error) => e);
    for (let i = 0; i < 12; i++) {
      for (const w of workers) w.emit('exit', 1);
      await settled(15);
    }
    const errors = await Promise.all([first, second, third]);
    expect(errors.every((e) => e instanceof Error)).toBe(true);
    await expect(pool.render('d', neutralRecipe())).rejects.toThrow(/Restart/);
    await pool.close();
  });
});

describe('RenderPool job timeout', () => {
  it('fails only the hung job, terminates its worker and keeps serving the backlog on a replacement', async () => {
    const { pool, workers } = fakePool({ jobTimeoutMs: 40 });
    const hung = pool.render('hung', neutralRecipe()).catch((e: Error) => e);
    const healthy = pool.render('healthy', neutralRecipe());
    const queued = pool.render('queued', neutralRecipe());
    expect(workers[0]!.posted.map((p) => p.filePath)).toEqual(['hung']);
    workers[1]!.reply([2]);
    await expect(healthy).resolves.toBeDefined();
    // Worker 0 never answers: after the timeout its job fails (not retried) and a fresh worker is spawned.
    const error = await hung;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/timed out/);
    expect(workers[0]!.terminated).toBe(true);
    expect(workers).toHaveLength(3);
    // The queued job moved to a live worker (worker 1 took it right after `healthy`).
    expect([...workers[1]!.posted, ...workers[2]!.posted].map((p) => p.filePath)).toContain('queued');
    for (const worker of [workers[1]!, workers[2]!]) if (worker.posted.some((p) => p.filePath === 'queued')) worker.reply([3]);
    await expect(queued).resolves.toBeDefined();
    await pool.close();
  });

  it('does not time out jobs that finish in time, and a late exit of the killed worker is ignored', async () => {
    const { pool, workers } = fakePool({ jobTimeoutMs: 60 });
    const quick = pool.render('quick', neutralRecipe());
    workers[0]!.reply([1]);
    await expect(quick).resolves.toBeDefined();
    await settled(90);
    expect(workers).toHaveLength(2);
    const slow = pool.render('slow', neutralRecipe()).catch((e: Error) => e);
    await slow;
    // The terminated worker reports its exit afterwards: no second replacement, no retry.
    const before = workers.length;
    workers[0]!.emit('exit', 1);
    await settled();
    expect(workers).toHaveLength(before);
    await pool.close();
  });
});
