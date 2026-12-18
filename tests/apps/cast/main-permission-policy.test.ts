import { describe, expect, it, vi } from 'vitest';
import { installPermissionPolicy, isPermissionAllowed } from '../../../apps/cast/main/permissions';

type Details = { requestingUrl: string; isMainFrame: boolean; mediaTypes?: readonly string[] };
type RequestHandler = (contents: object, permission: string, callback: (allowed: boolean) => void, details: Details) => void;
type CheckHandler = (contents: object | null, permission: string, origin: string, details: Partial<Details>) => boolean;
type DeviceHandler = () => boolean;

describe('renderer permission policy', () => {
  it('grants only local fonts to trusted pages', () => {
    const trusted = (url: string) => url === 'app://trusted';
    expect(isPermissionAllowed('local-fonts', 'app://trusted', trusted)).toBe(true);
    expect(isPermissionAllowed('local-fonts', 'https://other', trusted)).toBe(false);
    expect(isPermissionAllowed('camera', 'app://trusted', trusted)).toBe(false);
  });

  it('installs request, check and device handlers with a scoped extension', () => {
    const session = {
      setPermissionRequestHandler: vi.fn<(handler: RequestHandler) => void>(),
      setPermissionCheckHandler: vi.fn<(handler: CheckHandler) => void>(),
      setDevicePermissionHandler: vi.fn<(handler: DeviceHandler) => void>(),
    };
    const denied = vi.fn();
    const extension = {
      request: vi.fn((_contents: object, permission: string, details: Details) =>
        permission === 'microphone' && details.requestingUrl === 'app://trusted' && details.isMainFrame),
      check: vi.fn((_contents: object, permission: string, details: Partial<Details>) =>
        permission === 'microphone' && details.requestingUrl === 'app://trusted' && !!details.isMainFrame),
    };
    installPermissionPolicy(session as never, (url) => url === 'app://trusted', denied, extension as never);
    const request = session.setPermissionRequestHandler.mock.calls[0][0];
    const check = session.setPermissionCheckHandler.mock.calls[0][0];
    const device = session.setDevicePermissionHandler.mock.calls[0][0];
    const contents = {};
    const trusted = { requestingUrl: 'app://trusted', isMainFrame: true };
    const callback = vi.fn();
    request(contents, 'local-fonts', callback, trusted);
    expect(callback).toHaveBeenLastCalledWith(true);
    expect(extension.request).not.toHaveBeenCalled();
    request(contents, 'microphone', callback, trusted);
    expect(callback).toHaveBeenLastCalledWith(true);
    request(contents, 'camera', callback, trusted);
    expect(callback).toHaveBeenLastCalledWith(false);
    expect(denied).toHaveBeenCalledWith('camera');
    request(contents, 'microphone', callback, { ...trusted, isMainFrame: false });
    expect(callback).toHaveBeenLastCalledWith(false);
    expect(check(contents, 'local-fonts', 'app://trusted', { isMainFrame: true })).toBe(true);
    expect(check(contents, 'local-fonts', 'app://trusted', { requestingUrl: 'https://other' })).toBe(false);
    expect(check(contents, 'microphone', '', trusted)).toBe(true);
    expect(check(null, 'microphone', '', trusted)).toBe(false);
    expect(device()).toBe(false);
  });

  it('denies unknown permissions without an extension', () => {
    let request: RequestHandler | undefined;
    let check: CheckHandler | undefined;
    installPermissionPolicy({
      setPermissionRequestHandler: (handler: RequestHandler) => { request = handler; },
      setPermissionCheckHandler: (handler: CheckHandler) => { check = handler; },
      setDevicePermissionHandler: () => {},
    } as never, () => true);
    const callback = vi.fn();
    request!({}, 'notifications', callback, { requestingUrl: 'app://trusted', isMainFrame: true });
    expect(callback).toHaveBeenCalledWith(false);
    expect(check!({}, 'notifications', '', { isMainFrame: true })).toBe(false);
  });
});
