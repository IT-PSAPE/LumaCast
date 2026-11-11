import { describe, expect, it } from 'vitest';
import {
  CaptureOperationCancelled, committedAudioSettingsFor, committedSourceFor, createKeyedLock, desktopRestoreConstraints, isCaptureOperationCancelled,
} from '../../../../apps/stream/renderer/features/capture/capture-support';
import { createDefaultProject, type StreamSource } from '../../../../apps/stream/shared/desktop-api';
import { createSource } from '../../../../apps/stream/renderer/shared/source-factory';

describe('createKeyedLock', () => {
  it('runs operations for one key strictly in order, even after a failure', async () => {
    const withLock = createKeyedLock();
    const events: string[] = [];
    const first = withLock('a', async () => { events.push('first:start'); await new Promise((r) => setTimeout(r, 15)); events.push('first:end'); throw new Error('boom'); });
    const second = withLock('a', async () => { events.push('second'); return 2; });
    await expect(first).rejects.toThrow('boom');
    await expect(second).resolves.toBe(2);
    expect(events).toEqual(['first:start', 'first:end', 'second']);
  });

  it('does not serialise different keys', async () => {
    const withLock = createKeyedLock();
    const events: string[] = [];
    const slow = withLock('a', async () => { await new Promise((r) => setTimeout(r, 20)); events.push('a'); });
    await withLock('b', async () => { events.push('b'); });
    await slow;
    expect(events).toEqual(['b', 'a']);
  });
});

describe('CaptureOperationCancelled', () => {
  it('is recognised by isCaptureOperationCancelled only', () => {
    expect(isCaptureOperationCancelled(new CaptureOperationCancelled())).toBe(true);
    expect(isCaptureOperationCancelled(new Error('x'))).toBe(false);
  });
});

describe('desktopRestoreConstraints', () => {
  it('requests desktop video and optionally desktop audio for the source id', () => {
    const withAudio = desktopRestoreConstraints('screen:1', 30, 'motion', true) as { video: any; audio: any };
    expect(withAudio.video.mandatory).toMatchObject({ chromeMediaSourceId: 'screen:1', maxFrameRate: 30 });
    expect(withAudio.video.cursor).toBe('motion');
    expect(withAudio.audio.mandatory.chromeMediaSourceId).toBe('screen:1');
    expect(desktopRestoreConstraints('screen:1', 30, 'always', false).audio).toBe(false);
  });
});

describe('committed source selection', () => {
  function projectWith(source: StreamSource) {
    const project = createDefaultProject();
    return { ...project, scenes: [{ ...project.scenes[0]!, sources: [source] }] };
  }

  it('returns undefined without a committed project', () => {
    expect(committedSourceFor(null, undefined, 'x')).toBeUndefined();
  });

  it('honours the visible-origin filter when present, else the source visibility flag', () => {
    const project = projectWith({ ...createSource('color', createDefaultProject().output, 'C'), visible: false });
    const id = project.scenes[0]!.sources[0]!.id;
    expect(committedSourceFor(project, undefined, id)).toBeUndefined();
    expect(committedSourceFor(project, new Set([id]), id)?.id).toBe(id);
    expect(committedSourceFor(project, new Set(), id)).toBeUndefined();
  });

  it('derives mixer settings with defaults and gates browser audio on its flag', () => {
    expect(committedAudioSettingsFor(undefined, false)).toMatchObject({ volume: 1, muted: false, balance: 0, audioMonitoring: 'off', audioTracks: [1], programActive: false });
    const browser = { ...createSource('browser', createDefaultProject().output, 'B', { url: 'https://example.com' }), browserAudioEnabled: false };
    expect(committedAudioSettingsFor(browser, true).programActive).toBe(false);
    expect(committedAudioSettingsFor({ ...browser, browserAudioEnabled: true, volume: 0.5 }, true)).toMatchObject({ programActive: true, volume: 0.5 });
  });
});
