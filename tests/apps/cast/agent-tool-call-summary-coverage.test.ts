import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isToolCallSettled, summarizeToolCall, toolCallLabel, type ToolCallPart,
} from '@renderer/features/agent/chat/tool-call-summary';
import { formatRelativeTime, isConfigured } from '@renderer/features/agent/chat/agent-chat-format';
import { createDefaultAgentConfig } from '@lumacast/protocol';

function call(actionId: string, overrides: Partial<ToolCallPart> = {}): ToolCallPart {
  return {
    type: 'tool_call', callId: 'call', actionId, arguments: {}, status: 'succeeded', result: null,
    error: null, startedAt: null, finishedAt: null, ...overrides,
  };
}

afterEach(() => { vi.useRealTimers(); });

describe('tool call narration', () => {
  it('describes active, waiting and terminal actions without exposing raw arguments', () => {
    const base = call('playlist.create', { arguments: { name: 'Sunday', secret: 'hidden' } });
    expect(toolCallLabel({ ...base, status: 'pending' })).toBe('Creating playlist “Sunday”…');
    expect(toolCallLabel({ ...base, status: 'running' })).toBe('Creating playlist “Sunday”…');
    expect(toolCallLabel({ ...base, status: 'awaiting_permission' })).toBe('Waiting to create playlist “Sunday”…');
    expect(toolCallLabel(base)).toBe('Created playlist “Sunday”');
    expect(isToolCallSettled('awaiting_permission')).toBe(false);
    expect(isToolCallSettled('cancelled')).toBe(true);
    const longName = 'a'.repeat(45);
    expect(toolCallLabel({ ...base, arguments: { name: longName } })).toBe('Created playlist “' + 'a'.repeat(40) + '…”');
    expect(toolCallLabel({ ...base, arguments: ['unexpected'] })).toBe('Created playlist');
  });

  it('summarizes failures, user denials, safety interlocks and cancellations', () => {
    expect(summarizeToolCall(call('playlist.delete', { status: 'failed', error: 'Missing playlist' }))).toMatchObject({
      settled: 'Couldn’t delete playlist', detail: 'Missing playlist',
    });
    expect(summarizeToolCall(call('playlist.delete', { status: 'denied', error: 'Show interlock active' }))).toMatchObject({
      settled: 'Skipped deleting playlist', detail: 'Blocked by the show-safety interlock',
    });
    expect(summarizeToolCall(call('playlist.delete', { status: 'denied', error: 'User denied' })).detail).toBeNull();
    expect(toolCallLabel(call('playlist.delete', { status: 'cancelled' }))).toBe('Stopped deleting playlist');
    expect(toolCallLabel(call('edit.undo', { status: 'running' }))).toBe('Undoing…');
  });

  it('formats lists, searches, counts, and projected objects', () => {
    expect(summarizeToolCall(call('playlist.list', { result: [] }))).toMatchObject({ settled: 'Found no playlists', items: [] });
    expect(summarizeToolCall(call('playlist.list', { result: [{ name: 'Morning' }] }))).toMatchObject({ settled: 'Found 1 playlist', items: ['Morning'] });
    expect(summarizeToolCall(call('playlist.list', { result: [{ title: 'A' }, { label: 'B' }, null] }))).toMatchObject({
      settled: 'Found 3 playlists', items: ['A', 'B'],
    });
    expect(summarizeToolCall(call('project.search', { arguments: { query: 'hope' }, result: [{ name: 'Hope' }] }))).toMatchObject({
      active: 'Searching project for “hope”…', settled: 'Found 1 result for “hope”', items: ['Hope'],
    });
    expect(toolCallLabel(call('playlist.get'))).toBe('Found no playlist');
    expect(toolCallLabel(call('playlist.get', { result: { title: 'Sunday' } }))).toBe('Read playlist “Sunday”');
    expect(toolCallLabel(call('playlist.get', { result: {} }))).toBe('Read playlist');
    expect(toolCallLabel(call('playlist.get', { result: 'present' }))).toBe('Read playlist');
    expect(summarizeToolCall(call('project.getOverview', { result: { counts: { playlists: 1, mediaAssets: 3, slides: 0, cues: '4' } } }))).toMatchObject({
      settled: 'Read project overview', items: ['1 playlist', '3 media assets'],
    });
    expect(summarizeToolCall(call('project.getOverview', { result: [] }))).toMatchObject({ items: [] });
  });

  it('handles batches, toggle directions and unknown actions defensively', () => {
    expect(toolCallLabel(call('element.createMany', { arguments: { elements: [1, 2] } }))).toBe('Created 2 elements');
    expect(toolCallLabel(call('element.createMany', { arguments: { elements: [] } }))).toBe('Created no elements');
    expect(toolCallLabel(call('overlay.setEnabled', { arguments: { enabled: true } }))).toBe('Enabled overlay');
    expect(toolCallLabel(call('output.setEnabled', { arguments: { enabled: false }, status: 'running' }))).toBe('Disabling output…');
    expect(toolCallLabel(call('output.setEnabled', { arguments: { enabled: 'yes' }, status: 'failed' }))).toBe('Couldn’t toggle output');
    const unknown = call('future.action');
    expect(toolCallLabel(unknown)).toBe('Ran future.action');
    expect(toolCallLabel({ ...unknown, status: 'awaiting_permission' })).toBe('Waiting to run future.action…');
    expect(summarizeToolCall({ ...unknown, status: 'failed', error: 'Unavailable' })).toMatchObject({ settled: 'Couldn’t run future.action', detail: 'Unavailable' });
    expect(summarizeToolCall({ ...unknown, status: 'denied', error: 'interlock' })).toMatchObject({
      settled: 'Skipped running future.action', detail: 'Blocked by the show-safety interlock',
    });
    expect(toolCallLabel({ ...unknown, status: 'cancelled' })).toBe('Stopped running future.action');
  });
});

describe('chat display formatting', () => {
  it('requires a provider, model and matching credential', () => {
    const config = { ...createDefaultAgentConfig(), provider: 'openai' as const, model: 'gpt-4' };
    expect(isConfigured(null, [])).toBe(false);
    expect(isConfigured({ ...config, model: null }, [])).toBe(false);
    expect(isConfigured(config, [{ provider: 'anthropic', hasKey: true, keyHint: 'x' }])).toBe(false);
    expect(isConfigured(config, [{ provider: 'openai', hasKey: false, keyHint: null }])).toBe(false);
    expect(isConfigured(config, [{ provider: 'openai', hasKey: true, keyHint: 'x' }])).toBe(true);
  });

  it('formats recency across time units and clamps future dates', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
    expect(formatRelativeTime(ago(-100))).toBe('just now');
    expect(formatRelativeTime(ago(90))).toBe('2m ago');
    expect(formatRelativeTime(ago(7200))).toBe('2h ago');
    expect(formatRelativeTime(ago(172800))).toBe('2d ago');
    expect(formatRelativeTime(ago(1209600))).toBe('2w ago');
    expect(formatRelativeTime(ago(5184000))).toBe('2mo ago');
    expect(formatRelativeTime(ago(31536000))).toBe('1y ago');
  });
});
