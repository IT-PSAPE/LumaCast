import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const appState = vi.hoisted(() => ({ appPath: '', isPackaged: false }));
vi.mock('electron', () => ({
  app: {
    get isPackaged() { return appState.isPackaged; },
    getAppPath: () => appState.appPath,
  },
}));

import { bundledMediaEnginePath, configureMediaEngine } from '../../../../packages/stream-host/src/media-engine-path';

let appDirectory: string;
const originalResourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath');

beforeEach(async () => {
  appDirectory = await mkdtemp(path.join(os.tmpdir(), 'stream-media-engine-path-test-'));
  appState.appPath = appDirectory;
  configureMediaEngine({ vendorDirectory: path.join(appDirectory, 'vendor') });
  appState.isPackaged = false;
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: path.join(appDirectory, 'Resources') });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(appDirectory, { recursive: true, force: true });
  if (originalResourcesPath) Object.defineProperty(process, 'resourcesPath', originalResourcesPath);
  else Reflect.deleteProperty(process, 'resourcesPath');
});

describe('Stream bundled media engine path', () => {
  it('keeps ordinary unpackaged launches on the shipping tree', () => {
    vi.stubEnv('LUMASTREAM_STREAM_DEVELOPMENT_ENGINE', '');
    expect(bundledMediaEnginePath()).toBe(path.join(appDirectory, 'vendor', 'ffmpeg', 'bin', 'ffmpeg'));
  });

  it('uses the development tree only when the unpackaged launch opts in', () => {
    vi.stubEnv('LUMASTREAM_STREAM_DEVELOPMENT_ENGINE', '1');
    expect(bundledMediaEnginePath()).toBe(path.join(appDirectory, 'vendor', 'ffmpeg-development', 'bin', 'ffmpeg'));
  });

  it('uses the previous engine if promotion was interrupted before the new tree appeared', async () => {
    vi.stubEnv('LUMASTREAM_STREAM_DEVELOPMENT_ENGINE', '');
    const previousBin = path.join(appDirectory, 'vendor', '.ffmpeg-previous', 'bin');
    await mkdir(previousBin, { recursive: true });
    await writeFile(path.join(previousBin, 'ffmpeg'), 'last usable engine');

    expect(bundledMediaEnginePath()).toBe(path.join(previousBin, 'ffmpeg'));
  });

  it('ignores the development switch in a packaged app', () => {
    appState.isPackaged = true;
    vi.stubEnv('LUMASTREAM_STREAM_DEVELOPMENT_ENGINE', '1');
    expect(bundledMediaEnginePath()).toBe(path.join(appDirectory, 'Resources', 'media-engine', 'ffmpeg'));
  });
});
