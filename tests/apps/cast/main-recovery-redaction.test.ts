import { describe, expect, it } from 'vitest';
import { resolveAppIdentity } from '../../../apps/cast/main/app-identity';
import { parseOutputWindowName } from '../../../apps/cast/main/bridge-channels';
import { createRecoveryStateStore, decodeLiveRecoveryState } from '../../../apps/cast/main/recovery-state';
import {
  redactString, redactValue, registerSecretForRedaction, unregisterSecretForRedaction,
} from '../../../packages/desktop/src/redaction';

describe('renderer recovery', () => {
  const live = { itemRef: { type: 'lyric', id: 'song' }, playlistEntryId: null, slideId: 'slide' };

  it('returns the last validated live state once after a crash', () => {
    const store = createRecoveryStateStore();
    expect(store.takeRecoveryInfo()).toEqual({ recovered: false, liveState: null });
    store.reportLiveState(live);
    expect(() => store.reportLiveState({ ...live, slideId: '' })).toThrow();
    store.markRecovered();
    expect(store.takeRecoveryInfo()).toEqual({ recovered: true, liveState: live });
    expect(store.takeRecoveryInfo()).toEqual({ recovered: false, liveState: null });
    store.reportLiveState(null);
    store.markRecovered();
    expect(store.takeRecoveryInfo()).toEqual({ recovered: true, liveState: null });
    expect(decodeLiveRecoveryState({
      ...live, itemRef: { type: 'presentation', id: 'p'.repeat(256) }, playlistEntryId: 'entry',
    })).toMatchObject({ itemRef: { type: 'presentation' }, playlistEntryId: 'entry' });
  });

  it.each([
    [undefined, 'must be an object or null'],
    [[], 'must be an object or null'],
    [{ ...live, extra: 1 }, 'unknown field'],
    [{ ...live, itemRef: null }, 'itemRef'],
    [{ ...live, itemRef: [] }, 'itemRef'],
    [{ ...live, itemRef: { ...live.itemRef, extra: true } }, 'itemRef.extra'],
    [{ ...live, itemRef: { type: 'other', id: 'x' } }, 'itemRef.type'],
    [{ ...live, itemRef: { type: 'lyric', id: 'x'.repeat(257) } }, 'itemRef.id'],
    [{ ...live, playlistEntryId: undefined }, 'playlistEntryId'],
    [{ ...live, slideId: 0 }, 'slideId'],
  ])('rejects invalid state %#', (value, message) => {
    expect(() => decodeLiveRecoveryState(value)).toThrow(message);
  });
});

describe('log redaction', () => {
  it('masks registered secrets, provider keys and credential headers', () => {
    registerSecretForRedaction('known-private-value');
    registerSecretForRedaction('short');
    registerSecretForRedaction(null as never);
    try {
      const values = ['gsk_', 'sk-ant-', 'sk-or-', 'sk-'].map((prefix) => prefix + 'a'.repeat(30));
      values.push('AIza' + 'b'.repeat(35));
      const input = `${values.join(' ')} Bearer abcdefgh1234 x-api-key: private1234 "token":"private-token"`;
      const output = redactString(input + ' known-private-value short known-private-value');
      for (const value of [...values, 'abcdefgh1234', 'private1234', 'private-token', 'known-private-value']) {
        expect(output).not.toContain(value);
      }
      expect(output).toContain('Bearer ');
      expect(output).toContain('short');
    } finally {
      unregisterSecretForRedaction('known-private-value');
    }
    expect(redactString('known-private-value')).toBe('known-private-value');
    expect(redactString('')).toBe('');
  });

  it('redacts nested data and errors without modifying originals or leaking cycles', () => {
    const shared = { password: 'plain-password', note: 'ordinary' };
    const circular: Record<string, unknown> = { shared, again: shared };
    circular.self = circular;
    const error = Object.assign(new Error('Bearer abcdefgh1234'), {
      name: 'ProviderError', token: 'hidden-token', cause: circular,
    });
    const result = redactValue([circular, error, null, 3, new Date(0)]) as [
      Record<string, unknown>, Error & { token: string; cause: unknown }, null, number, Date,
    ];
    expect(result[0]).toEqual({
      shared: { password: '[redacted]', note: 'ordinary' },
      again: { password: '[redacted]', note: 'ordinary' },
      self: '[circular]',
    });
    expect(result[1]).toBeInstanceOf(Error);
    expect(result[1].message).not.toContain('abcdefgh1234');
    expect(result[1].stack).not.toContain('abcdefgh1234');
    expect(result[1].token).toBe('[redacted]');
    expect(error.message).toContain('abcdefgh1234');
    expect(shared.password).toBe('plain-password');
    expect(result[4]).toEqual(new Date(0));
    const withoutStack = new Error('failure');
    withoutStack.stack = undefined;
    expect((redactValue(withoutStack) as Error).stack).toBeUndefined();
  });

  it('truncates deep objects instead of exposing unredacted contents', () => {
    const value = { nested: { nested: { nested: { nested: { nested: { nested: { password: 'deep-secret' } } } } } } };
    const result = JSON.stringify(redactValue(value));
    expect(result).toContain('[truncated]');
    expect(result).not.toContain('deep-secret');
    expect(redactValue({ token: '', authorization: null })).toEqual({ token: '', authorization: null });
    expect(redactValue(Object.assign(Object.create(null) as object, { api_key: 'hidden' }))).toEqual({ api_key: '[redacted]' });
  });
});

describe('application identity and output window names', () => {
  it('uses defaults and honors configured identity', () => {
    expect(resolveAppIdentity({})).toEqual({ name: 'LumaCast', id: 'com.lumacast.app' });
    expect(resolveAppIdentity({ MAIN_VITE_APP_NAME: 'Studio', MAIN_VITE_APP_ID: 'example.studio' }))
      .toEqual({ name: 'Studio', id: 'example.studio' });
  });

  it('recognizes only names containing an output display', () => {
    expect(parseOutputWindowName('lumacast-output:42:audience')).toBe('42');
    expect(parseOutputWindowName('lumacast-output::audience')).toBeNull();
    expect(parseOutputWindowName('other:42:audience')).toBeNull();
  });
});
