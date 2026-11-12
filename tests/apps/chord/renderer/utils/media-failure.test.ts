import { describe, expect, it } from 'vitest';
import { describeMediaFailure } from '../../../../../apps/chord/renderer/utils/media-failure';
import { formatRecoveryTime } from '../../../../../apps/chord/renderer/utils/format-time';

describe('describeMediaFailure', () => {
  it('falls back to a plain "missing" without a reason', () => {
    expect(describeMediaFailure('Audio', null)).toBe('Audio file missing');
    expect(describeMediaFailure('Background', null)).toBe('Background file missing');
  });

  it('names the path for not-found and unreadable, and only the file for unsupported and too-large', () => {
    expect(describeMediaFailure('Audio', { path: '/a/b/song.mp3', reason: 'not-found' })).toBe('Audio file not found at /a/b/song.mp3');
    expect(describeMediaFailure('Audio', { path: '/a/b/song.mp3', reason: 'unreadable' })).toBe('Audio file could not be read at /a/b/song.mp3');
    expect(describeMediaFailure('Background', { path: 'C:\\clips\\bg.mov', reason: 'unsupported' })).toBe('Background file type is not supported: bg.mov');
    expect(describeMediaFailure('Background', { path: '/clips/bg.mp4', reason: 'too-large' })).toBe('Background file is too large to use: bg.mp4');
  });
});

describe('formatRecoveryTime', () => {
  const now = new Date(2026, 10, 12, 15, 0, 0);

  it('shows only the time for today and the date for another day', () => {
    const today = formatRecoveryTime(new Date(2026, 10, 12, 14, 32).toISOString(), now);
    const earlier = formatRecoveryTime(new Date(2026, 10, 11, 14, 32).toISOString(), now);
    expect(today).toMatch(/2:32/);
    expect(today).not.toMatch(/Nov/);
    expect(earlier).toMatch(/Nov/);
    expect(earlier).toMatch(/11/);
  });

  it('does not throw on a garbage timestamp', () => {
    expect(formatRecoveryTime('not a date', now)).toBe('an earlier session');
  });
});
