// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createNavigationPolicy } from '@lumacast/desktop';

describe('stream projector popup policy', () => {
  it('allows only the inherited-origin blank document as a projector popup', () => {
    const policy = createNavigationPolicy({ allowedPopupUrls: ['about:blank'] });
    expect(policy.isAllowedPopupUrl('about:blank')).toBe(true);
    for (const url of ['', 'about:blank?streamWindow=program', 'https://example.com/?streamWindow=program', 'file:///C:/Program%20Files/LumaStream/index.html', 'javascript:alert(1)']) {
      expect(policy.isAllowedPopupUrl(url)).toBe(false);
    }
  });
});
