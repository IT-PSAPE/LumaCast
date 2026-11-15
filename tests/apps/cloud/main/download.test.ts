import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChecksumMismatchError, downloadArtifact } from '../../../../apps/cloud/main/suite/download';
import type { OperationProgress } from '../../../../apps/cloud/shared/desktop-api';

function sha512Base64(buffer: Buffer): string {
  return createHash('sha512').update(buffer).digest('base64');
}

function chunkedBody(buffer: Buffer, chunkSize: number, delayMs = 0): AsyncIterable<Uint8Array> {
  return {
    async *[Symbol.asyncIterator]() {
      for (let offset = 0; offset < buffer.length; offset += chunkSize) {
        if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
        yield buffer.subarray(offset, Math.min(offset + chunkSize, buffer.length));
      }
    },
  };
}

function fakeFetchFor(buffer: Buffer, opts?: { chunkSize?: number; delayMs?: number }): typeof globalThis.fetch {
  return (async () => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: { get: () => null },
    body: chunkedBody(buffer, opts?.chunkSize ?? 8, opts?.delayMs ?? 0),
  })) as unknown as typeof globalThis.fetch;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function partFiles(): Promise<string[]> {
  try {
    return (await readdir(path.dirname(destination))).filter((name) => name.endsWith('.part'));
  } catch {
    return [];
  }
}

let dir: string;
let destination: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'lumacloud-download-'));
  destination = path.join(dir, 'artifact', 'LumaCast-1.2.0-arm64-mac.zip');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('apps/cloud downloadArtifact', () => {
  it('streams to disk and verifies size + checksum on completion', async () => {
    const buffer = Buffer.from('lumacast-installer-bytes'.repeat(50));
    const expectedSha512 = sha512Base64(buffer);
    const progress: OperationProgress[] = [];

    await downloadArtifact({
      url: 'https://github.com/IT-PSAPE/LumaCast/releases/download/cast-v1.0.0/artifact.zip',
      destination,
      expectedSha512,
      expectedSize: buffer.length,
      fetch: fakeFetchFor(buffer),
      onProgress: (p) => progress.push(p),
    });

    expect(await readFile(destination)).toEqual(buffer);
    expect(await partFiles()).toEqual([]);
    expect(progress.at(-1)).toEqual({
      transferred: buffer.length,
      total: buffer.length,
      percent: 100,
      bytesPerSecond: null,
    });
  });

  it('reports transferred bytes monotonically', async () => {
    const buffer = Buffer.from('x'.repeat(2000));
    const expectedSha512 = sha512Base64(buffer);
    const progress: OperationProgress[] = [];

    await downloadArtifact({
      url: 'https://github.com/IT-PSAPE/LumaCast/releases/download/cast-v1.0.0/artifact.zip',
      destination,
      expectedSha512,
      expectedSize: buffer.length,
      fetch: fakeFetchFor(buffer, { chunkSize: 64 }),
      onProgress: (p) => progress.push(p),
    });

    expect(progress.length).toBeGreaterThan(0);
    for (let i = 1; i < progress.length; i += 1) {
      expect(progress[i].transferred).toBeGreaterThanOrEqual(progress[i - 1].transferred);
    }
    expect(progress.at(-1)!.transferred).toBe(buffer.length);
  });

  it('throws ChecksumMismatchError and removes the .part file on a hash mismatch', async () => {
    const buffer = Buffer.from('some installer bytes');
    const wrongSha512 = sha512Base64(Buffer.from('different bytes entirely'));

    await expect(
      downloadArtifact({
        url: 'https://github.com/IT-PSAPE/LumaCast/releases/download/cast-v1.0.0/artifact.zip',
        destination,
        expectedSha512: wrongSha512,
        expectedSize: buffer.length,
        fetch: fakeFetchFor(buffer),
      }),
    ).rejects.toBeInstanceOf(ChecksumMismatchError);

    expect(await fileExists(destination)).toBe(false);
    expect(await partFiles()).toEqual([]);
  });

  it('aborts the download and removes the .part file', async () => {
    const buffer = Buffer.from('y'.repeat(4000));
    const expectedSha512 = sha512Base64(buffer);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 15);

    await expect(
      downloadArtifact({
        url: 'https://github.com/IT-PSAPE/LumaCast/releases/download/cast-v1.0.0/artifact.zip',
        destination,
        expectedSha512,
        expectedSize: buffer.length,
        fetch: fakeFetchFor(buffer, { chunkSize: 32, delayMs: 5 }),
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(await fileExists(destination)).toBe(false);
    expect(await partFiles()).toEqual([]);
  });

  it('reuses a previously downloaded and verified file without fetching again', async () => {
    const buffer = Buffer.from('already downloaded bytes');
    const expectedSha512 = sha512Base64(buffer);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, buffer);

    const progress: OperationProgress[] = [];
    const fetchThatMustNotRun: typeof globalThis.fetch = (async () => {
      throw new Error('must not fetch when reusing a verified file');
    }) as unknown as typeof globalThis.fetch;

    await downloadArtifact({
      url: 'https://github.com/IT-PSAPE/LumaCast/releases/download/cast-v1.0.0/artifact.zip',
      destination,
      expectedSha512,
      expectedSize: buffer.length,
      fetch: fetchThatMustNotRun,
      onProgress: (p) => progress.push(p),
    });

    expect(await readFile(destination)).toEqual(buffer);
    expect(progress).toEqual([{ transferred: buffer.length, total: buffer.length, percent: 100, bytesPerSecond: null }]);
  });

  it('does not reuse a file of the right size but the wrong hash', async () => {
    const buffer = Buffer.from('the real bytes');
    // Same length as `buffer`, different content: exercises the hash check in
    // the reuse path, not just the (cheaper) size check.
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, Buffer.from('wrong content!'));
    expect(Buffer.from('wrong content!').length).toBe(buffer.length);

    const expectedSha512 = sha512Base64(buffer);

    await downloadArtifact({
      url: 'https://github.com/IT-PSAPE/LumaCast/releases/download/cast-v1.0.0/artifact.zip',
      destination,
      expectedSha512,
      expectedSize: buffer.length,
      fetch: fakeFetchFor(buffer),
    });

    expect(await readFile(destination)).toEqual(buffer);
  });

  it('does not follow a predictable partial-file symlink outside the downloads directory', async () => {
    const buffer = Buffer.from('safe installer bytes');
    const outsideDir = await mkdtemp(path.join(tmpdir(), 'lumacloud-download-outside-'));
    const outsideFile = path.join(outsideDir, 'important.txt');
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(outsideFile, 'keep this file intact');
    await symlink(outsideFile, `${destination}.part`);

    try {
      await downloadArtifact({
        url: 'https://github.com/IT-PSAPE/LumaCast/releases/download/cast-v1.0.0/artifact.zip',
        destination,
        expectedSha512: sha512Base64(buffer),
        expectedSize: buffer.length,
        fetch: fakeFetchFor(buffer),
      });

      expect(await readFile(outsideFile, 'utf8')).toBe('keep this file intact');
      expect(await readFile(destination)).toEqual(buffer);
      expect(await partFiles()).toContain(path.basename(`${destination}.part`));
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });
});

describe('apps/cloud downloadArtifact network trust', () => {
  const payload = Buffer.from('payload');
  const base = () => ({
    destination,
    expectedSha512: sha512Base64(payload),
    expectedSize: payload.length,
  });

  it('refuses a URL on an unknown host before any request or file is created', async () => {
    let called = false;
    const fetchFn = (async () => {
      called = true;
      throw new Error('must not fetch');
    }) as unknown as typeof globalThis.fetch;
    await expect(
      downloadArtifact({ ...base(), url: 'https://evil.example.com/a.zip', fetch: fetchFn }),
    ).rejects.toMatchObject({ name: 'UntrustedUrlError' });
    expect(called).toBe(false);
    expect(await partFiles()).toEqual([]);
  });

  it('refuses a redirect to an unknown host', async () => {
    const fetchFn = (async () => ({
      ok: false,
      status: 302,
      statusText: 'Found',
      headers: { get: (name: string) => (name.toLowerCase() === 'location' ? 'https://evil.example.com/x' : null) },
      body: null,
    })) as unknown as typeof globalThis.fetch;
    await expect(
      downloadArtifact({ ...base(), url: 'https://github.com/IT-PSAPE/LumaCast/releases/download/a.zip', fetch: fetchFn }),
    ).rejects.toMatchObject({ name: 'UntrustedUrlError' });
    expect(await partFiles()).toEqual([]);
  });

  it('follows an allowed redirect to the asset host', async () => {
    const urls: string[] = [];
    const fetchFn = (async (input: unknown) => {
      const url = String(input);
      urls.push(url);
      if (url.startsWith('https://github.com')) {
        return { ok: false, status: 302, statusText: 'Found', headers: { get: () => 'https://release-assets.githubusercontent.com/blob' }, body: null };
      }
      return { ok: true, status: 200, statusText: 'OK', headers: { get: () => null }, body: chunkedBody(payload, 4) };
    }) as unknown as typeof globalThis.fetch;
    await downloadArtifact({ ...base(), url: 'https://github.com/IT-PSAPE/LumaCast/releases/download/a.zip', fetch: fetchFn });
    expect(urls[1]).toBe('https://release-assets.githubusercontent.com/blob');
    expect((await readFile(destination)).toString()).toBe('payload');
  });
});
