import { expect, it, vi, afterEach } from 'vitest';
import type { WriteStream } from 'node:fs';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { publishRecordingFileWithoutReplacing } from '../../../packages/stream-host/src/recording-finalizer';

const link = vi.hoisted(() => vi.fn());
const pipeline = vi.hoisted(() => vi.fn());
vi.mock('node:fs/promises', async (original) => ({ ...await original<typeof import('node:fs/promises')>(), link }));
vi.mock('node:stream/promises', async (original) => {
  const actual = await original<typeof import('node:stream/promises')>();
  pipeline.mockImplementation(actual.pipeline);
  return { ...actual, pipeline };
});
vi.mock('electron', () => ({ app: { isPackaged: false } }));
afterEach(() => { vi.useRealTimers(); link.mockReset(); });

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'stream-publication-'));
  const source = path.join(directory, 'source.webm');
  const destination = path.join(directory, 'recording.webm');
  await writeFile(source, 'captured');
  return { directory, source, destination };
}

it('does not submit a link after cancellation', async () => {
  const { directory, source, destination } = await fixture();
  try {
    const controller = new AbortController();
    controller.abort();
    await expect(publishRecordingFileWithoutReplacing(source, destination, controller.signal)).rejects.toThrow();
    expect(link).not.toHaveBeenCalled();
    expect(await readFile(source, 'utf8')).toBe('captured');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('copies when hardlinks are unsupported and leaves source cleanup to the caller', async () => {
  const { directory, source, destination } = await fixture();
  link.mockRejectedValueOnce(Object.assign(new Error('Unsupported'), { code: 'ENOTSUP' }));
  try {
    await publishRecordingFileWithoutReplacing(source, destination);
    expect(await readFile(source, 'utf8')).toBe('captured');
    expect(await readFile(destination, 'utf8')).toBe('captured');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('times out a stalled copy without removing its source', async () => {
  const { directory, source, destination } = await fixture();
  link.mockRejectedValueOnce(Object.assign(new Error('Unsupported'), { code: 'ENOTSUP' }));
  let opened!: () => void;
  const ready = new Promise<void>((resolve) => { opened = resolve; });
  pipeline.mockImplementationOnce((input: NodeJS.ReadableStream, output: NodeJS.WritableStream) => {
    let ended = false, open = false;
    const check = () => { if (ended && open) opened(); };
    input.once('end', () => { ended = true; check(); });
    output.once('open', () => { open = true; check(); });
    return new Promise<void>(() => undefined);
  });
  vi.useFakeTimers();
  try {
    const publication = publishRecordingFileWithoutReplacing(source, destination).catch((error: unknown) => error);
    await ready;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await publication).toEqual(expect.objectContaining({ message: 'Recording publication stopped responding.' }));
    expect(await readFile(source, 'utf8')).toBe('captured');
    vi.useRealTimers();
    await vi.waitFor(async () => expect(access(destination)).rejects.toThrow());
  } finally { vi.useRealTimers(); await rm(directory, { recursive: true, force: true }); }
});

it('allows a long copy while progress continues', async () => {
  const { directory, source, destination } = await fixture();
  link.mockRejectedValueOnce(Object.assign(new Error('Unsupported'), { code: 'ENOTSUP' }));
  let opened!: () => void, complete!: () => void;
  const ready = new Promise<void>((resolve) => { opened = resolve; });
  const transfer = new Promise<void>((resolve) => { complete = resolve; });
  let input!: NodeJS.ReadableStream, output!: WriteStream;
  pipeline.mockImplementationOnce((from: NodeJS.ReadableStream, to: WriteStream) => {
    input = from; output = to;
    let ended = false, open = false;
    const check = () => { if (ended && open) opened(); };
    from.once('end', () => { ended = true; check(); });
    to.once('open', () => { open = true; check(); });
    return transfer;
  });
  vi.useFakeTimers();
  try {
    const publication = publishRecordingFileWithoutReplacing(source, destination);
    await ready;
    await vi.advanceTimersByTimeAsync(9_000);
    input.emit('data', Buffer.from('progress'));
    await vi.advanceTimersByTimeAsync(9_000);
    input.emit('data', Buffer.from('progress'));
    complete();
    await publication;
    expect(await readFile(source, 'utf8')).toBe('captured');
  } finally {
    output?.destroy();
    vi.useRealTimers();
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(['abort', 'timeout'] as const)('rolls back a hardlink that completes after %s', async (reason) => {
  const { directory, source, destination } = await fixture();
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let linked!: () => void;
  const ready = new Promise<void>((resolve) => { linked = resolve; });
  link.mockImplementation(async (from: string, to: string) => {
    await actual.link(from, to);
    linked();
    await gate;
  });
  const controller = new AbortController();
  vi.useFakeTimers();
  try {
    const publication = publishRecordingFileWithoutReplacing(source, destination, controller.signal).catch((error: unknown) => error);
    await ready;
    if (reason === 'abort') controller.abort();
    else await vi.advanceTimersByTimeAsync(10_000);
    expect(await publication).toBeInstanceOf(Error);
    expect(await readFile(source, 'utf8')).toBe('captured');
    release();
    vi.useRealTimers();
    await vi.waitFor(async () => expect(access(destination)).rejects.toThrow());
    expect(await readFile(source, 'utf8')).toBe('captured');
  } finally { release(); vi.useRealTimers(); await rm(directory, { recursive: true, force: true }); }
});
