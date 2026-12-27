import { describe, expect, it } from 'vitest';
import { parseRemoteStudioCommand, parseRemoteStudioState, type RemoteStudioChannel, type RemoteStudioState } from '@lumacast/stream-model';

const channel = (patch: Partial<RemoteStudioChannel> = {}): RemoteStudioChannel => (
  { id: 'replay', name: 'Replay buffer', state: 'on', message: null, startedAtMs: 1, canStart: true, ...patch }
);
const state = (patch: Partial<RemoteStudioState> = {}): RemoteStudioState => ({
  revision: 1, studioMode: true, previewSceneId: 'a', programSceneId: 'b', scenes: [{ id: 'a', name: 'A', sources: [] }],
  transition: { type: 'Fade', color: '#000000', durationMs: 300, active: false, types: ['Fade'] }, canTransition: true, mixer: [], channels: [channel()], ...patch,
});

describe('remote studio contract', () => {
  it.each([
    { type: 'chooseScene', sceneId: 'a' }, { type: 'transition', sceneId: 'a' },
    { type: 'setTransition', transitionType: 'Fade', color: '#a0B1c2', durationMs: 300 }, { type: 'setStudioMode', enabled: false },
    { type: 'setSourceVisible', sceneId: 'a', sourceId: 's', visible: true }, { type: 'setMixer', sourceId: 's', volume: 1.5, muted: true },
    { type: 'startChannel', channelId: 'youtube' }, { type: 'stopChannel', channelId: 'zoom' }, { type: 'saveReplay' },
  ])('keeps a $type command and drops what it does not know', (command) => {
    expect(parseRemoteStudioCommand({ ...command, extra: 'x' })).toEqual(command);
  });

  it.each([
    null, [], { type: 'other' }, { type: 'chooseScene', sceneId: '' }, { type: 'chooseScene', sceneId: 'x'.repeat(257) },
    { type: 'setTransition', transitionType: 'Fade', color: 'red', durationMs: 300 }, { type: 'setMixer', sourceId: 's' },
    { type: 'setMixer', sourceId: 's', volume: Number.NaN }, { type: 'setMixer', sourceId: 's', volume: 2.1 }, { type: 'startChannel', channelId: 'fax' },
  ])('refuses %j', (command) => { expect(parseRemoteStudioCommand(command)).toBeNull(); });

  it('accepts a state with or without the replay save flag, and nothing malformed', () => {
    expect(parseRemoteStudioState(state())).toEqual(state());
    expect(parseRemoteStudioState(state({ channels: [channel({ canSave: false })] }))).not.toBeNull();
    expect(parseRemoteStudioState(state({ channels: [channel({ canSave: 'yes' as never })] }))).toBeNull();
    expect(parseRemoteStudioState(state({ scenes: [{ id: 'a', name: 'n'.repeat(513), sources: [] }] }))).toBeNull();
    expect(parseRemoteStudioState(null)).toBeNull();
  });

  it('shows the rest of a host whose version has channels this one does not', () => {
    const older = state({ channels: [channel(), channel({ id: 'ndi' as never, name: 'NDI' }), channel({ id: 'custom' as never, name: 'Custom server' })] });
    expect(parseRemoteStudioState(older)?.channels.map(({ id }) => id)).toEqual(['replay']);
  });
});
