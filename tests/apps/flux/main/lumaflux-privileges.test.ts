import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LUMAFLUX_SCHEME, LUMAFLUX_SCHEME_PRIVILEGES } from '../../../../apps/flux/main/lumaflux-protocol';

// The viewer reads preview pixels for the histogram through an anonymous-CORS
// <img>; without `corsEnabled` Chromium taints the canvas. jsdom cannot show
// that, so the registration contract is pinned here instead.
describe('lumaflux scheme registration', () => {
  it('grants corsEnabled together with the privileges the preview URLs need', () => {
    expect(LUMAFLUX_SCHEME_PRIVILEGES).toMatchObject({ standard: true, secure: true, supportFetchAPI: true, corsEnabled: true });
  });

  it('registers the scheme with those privileges before app ready', () => {
    const source = readFileSync(path.resolve(__dirname, '../../../../apps/flux/main/index.ts'), 'utf8');
    const registration = source.indexOf('protocol.registerSchemesAsPrivileged');
    expect(registration).toBeGreaterThan(-1);
    expect(source.slice(registration, registration + 200)).toContain('scheme: LUMAFLUX_SCHEME');
    expect(source.slice(registration, registration + 200)).toContain('...LUMAFLUX_SCHEME_PRIVILEGES');
    expect(registration).toBeLessThan(source.indexOf('\n    .whenReady()'));
    expect(LUMAFLUX_SCHEME).toBe('lumaflux');
  });
});
