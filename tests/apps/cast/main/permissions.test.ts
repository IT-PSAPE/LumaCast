import { describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_RENDERER_PERMISSIONS,
  installPermissionPolicy,
  isPermissionAllowed,
} from '../../../../apps/cast/main/permissions';

const trusted = (url: string) => url === 'file:///app/renderer/index.html';

function makeSession() {
  const handlers: {
    request?: (wc: unknown, permission: string, cb: (allow: boolean) => void, details: { requestingUrl: string }) => void;
    check?: (wc: unknown, permission: string, origin: string, details: { requestingUrl?: string }) => boolean;
    device?: () => boolean;
  } = {};
  return {
    handlers,
    session: {
      setPermissionRequestHandler: vi.fn((fn) => { handlers.request = fn; }),
      setPermissionCheckHandler: vi.fn((fn) => { handlers.check = fn; }),
      setDevicePermissionHandler: vi.fn((fn) => { handlers.device = fn; }),
    },
  };
}

describe('renderer permission policy', () => {
  it('allows only local-fonts, and only for trusted app URLs', () => {
    expect([...ALLOWED_RENDERER_PERMISSIONS]).toEqual(['local-fonts']);
    expect(isPermissionAllowed('local-fonts', 'file:///app/renderer/index.html', trusted)).toBe(true);
    expect(isPermissionAllowed('local-fonts', 'https://evil.example', trusted)).toBe(false);
    for (const permission of ['media', 'geolocation', 'notifications', 'midi', 'clipboard-read', 'display-capture', 'fullscreen']) {
      expect(isPermissionAllowed(permission, 'file:///app/renderer/index.html', trusted)).toBe(false);
    }
  });

  it('installs request, check and device handlers that deny by default', () => {
    const { session, handlers } = makeSession();
    const onDenied = vi.fn();
    installPermissionPolicy(session as never, trusted, onDenied);

    const callback = vi.fn();
    handlers.request!(null, 'media', callback, { requestingUrl: 'file:///app/renderer/index.html' });
    expect(callback).toHaveBeenLastCalledWith(false);
    expect(onDenied).toHaveBeenCalledWith('media');

    handlers.request!(null, 'local-fonts', callback, { requestingUrl: 'file:///app/renderer/index.html' });
    expect(callback).toHaveBeenLastCalledWith(true);

    expect(handlers.check!(null, 'local-fonts', 'file://', { requestingUrl: 'file:///app/renderer/index.html' })).toBe(true);
    expect(handlers.check!(null, 'media', 'file://', { requestingUrl: 'file:///app/renderer/index.html' })).toBe(false);
    expect(handlers.check!(null, 'local-fonts', 'https://evil.example', {})).toBe(false);
    expect(handlers.device!()).toBe(false);
  });
});
