// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultNdiOutputConfigs } from '@lumacast/protocol';
import { NdiConfigStore } from '../../../../packages/engine/src/ndi-config-store';

const fileName = 'ndi-output-config.json';

function config(audienceName: string, stageName: string) {
  const outputs = createDefaultNdiOutputConfigs();
  outputs.audience.senderName = audienceName;
  outputs.stage.senderName = stageName;
  return outputs;
}

describe('NdiConfigStore', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lumacast-ndi-config-'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('writes a complete version 2 file on first save and replaces it on the next save', () => {
    const userData = path.join(directory, 'user-data');
    const store = new NdiConfigStore(userData);
    store.save(config('House', 'Confidence'));
    expect(new NdiConfigStore(userData).load()).toEqual(config('House', 'Confidence'));

    const replacement = config('Broadcast', 'Stage left');
    store.save(replacement);
    expect(JSON.parse(fs.readFileSync(path.join(userData, fileName), 'utf8'))).toEqual({
      version: 2,
      outputs: replacement,
    });
    expect(fs.readdirSync(userData)).toEqual([fileName]);
  });

  it('preserves the last complete file after a partial write', () => {
    const store = new NdiConfigStore(directory);
    const original = config('House', 'Confidence');
    store.save(original);
    const savedPath = path.join(directory, fileName);
    const savedBytes = fs.readFileSync(savedPath);
    const write = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementationOnce((file, data, options) => {
      write(file, String(data).slice(0, 7), options);
      throw new Error('Fixture disk full');
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    store.save(config('Broadcast', 'Stage left'));

    expect(fs.readFileSync(savedPath)).toEqual(savedBytes);
    expect(new NdiConfigStore(directory).load()).toEqual(original);
    expect(fs.readdirSync(directory)).toEqual([fileName]);
    expect(log).toHaveBeenCalledWith('[NdiConfigStore] Failed to save config:', expect.any(Error));
  });

  it('preserves the last complete file after a failed rename and allows retry', () => {
    const store = new NdiConfigStore(directory);
    const original = config('House', 'Confidence');
    const replacement = config('Broadcast', 'Stage left');
    store.save(original);
    const savedPath = path.join(directory, fileName);
    const savedBytes = fs.readFileSync(savedPath);
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('Fixture destination busy');
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    store.save(replacement);

    expect(fs.readFileSync(savedPath)).toEqual(savedBytes);
    expect(fs.readdirSync(directory)).toEqual([fileName]);
    store.save(replacement);
    expect(new NdiConfigStore(directory).load()).toEqual(replacement);
  });
});
