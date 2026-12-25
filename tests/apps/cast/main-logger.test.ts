import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => {
  const stream = { on: vi.fn(), write: vi.fn() };
  return {
    stream,
    mkdirSync: vi.fn(), createWriteStream: vi.fn(), readdirSync: vi.fn(),
    realpathSync: vi.fn(), statSync: vi.fn(), openSync: vi.fn(), readSync: vi.fn(), closeSync: vi.fn(),
  };
});
vi.mock('node:fs', () => ({ default: fake }));

const originals = { log: console.log, info: console.info, warn: console.warn, error: console.error };
const base = path.resolve('virtual');
const logs = path.join(base, 'logs');
const file = path.join(logs, 'old.log');
const stat = (size: number, modifiedAtMs = 1) => ({ size, mtimeMs: modifiedAtMs, isFile: () => true });

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  fake.createWriteStream.mockReturnValue(fake.stream);
  fake.realpathSync.mockImplementation((value: string) => value);
  for (const method of ['log', 'info', 'warn', 'error'] as const) console[method] = vi.fn();
});
afterEach(() => {
  Object.assign(console, originals);
});

describe('session logger', () => {
  it('redacts console output and log lines, initializes once, and survives write failures', async () => {
    const logger = await import('../../../apps/cast/main/logger');
    const { registerSecretForRedaction, unregisterSecretForRedaction } = await import('../../../packages/desktop/src/redaction');
    const originalLog = console.log;
    expect(logger.getLogFilePath()).toBeNull();
    expect(logger.listLogSessions()).toEqual([]);
    logger.initializeLogger(base, { appVersion: 'test' });
    logger.initializeLogger(path.resolve('ignored'));
    expect(fake.mkdirSync).toHaveBeenCalledTimes(1);
    expect(logger.getLogsDir()).toBe(logs);
    expect(path.dirname(logger.getLogFilePath()!)).toBe(logs);
    expect(path.basename(logger.getLogFilePath()!)).toMatch(/^session-.*\.log$/);
    expect(fake.stream.write.mock.calls[0][0]).toContain('app=test');
    registerSecretForRedaction('private-key-value');
    try {
      console.log('private-key-value', { token: 'secret-token' }, undefined, null, 1n);
      console.info(new Error('private-key-value'));
      console.warn('warning');
      console.error('(node:123) ExperimentalWarning: advisory');
      console.error('failure');
      expect(originalLog).toHaveBeenCalledWith('[redacted]', { token: '[redacted]' }, undefined, null, 1n);
      const written = fake.stream.write.mock.calls.map(([line]) => String(line)).join('');
      expect(written).not.toContain('private-key-value');
      expect(written).not.toContain('secret-token');
      expect(written).toContain('WARN (node:123) ExperimentalWarning');
      expect(written).toContain('ERROR failure');
      fake.stream.write.mockImplementationOnce(() => { throw new Error('disk full'); });
      expect(() => console.log('still works')).not.toThrow();
    } finally {
      unregisterSecretForRedaction('private-key-value');
    }
    const onError = fake.stream.on.mock.calls.find(([event]) => event === 'error')![1] as (error: Error) => void;
    onError(new Error('disk full'));
    const before = fake.stream.write.mock.calls.length;
    console.log('terminal only');
    expect(fake.stream.write).toHaveBeenCalledTimes(before);
  });

  it('continues with terminal logging if directory or stream creation fails', async () => {
    fake.mkdirSync.mockImplementation(() => { throw new Error('permission denied'); });
    fake.createWriteStream.mockImplementation(() => { throw new Error('unavailable'); });
    const error = console.error;
    const logger = await import('../../../apps/cast/main/logger');
    expect(() => logger.initializeLogger(base)).not.toThrow();
    expect(error).toHaveBeenCalledTimes(2);
    expect(() => console.warn('still running')).not.toThrow();
    expect(fake.stream.write).not.toHaveBeenCalled();
  });

  it('lists only available log files in descending modification order', async () => {
    const logger = await import('../../../apps/cast/main/logger');
    logger.initializeLogger(base);
    const current = logger.getLogFilePath()!;
    fake.readdirSync.mockReturnValue([
      { name: 'old.log', isFile: () => true },
      { name: path.basename(current), isFile: () => true },
      { name: 'gone.log', isFile: () => true },
      { name: 'not.txt', isFile: () => true },
      { name: 'folder.log', isFile: () => false },
    ]);
    fake.statSync.mockImplementation((name: string) => {
      if (name.endsWith('gone.log')) throw new Error('removed');
      return name === current ? stat(20, 5) : stat(10, 2);
    });
    expect(logger.listLogSessions()).toEqual([
      { path: current, fileName: path.basename(current), sizeBytes: 20, modifiedAtMs: 5, isCurrent: true },
      { path: file, fileName: 'old.log', sizeBytes: 10, modifiedAtMs: 2, isCurrent: false },
    ]);
    fake.readdirSync.mockImplementation(() => { throw new Error('unavailable'); });
    expect(logger.listLogSessions()).toEqual([]);
  });

  it('reads incremental and tail sessions, closes descriptors, and rejects path escapes', async () => {
    const logger = await import('../../../apps/cast/main/logger');
    expect(() => logger.readLogSession(file, 0, 10)).toThrow('not initialized');
    logger.initializeLogger(base);
    const content = Buffer.from('one\ntwo\nthree\n');
    fake.statSync.mockReturnValue(stat(content.length));
    fake.openSync.mockReturnValue(7);
    fake.readSync.mockImplementation((_fd: number, buffer: Buffer, offset: number, length: number, position: number) =>
      content.copy(buffer, offset, position, position + length));
    expect(logger.readLogSession(file, 4, 5)).toEqual({ totalBytes: 14, nextOffset: 14, lines: ['two', 'three'] });
    expect(logger.readLogSession(file, -1, 2).lines).toEqual(['two', 'three']);
    expect(logger.readLogSession(file, 999, 2).lines).toEqual([]);
    expect(fake.closeSync).toHaveBeenCalledWith(7);
    expect(() => logger.readLogSession(path.join(base, 'logs-other', 'private.log'), 0, 1)).toThrow('outside logs');
    fake.realpathSync.mockImplementation((name: string) => name === file ? path.resolve('private', 'secret') : name);
    expect(() => logger.readLogSession(file, 0, 1)).toThrow('outside logs');
    fake.realpathSync.mockImplementation((name: string) => {
      if (name === file) throw new Error('missing');
      return name;
    });
    expect(() => logger.readLogSession(file, 0, 1)).toThrow('not found');
    fake.realpathSync.mockImplementation((name: string) => name);
    fake.statSync.mockReturnValue({ ...stat(0), isFile: () => false });
    expect(() => logger.readLogSession(file, 0, 1)).toThrow('not a file');
    fake.statSync.mockReturnValue(stat(content.length));
    fake.readSync.mockImplementation(() => { throw new Error('read failed'); });
    expect(() => logger.readLogSession(file, 0, 1)).toThrow('read failed');
    expect(fake.closeSync).toHaveBeenLastCalledWith(7);
    fake.closeSync.mockClear();
    fake.openSync.mockImplementation(() => { throw new Error('open failed'); });
    expect(() => logger.readLogSession(file, 0, 1)).toThrow('open failed');
    expect(fake.closeSync).not.toHaveBeenCalled();
  });

  it('drops a partial first line when tailing a large file', async () => {
    const logger = await import('../../../apps/cast/main/logger');
    logger.initializeLogger(base);
    const content = Buffer.from('x'.repeat(9000) + '\nlast\n');
    fake.statSync.mockReturnValue(stat(content.length));
    fake.openSync.mockReturnValue(7);
    fake.readSync.mockImplementation((_fd: number, buffer: Buffer, offset: number, length: number, position: number) =>
      content.copy(buffer, offset, position, position + length));
    expect(logger.readLogSession(file, -1, 2).lines).toEqual(['last']);
  });

  it('drops the separator when a tail begins exactly at a newline', async () => {
    const logger = await import('../../../apps/cast/main/logger');
    logger.initializeLogger(base);
    const last = 'z'.repeat(8191);
    const content = Buffer.from('x'.repeat(9000) + '\n' + last);
    fake.statSync.mockReturnValue(stat(content.length));
    fake.openSync.mockReturnValue(7);
    fake.readSync.mockImplementation((_fd: number, buffer: Buffer, offset: number, length: number, position: number) =>
      content.copy(buffer, offset, position, position + length));
    expect(logger.readLogSession(file, -1, 2).lines).toEqual([last]);
  });
});
