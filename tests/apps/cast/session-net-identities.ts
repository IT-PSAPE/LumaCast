import crypto from 'node:crypto';
import type { SessionIdentity } from '../../../apps/cast/main/session/identity';

// Loaded by the mock of `identity`, so it cannot import anything that uses that.

export const seeded: { random: () => number } = { random: Math.random };

/** The key, and with it the id that decides ties, comes from the seed. */
export function withSeededIdentities<T extends { memberIdOf(publicKey: string): string }>(actual: T): T {
  const createIdentity = (): SessionIdentity => {
    const secret = Buffer.from(Array.from({ length: 32 }, () => Math.floor(seeded.random() * 256)));
    const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), secret]);
    const privateKey = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
    const publicKey = crypto.createPublicKey(privateKey).export({ format: 'jwk' }).x!;
    return { id: actual.memberIdOf(publicKey), publicKey, privateKey };
  };
  return { ...actual, createIdentity };
}
