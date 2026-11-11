import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Source guard: a raw <button> with no text content must carry an accessible
// name (aria-label, aria-labelledby or title). Icon-only controls should use
// the ui icon button, which requires a label, but raw buttons exist in a few
// compound components.
const ROOT = join(__dirname, '../../../../apps/cast/renderer');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.tsx') ? [path] : [];
  });
}

describe('cast renderer icon-only buttons', () => {
  it('every raw <button> without text has an accessible name', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(ROOT)) {
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(/<button\b([^>]*?)>([\s\S]*?)<\/button>/g)) {
        const [, attrs, inner] = match;
        if (/aria-label|aria-labelledby|title=/.test(attrs)) continue;
        const text = inner.replace(/<[^>]+>/g, '').replace(/\{[^}]*\}/g, '').trim();
        if (text === '' && !/\{[^}]+\}/.test(inner.replace(/<[^>]+>/g, ''))) {
          offenders.push(`${file}:${source.slice(0, match.index).split('\n').length}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
