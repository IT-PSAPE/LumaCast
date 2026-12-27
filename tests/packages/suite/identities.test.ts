import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SUITE_APPS } from '@lumacast/suite';

const read = (path: string): string => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

/** The registry key electron-builder gives a Windows installer: UUID v5 of the app id in its own namespace. */
function installerKey(appId: string): string {
  const namespace = Buffer.from('50e065bc313411e69bab38c9862bdaf3', 'hex');
  const hash = createHash('sha1').update(namespace).update(appId).digest().subarray(0, 16);
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  return hash.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}

// LumaCloud finds installed apps by these. A build that changes one of them is
// no longer recognised, and an old install of it becomes a stranger.
describe.each(SUITE_APPS.map((app) => [app.id, app] as const))('the identity of %s', (id, app) => {
  const builder = read(`apps/${id}/electron-builder.yml`);

  it('is the one its builds carry on macOS and Windows', () => {
    expect(/^appId: (.+)$/m.exec(builder)?.[1]).toBe(app.bundleId);
    expect(builder).not.toMatch(/^\s+guid:/m);
    expect(app.win.uninstallKey).toBe(installerKey(app.bundleId));
  });

  it('is the one its builds carry on Linux', () => {
    expect(/^\s+packageName: (.+)$/m.exec(builder)?.[1]).toBe(app.linux.debPackageName);
    expect(/artifactName: "(.+-linux\.\$\{ext\})"/.exec(builder)?.[1]?.includes('${arch}')).toBe(app.linux.appImageArch);
    // LumaCloud never looks for itself, and its package.json has no homepage.
    if (id !== 'cloud') expect(app.linux.debHomepages).toContain(JSON.parse(read(`apps/${id}/package.json`)).homepage);
  });
});

it("tells the retired Recast's Windows key from today's", () => {
  expect(installerKey('com.recast.app')).toBe('d66400ac-867b-590c-91fd-29179f84fe0e');
  expect(SUITE_APPS.map((app) => app.win.uninstallKey)).not.toContain(installerKey('com.recast.app'));
});
