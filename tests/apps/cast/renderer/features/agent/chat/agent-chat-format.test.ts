import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultAgentConfig } from '@lumacast/protocol';
import { formatRelativeTime, isConfigured } from '@renderer/features/agent/chat/agent-chat-format';

afterEach(() => vi.useRealTimers());

describe('formatRelativeTime', () => {
  it('buckets elapsed time', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-31T12:00:00Z'));
    const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
    expect(formatRelativeTime(ago(10))).toBe('just now');
    expect(formatRelativeTime(ago(5 * 60))).toBe('5m ago');
    expect(formatRelativeTime(ago(3 * 3600))).toBe('3h ago');
    expect(formatRelativeTime(ago(2 * 86400))).toBe('2d ago');
    expect(formatRelativeTime(ago(14 * 86400))).toBe('2w ago');
  });
});

describe('isConfigured', () => {
  it('requires provider, model and a stored key for that provider', () => {
    const config = { ...createDefaultAgentConfig(), provider: 'openrouter' as const, model: 'x/y' };
    expect(isConfigured(null, [])).toBe(false);
    expect(isConfigured(config, [])).toBe(false);
    expect(isConfigured(config, [{ provider: 'openrouter', hasKey: true } as never])).toBe(true);
    expect(isConfigured(config, [{ provider: 'openrouter', hasKey: false } as never])).toBe(false);
  });
});
