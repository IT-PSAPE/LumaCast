// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createPkce } from '../../../../packages/stream-host/src/oauth-support';

describe('OAuth sign-in support', () => {
  it('creates an S256 PKCE challenge from a high-entropy verifier', () => {
    const { verifier, challenge } = createPkce();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{40,60}$/);
    expect(challenge).toBe(createHash('sha256').update(verifier, 'ascii').digest('base64url'));
  });
});
