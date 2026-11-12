import { describe, expect, it } from 'vitest';
import { requireBoolean, requireId, requireOneOf } from '../../../../apps/stream/main/ipc-validation';

describe('Stream IPC validators', () => {
  it('accepts ids up to the limit and rejects longer or non-string values', () => {
    expect(requireId('a'.repeat(128), 'bad')).toHaveLength(128);
    expect(() => requireId('a'.repeat(129), 'bad id')).toThrow('bad id');
    expect(() => requireId(42, 'bad id')).toThrow('bad id');
    expect(() => requireId('abc', 'short', 2)).toThrow('short');
  });
  it('requires strict booleans and allow-listed strings', () => {
    expect(requireBoolean(false, 'x')).toBe(false);
    expect(() => requireBoolean('true', 'not boolean')).toThrow('not boolean');
    expect(requireOneOf('screen', ['screen', 'window'], 'x')).toBe('screen');
    expect(() => requireOneOf('camera', ['screen', 'window'], 'bad kind')).toThrow('bad kind');
    expect(() => requireOneOf(undefined, ['screen'], 'bad kind')).toThrow('bad kind');
  });
});
