import crypto from 'node:crypto';
import { digest } from './identity';

/** At most `limit` uses per window, counted per key and over all keys. */
export class RateLimiter {
  private readonly uses = new Map<string, number[]>();

  constructor(private readonly windowMs: number, private readonly perKey: number, private readonly total: number) {}

  take(key: string, now: number): boolean {
    let all = 0;
    for (const [entry, times] of this.uses) {
      const recent = times.filter((time) => now - time < this.windowMs);
      if (recent.length === 0) this.uses.delete(entry);
      else this.uses.set(entry, recent);
      all += recent.length;
    }
    const own = this.uses.get(key) ?? [];
    if (own.length >= this.perKey || all >= this.total) return false;
    this.uses.set(key, [...own, now]);
    return true;
  }
}

/** A signed request is good once, and only for a short time either side of when it was signed. */
export class ReplayGuard {
  private readonly seen = new Map<string, number>();
  private sweptAt = 0;

  constructor(private readonly windowMs: number, private readonly capacity: number) {}

  accept(sender: string, nonce: string, signedAt: number, now: number): boolean {
    if (!Number.isFinite(signedAt) || Math.abs(now - signedAt) > this.windowMs) return false;
    if (now - this.sweptAt > 1_000 || now < this.sweptAt) {
      this.sweptAt = now;
      for (const [key, expiry] of this.seen) if (expiry < now) this.seen.delete(key);
    }
    const key = `${sender}:${nonce}`;
    if (this.seen.has(key) || this.seen.size >= this.capacity) return false;
    this.seen.set(key, signedAt + this.windowMs);
    return true;
  }
}

export function sameToken(a: string, b: string): boolean {
  return crypto.timingSafeEqual(digest('compare', a), digest('compare', b));
}
