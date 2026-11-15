import { describe, expect, it, vi } from 'vitest';
import { createId, formatBytes, formatRelativeAge, nowIso } from '../../../../packages/kernel/src/index';

describe('@lumacast/kernel', () => {
  it('createId produces a well-formed v4 UUID', () => {
    const id = createId();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });

  it('createId produces a distinct value on every call', () => {
    expect(createId()).not.toBe(createId());
  });

  it('nowIso produces a parseable ISO-8601 timestamp', () => {
    const iso = nowIso();
    expect(iso).toBe(new Date(iso).toISOString());
  });

  describe('formatRelativeAge', () => {
    const minute = 60_000;
    const hour = 60 * minute;
    const day = 24 * hour;

    it('uses the compact labels at each elapsed-time boundary', () => {
      expect(formatRelativeAge(0, 0)).toBe('just now');
      expect(formatRelativeAge(0, minute)).toBe('1 min ago');
      expect(formatRelativeAge(0, hour)).toBe('1 h ago');
      expect(formatRelativeAge(0, day)).toBe('yesterday');
      expect(formatRelativeAge(0, 2 * day)).toBe('2 days ago');
    });

    it('clamps future timestamps to just now', () => {
      expect(formatRelativeAge(1, 0)).toBe('just now');
    });
  });

  describe('formatBytes', () => {
    it('uses whole bytes and one decimal with binary units', () => {
      expect(formatBytes(512)).toBe('512 B');
      expect(formatBytes(1536)).toBe('1.5 KB');
      expect(formatBytes(2 * 1024 ** 2)).toBe('2.0 MB');
      expect(formatBytes(3 * 1024 ** 3)).toBe('3.0 GB');
    });

    it('handles invalid and fractional byte counts without producing invalid units', () => {
      expect(formatBytes(Number.NaN)).toBe('0 B');
      expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 B');
      expect(formatBytes(-1)).toBe('0 B');
      expect(formatBytes(0.25)).toBe('0 B');
      expect(formatBytes(0.5)).toBe('1 B');
    });

    it('caps binary scaling at TB and formats very large values consistently', () => {
      expect(formatBytes(1024 ** 4)).toBe('1.0 TB');
      expect(formatBytes(2 * 1024 ** 4)).toBe('2.0 TB');
      expect(formatBytes(Number.MAX_VALUE)).toBe('1.6e+296 TB');
    });
  });
});


it('uses browser Web Crypto without requiring a Node builtin', () => {
  const uuid = '00000000-0000-4000-8000-000000000000';
  const randomUUID = vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(uuid);
  try { expect(createId()).toBe(uuid); expect(randomUUID).toHaveBeenCalledOnce(); }
  finally { randomUUID.mockRestore(); }
});
