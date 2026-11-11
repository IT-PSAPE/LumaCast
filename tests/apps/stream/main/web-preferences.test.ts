// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createSecureWebPreferences, createNavigationPolicy } from '@lumacast/desktop';
import { createPreloadlessWebPreferences } from '../../../../apps/stream/main/web-preferences';

describe('stream web preferences', () => {
  it('preload-less windows share the main window posture without a preload', () => {
    const { preload: _preload, ...expected } = createSecureWebPreferences('/p.js');
    expect(createPreloadlessWebPreferences()).toEqual(expected);
    expect(createPreloadlessWebPreferences()).not.toHaveProperty('preload');
    expect(createPreloadlessWebPreferences()).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true });
  });

  it('allows only the inherited-origin blank document as a projector popup', () => {
    const policy = createNavigationPolicy({ allowedPopupUrls: ['about:blank'] });
    expect(policy.isAllowedPopupUrl('about:blank')).toBe(true);
    for (const url of ['', 'about:blank?streamWindow=program', 'https://example.com/?streamWindow=program', 'file:///C:/Program%20Files/LumaStream/index.html', 'javascript:alert(1)']) {
      expect(policy.isAllowedPopupUrl(url)).toBe(false);
    }
  });
});
