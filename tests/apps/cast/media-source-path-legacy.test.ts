import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { resolveLocalMediaSourcePath } from '../../../apps/cast/main/media-source-path';

let directory: string;
beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cast-legacy-source-')); });
afterEach(() => { fs.rmSync(directory, { recursive: true, force: true }); });

it('resolves legacy double-encoded paths without rewriting existing literal percent filenames', () => {
  const literal = path.join(directory, 'photo%20one.png');
  const decoded = path.join(directory, 'photo one.png');
  const src = `cast-media://${encodeURIComponent(literal)}`;
  fs.writeFileSync(literal, 'literal');
  fs.writeFileSync(decoded, 'decoded');
  expect(resolveLocalMediaSourcePath(src)).toBe(literal);
  fs.rmSync(literal);
  expect(resolveLocalMediaSourcePath(src)).toBe(decoded);
  fs.rmSync(decoded);
  expect(resolveLocalMediaSourcePath(src)).toBe(decoded);
  const malformedTwice = `cast-media://${encodeURIComponent(path.join(directory, 'photo%oops.png'))}`;
  expect(resolveLocalMediaSourcePath(malformedTwice)).toBe(path.join(directory, 'photo%oops.png'));
  const percent = `cast-media://${encodeURIComponent(path.join(directory, 'photo%.png'))}`;
  expect(resolveLocalMediaSourcePath(percent)).toBe(path.join(directory, 'photo%.png'));
});
