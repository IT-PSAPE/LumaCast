import { expect, it } from 'vitest';
import { createId, formatBytes, formatRelativeAge } from '@lumacast/kernel';

it('creates distinct identities and formats boundary values safely', () => {
  expect(createId()).not.toBe(createId());
  expect(formatBytes(1024)).toBe('1.0 KB');
  expect(formatBytes(Infinity)).toBe('0 B');
  expect(formatRelativeAge(60_001, 60_000)).toBe('just now');
  expect(formatRelativeAge(0, 60_000)).toBe('1 min ago');
});
