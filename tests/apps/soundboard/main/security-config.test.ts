import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { allowDevWebSocket } from '../../../../apps/soundboard/script/dev-csp';
import { denyAllPermissions } from '../../../../apps/soundboard/main/permissions';

const html = readFileSync(path.resolve(process.cwd(), 'apps/soundboard/renderer/index.html'), 'utf8');

describe('soundboard security configuration', () => {
  it('ships a production CSP without any websocket allowance', () => {
    expect(html).toContain("connect-src 'self';");
    expect(html).not.toContain('ws:');
  });

  it('ships a production CSP whose styles come only from same-origin files', () => {
    expect(html).toContain("style-src 'self';");
    expect(html).not.toContain('unsafe-inline');
    expect(html).not.toContain('unsafe-eval');
  });

  it('relaxes the CSP only through the dev transform', () => {
    const dev = allowDevWebSocket(html);
    expect(dev).toContain("connect-src 'self' ws://localhost:*;");
    expect(dev).toContain("style-src 'self' 'unsafe-inline';");
  });

  it('denies every permission request and check', () => {
    const session = { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() };
    denyAllPermissions(session);
    const callback = vi.fn();
    session.setPermissionRequestHandler.mock.calls[0][0]({}, 'media', callback);
    expect(callback).toHaveBeenCalledWith(false);
    expect(session.setPermissionCheckHandler.mock.calls[0][0]()).toBe(false);
  });
});
