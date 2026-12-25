import { describe, expect, it } from 'vitest';
import { isToolCallSettled, sentenceText, VERB_FORMS, type ToolCallPart } from '@lumacast/agent-chat';
import { ACTION_METADATA } from '@lumacast/commands';
import type { AgentCredentialStatus, AgentToolCallStatus } from '@lumacast/agent-model';
import type { AppSnapshot } from '@lumacast/protocol';
import { castAgentApp } from '@renderer/features/agent/cast-agent-app';
import {
  approvalQuestion, summarizeToolCall,
} from '@renderer/features/agent/tool-call-summary';
import {
  formatCount, formatDuration, formatThreadTime, groupThreadsByDay, isConfigured, threadDay,
} from '../../../packages/agent-chat/src/chat/agent-chat-format';

const slide = (id: string, order: number, owner: object) => ({ id, order, presentationId: null, lyricId: null, ...owner });
const snapshot = {
  presentations: [{ id: 'talk', title: 'Welcome' }],
  lyrics: [{ id: 'song', title: 'Morning Light' }],
  slides: [
    slide('s1', 0, { lyricId: 'song' }), slide('s2', 1, { lyricId: 'song' }), slide('s9', 8, { presentationId: 'talk' }),
    slide('drawn', 0, { overlayId: 'lower' }),
  ],
  slideElements: [{ id: 'e1', slideId: 's1' }, { id: 'e2', slideId: 's2' }, { id: 'e3', slideId: 'drawn' }],
  playlists: [{ id: 'sunday', name: 'Sunday' }],
  playlistEntries: [{ id: 'row', kind: 'separator', playlistId: 'sunday', label: 'Worship' }],
  overlays: [{ id: 'lower', name: 'Lower Third' }], mediaAssets: [{ id: 'sky', name: 'Sky.mp4' }],
} as unknown as AppSnapshot;
const names = { snapshot, selectedSlideId: 's9' };

function call(actionId: string, args: unknown = {}, overrides: Partial<ToolCallPart> = {}): ToolCallPart {
  return {
    type: 'tool_call', callId: 'call', actionId, arguments: args as ToolCallPart['arguments'], status: 'succeeded',
    result: null, error: null, startedAt: null, finishedAt: null, ...overrides,
  };
}
const say = (actionId: string, args: unknown = {}, overrides: Partial<ToolCallPart> = {}) =>
  sentenceText(summarizeToolCall(call(actionId, args, overrides), names).sentence);

describe('step sentences', () => {
  it('names the real things and puts them on chips', () => {
    expect(summarizeToolCall(call('element.updateMany', {
      inputs: [{ id: 'e1', payload: { text: 'One' } }, { id: 'e2', payload: { text: 'Two' } }],
    }), names)).toMatchObject({ icon: 'text', sentence: ['Changed text in ', { kind: 'lyric', name: 'Morning Light' }, ' on 2 slides'] });
    expect(summarizeToolCall(call('slide.create', { presentationId: 'talk' }, { result: { rows: [{ label: 'Slide 10' }] } }), names))
      .toMatchObject({ icon: 'add', sentence: ['Added ', { kind: 'slide', name: 'Slide 10' }, ' at the end'] });
    expect(summarizeToolCall(call('slide.take'), names)).toMatchObject({ icon: 'live', sentence: ['Took ', { name: 'Slide 9' }, ' live'] });
    expect(say('item.get', { ref: { type: 'lyric', id: 'song' } }, { result: {} })).toBe('Read Morning Light');
    // An overlay is one slide, which nobody knows as "Slide 1".
    expect(say('element.update', { id: 'e3', payload: { text: 'Hi' } })).toBe('Changed text on Lower Third');
    expect(say('playlist.moveRow', { rowId: 'row' })).toBe('Moved Worship');
    expect(say('media.import', { path: '/Users/someone/Desktop/loop.mp4' })).toBe('Imported loop.mp4');
  });

  it('says what it looks at', () => {
    expect(say('slide.renderContactSheet', { itemRef: { type: 'lyric', id: 'song' } })).toBe('Looked at the slides of Morning Light');
    expect(say('slide.renderContactSheet', { slideIds: ['s1', 's2'] })).toBe('Looked at 2 slides in Morning Light');
    expect(say('preview.render', { items: [{ type: 'overlay', id: 'lower' }] })).toBe('Looked at Lower Third');
    expect(say('preview.render', { items: [{ type: 'media', id: 'sky' }, { type: 'media', id: 'gone' }] })).toBe('Looked at 2 media files');
    expect(say('preview.render', { items: [{ type: 'overlay', id: 'lower' }, { type: 'media', id: 'sky' }] })).toBe('Looked at Lower Third and Sky.mp4');
    expect(say('preview.render', { items: [{ type: 'overlay', id: 'gone' }, { type: 'media', id: 'sky' }, { type: 'media', id: 'sky' }, { type: 'media', id: 'sky' }] })).toBe('Looked at 1 overlay and 3 media files');
    expect(approvalQuestion('preview.render', { items: [{ type: 'overlay', id: 'lower' }, { type: 'media', id: 'sky' }] }, names)).toBe('Look at Lower Third and Sky.mp4?');
    expect(approvalQuestion('preview.render', { items: [{ type: 'theme', id: 'gone' }] }, names)).toBe('Look at 1 theme?');
    expect(summarizeToolCall(call('output.getLive'), names)).toMatchObject({ icon: 'look', sentence: ['Looked at what is live'] });
    expect(say('output.getLive', { screen: 'stage' })).toBe('Looked at the stage screen');
    expect(say('timer.list', {}, { result: [{ name: 'Countdown' }] })).toBe('Found 1 timer');
  });

  it('uses the old name in a rename that already happened', () => {
    expect(say('playlist.rename', { id: 'sunday', name: 'Evening' }, { status: 'running' })).toBe('Renaming Sunday to “Evening”');
    expect(say('playlist.rename', { id: 'sunday', name: 'Evening' }, { result: { rows: [{ label: 'Name', before: 'Morning', after: 'Evening' }] } }))
      .toBe('Renamed Morning to “Evening”');
  });

  it.each<[AgentToolCallStatus, string]>([
    ['pending', 'Deleting Sunday'], ['running', 'Deleting Sunday'], ['awaiting_permission', 'Delete Sunday'],
    ['succeeded', 'Deleted Sunday'], ['failed', 'Couldn’t delete Sunday'], ['denied', 'Skipped deleting Sunday'], ['cancelled', 'Stopped deleting Sunday'],
  ])('says a %s step in the right tense', (status, sentence) => {
    expect(say('playlist.delete', { id: 'sunday' }, { status })).toBe(sentence);
  });

  it('falls back to plain words when an id leads nowhere or the shape is unknown', () => {
    expect(say('playlist.delete', { id: 'gone' })).toBe('Deleted playlist');
    expect(say('playlist.delete', { id: 'gone' }, { result: { rows: [{ label: 'Old list' }] } })).toBe('Deleted Old list');
    expect(say('slide.take', null, {})).toBe('Took slide 9 live');
    expect(sentenceText(summarizeToolCall(call('playlist.delete', { id: 'sunday' }), { snapshot: null }).sentence)).toBe('Deleted playlist');
    expect(say('playlist.create', ['unexpected'])).toBe('Created playlist');
    expect(say('playlist.create', { name: 'a'.repeat(45) })).toBe(`Created “${'a'.repeat(40)}…”`);
    expect(say('overlay.setEnabled', { enabled: true, overlayId: 'lower' })).toBe('Enabled Lower Third');
    expect(say('output.setEnabled', { enabled: 'yes' }, { status: 'failed' })).toBe('Couldn’t toggle output');
    expect(say('future.action')).toBe('Ran future.action');
  });

  it('knows how to conjugate the first word of every action title', () => {
    const verbs = Object.keys(ACTION_METADATA).map((id) => sentenceText(
      summarizeToolCall(call(id, {}, { status: 'awaiting_permission' }), { snapshot: null }).sentence,
    ).split(' ')[0]);
    expect([...new Set(verbs)].filter((verb) => !(verb in VERB_FORMS))).toEqual([]);
  });
});

describe('step results', () => {
  it('says what a lookup found', () => {
    expect(say('playlist.list', {}, { result: [] })).toBe('Found no playlists');
    expect(summarizeToolCall(call('playlist.list', {}, { result: [{ title: 'A' }, { label: 'B' }, null] }), names))
      .toMatchObject({ sentence: ['Found 3 playlists'], rows: [{ label: 'A' }, { label: 'B' }] });
    expect(say('playlist.get')).toBe('Found no playlist');
    expect(say('project.search', { query: 'hope' }, { result: [] })).toBe('Found nothing for “hope”');
    expect(say('project.search', { query: 'hope' }, { result: [{ slideId: 's2', name: 'Verse' }] })).toBe('Found slide 2 in Morning Light');
    expect(summarizeToolCall(call('project.getOverview', {}, { result: { counts: { playlists: 1, mediaAssets: 3, slides: 0, cues: '4' } } }), names).rows)
      .toEqual([{ label: '1 playlist' }, { label: '3 media assets' }]);
  });

  it('shows what changed, or what went in, and stays short', () => {
    const rows = Array.from({ length: 9 }, (_, index) => ({ label: `Slide ${index + 1}`, before: 'teh', after: 'the' }));
    const summary = summarizeToolCall(call('element.updateMany', {}, { result: { rows } }), names);
    expect(summary.rows).toHaveLength(6);
    expect(summary.hiddenRows).toBe(3);
    expect(summary.rows[0]).toEqual({ label: 'Slide 1', before: 'teh', after: 'the' });
    expect(summarizeToolCall(call('slide.updateNotes', { slideId: 's1', notes: 'n'.repeat(200) }), names).rows)
      .toEqual([{ label: 'Notes', after: `${'n'.repeat(80)}…` }]);
  });

  it('explains a failure, but not the person’s own Block', () => {
    const error = (status: AgentToolCallStatus, message: string) => summarizeToolCall(call('playlist.delete', {}, { status, error: message }), names).error;
    expect(error('failed', 'Missing playlist')).toBe('Missing playlist');
    expect(error('denied', 'Not allowed in Settings.')).toBe('Not allowed in Settings.');
    expect(error('denied', 'Denied by the user.')).toBeNull();
    expect(error('succeeded', 'ignored')).toBeNull();
  });

  it('tells steps that are over and steps that changed something apart', () => {
    expect(isToolCallSettled('awaiting_permission')).toBe(false);
    expect(isToolCallSettled('cancelled')).toBe(true);
    expect(castAgentApp.riskOf('playlist.list')).toBe('read');
    expect(castAgentApp.riskOf('playlist.delete')).toBe('destructive');
    expect(castAgentApp.riskOf('future.action')).toBeNull();
  });
});

it('asks a plain question', () => {
  expect(approvalQuestion('slide.take', {}, names)).toBe('Take slide 9 live?');
  expect(approvalQuestion('slide.jumpTo', { index: 3 }, names)).toBe('Take slide 4 live?');
  expect(approvalQuestion('playlist.delete', { id: 'sunday' }, names)).toBe('Delete Sunday?');
  expect(approvalQuestion('playlist.delete', { id: 'gone' }, { snapshot: null })).toBe('Delete playlist?');
});

describe('chat display formatting', () => {
  it('needs a model and a provider that is connected, by key or by app', () => {
    const status = (connection: AgentCredentialStatus['connection']) =>
      [{ provider: 'openai', connection, hasKey: connection === 'key', keyHint: null, keyRejected: false, app: null }] as AgentCredentialStatus[];
    const choice = { provider: 'openai' as const, model: 'gpt-4' };
    expect(isConfigured({ provider: null, model: null }, status('key'))).toBe(false);
    expect(isConfigured({ ...choice, model: null }, status('key'))).toBe(false);
    expect(isConfigured({ ...choice, provider: 'anthropic' }, status('key'))).toBe(false);
    expect(isConfigured(choice, status(null))).toBe(false);
    expect(isConfigured(choice, status('key'))).toBe(true);
    expect(isConfigured(choice, status('app'))).toBe(true);
  });

  it('groups chats by the calendar and gives older ones a date', () => {
    const now = new Date(2026, 5, 10, 1, 0);
    const at = (...parts: [number, number, number, number, number]) => new Date(...parts).toISOString();
    const today = at(2026, 5, 10, 0, 41);
    const lateYesterday = at(2026, 5, 9, 23, 0);
    const older = at(2025, 11, 24, 9, 0);
    expect([today, lateYesterday, older].map((iso) => threadDay(iso, now))).toEqual(['Today', 'Yesterday', 'Earlier']);
    const thread = (updatedAt: string) => ({ id: updatedAt, title: '', createdAt: updatedAt, updatedAt, messageCount: 0, provider: null, model: null });
    expect(groupThreadsByDay([thread(today), thread(older)], now).map((group) => group.day)).toEqual(['Today', 'Earlier']);
    expect(formatThreadTime(today, { now })).toMatch(/12:41/);
    expect(formatThreadTime(lateYesterday, { now, withDay: true })).toMatch(/^Yesterday, .*11:00|^Yesterday, 23:00/);
    expect(formatThreadTime(older, { now })).toMatch(/2025/);
  });

  it('counts and times in words', () => {
    expect(formatCount(1, 'step')).toBe('1 step');
    expect(formatCount(4, 'step')).toBe('4 steps');
    expect([20, 6_100, 65_000].map(formatDuration)).toEqual(['1s', '6s', '1m 5s']);
  });
});
