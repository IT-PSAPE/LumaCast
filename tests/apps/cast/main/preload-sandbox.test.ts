import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const mainDir = path.resolve(__dirname, '../../../../apps/cast/main');

describe('main window sandbox (ADR-0007)', () => {
  it('enables the renderer sandbox', () => {
    const source = readFileSync(path.join(mainDir, 'index.ts'), 'utf8');
    expect(source).toMatch(/sandbox:\s*true/);
    expect(source).not.toMatch(/sandbox:\s*false/);
  });

  it('keeps the preload free of Node built-ins and non-electron runtime requires', () => {
    const source = readFileSync(path.join(mainDir, 'preload.ts'), 'utf8');
    expect(source).not.toMatch(/from\s+'node:/);
    expect(source).not.toMatch(/require\(/);
    expect(source).not.toMatch(/\b(?:Buffer|__dirname|process\.(?!platform))/);
    const electronImport = /import\s*\{([^}]*)\}\s*from\s*'electron'/.exec(source);
    const names = electronImport![1]!.split(',').map((n) => n.replace('type ', '').trim());
    expect(names.sort()).toEqual(['IpcRendererEvent', 'contextBridge', 'ipcRenderer', 'webUtils']);
  });
});
