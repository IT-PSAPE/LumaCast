import { expect, it } from 'vitest';
import { serialiseToolResult } from '../../../packages/agent-host/src/tool-results';

const LIMIT = 100 * 1024;

it('leaves what fits as it is', () => {
  expect(serialiseToolResult({ a: [1, null, 'x'] })).toBe('{"a":[1,null,"x"]}');
  expect(serialiseToolResult('plain')).toBe('plain');
  expect(serialiseToolResult(undefined)).toBe('null');
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  expect(serialiseToolResult(circular)).toBe('[object Object]');
});

it('shortens a long list to whole entries, and says how many are missing', () => {
  const slides = Array.from({ length: 2000 }, (_, index) => ({ slideId: `slide-${index}`, text: 'Amazing grace, how sweet the sound'.repeat(3) }));
  const text = serialiseToolResult({ slides, total: 2000 });
  expect(text.length).toBeLessThanOrEqual(LIMIT);
  const { slides: kept, total } = JSON.parse(text) as { slides: unknown[]; total: number };
  expect(total).toBe(2000);
  expect(kept.slice(0, -1)).toEqual(slides.slice(0, kept.length - 1));
  expect(kept.at(-1)).toBe(`[${2000 - kept.length + 1} more of 2000 left out. Ask for fewer at a time.]`);
  // Room is used, not given away.
  expect(text.length).toBeGreaterThan(LIMIT * 0.9);
});

it('shortens the long field and keeps the short ones', () => {
  const text = serialiseToolResult({ id: 'a', notes: '"\n'.repeat(80_000), name: 'Welcome' });
  expect(text.length).toBeLessThanOrEqual(LIMIT);
  const read = JSON.parse(text) as { id: string; notes: string; name: string };
  expect(read).toMatchObject({ id: 'a', name: 'Welcome' });
  expect(read.notes).toMatch(/… \[\d+ more characters left out\]$/);
  expect(serialiseToolResult('a'.repeat(LIMIT + 1))).toMatch(/^a+… \[\d+ more characters left out\]$/);
});

it('gives several long parts a share each, however deep they are', () => {
  const element = (id: string) => ({ id, payload: { text: 'x'.repeat(90_000) } });
  const text = serialiseToolResult({ items: [element('one'), element('two')], more: { deep: ['y'.repeat(90_000)] } });
  expect(text.length).toBeLessThanOrEqual(LIMIT);
  expect(JSON.parse(text)).toMatchObject({ items: expect.any(Array), more: { deep: [expect.stringMatching(/^y+…/)] } });
});
