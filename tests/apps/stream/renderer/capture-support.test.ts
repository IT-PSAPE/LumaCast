import { describe, expect, it } from 'vitest';
import {
  CaptureOperationCancelled, committedAudioSettingsFor, committedSourceFor, createKeyedLock, desktopRestoreConstraints, isCaptureOperationCancelled,
} from '../../../../apps/stream/renderer/features/capture/capture-support';
import { createDefaultProject, type StreamSource } from '../../../../apps/stream/shared/desktop-api';
import { createSource } from '../../../../apps/stream/renderer/shared/source-factory';
import { getOriginSourceId } from '../../../../apps/stream/renderer/source/source-runtime';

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

  it('uses root graph visibility for implicit lookup, including ancestor and scene-reference visibility', () => {
    const base = createDefaultProject();
    const child = createSource('color', base.output, 'Child');
    const hiddenGroup = {
      ...createSource('group', base.output, 'Hidden group'),
      visible: false,
      children: [child],
    };
    const referencedChild = createSource('color', base.output, 'Referenced child');
    const sceneReference = {
      ...createSource('scene', base.output, 'Hidden reference'),
      visible: false,
      referencedSceneId: 'referenced-scene',
    };
    const project = {
      ...base,
      scenes: [
        { ...base.scenes[0]!, sources: [hiddenGroup, sceneReference] },
        { id: 'referenced-scene', name: 'Referenced', sources: [referencedChild] },
      ],
    };

    expect(committedSourceFor(project, undefined, child.id)).toBeUndefined();
    expect(committedSourceFor(project, undefined, referencedChild.id)).toBeUndefined();
    expect(committedSourceFor({
      ...project,
      scenes: [{ ...project.scenes[0]!, sources: [{ ...hiddenGroup, visible: true }, sceneReference] }, project.scenes[1]!],
    }, undefined, child.id)?.id).toBe(child.id);
  });

  it('chooses the same stable owner for shared Program mixer settings independent of graph order', () => {
    const runtimeId = 'shared-media-runtime';
    const alias = (originSourceId: string, volume: number) => ({
      id: runtimeId,
      originSourceId,
      name: originSourceId,
      kind: 'media' as const,
      mediaKind: 'video' as const,
      assetId: 'shared-asset',
      assetExtension: 'mp4',
      visible: true,
      muted: false,
      volume,
      transform: { x: 0, y: 0, width: 100, height: 100 },
    });
    const zAlias = alias('origin-z', 0.2);
    const aAlias = alias('origin-a', 0.8);
    const projectWithAliases = (reverse: boolean) => {
      const project = createDefaultProject();
      const reference = {
        ...createSource('scene', project.output, 'Referenced scene'),
        referencedSceneId: 'referenced-scene',
      };
      const group = {
        id: 'group', name: 'Group', kind: 'group' as const, visible: true, muted: false, volume: 1,
        transform: { x: 0, y: 0, width: 100, height: 100 }, children: [zAlias],
      };
      const rootSources = reverse ? [reference, group] : [group, reference];
      const scenes = [
        { ...project.scenes[0]!, sources: rootSources },
        { id: 'referenced-scene', name: 'Referenced scene', sources: [aAlias] },
      ];
      return {
        ...project,
        scenes: reverse ? scenes.reverse() : scenes,
      };
    };
    const visibleOrigins = new Set(['origin-a', 'origin-z']);

    const forward = committedSourceFor(projectWithAliases(false), visibleOrigins, runtimeId);
    const reversed = committedSourceFor(projectWithAliases(true), visibleOrigins, runtimeId);

    expect(forward && getOriginSourceId(forward)).toBe('origin-a');
    expect(forward?.volume).toBe(0.8);
    expect(reversed && getOriginSourceId(reversed)).toBe('origin-a');
    expect(reversed?.volume).toBe(0.8);

    const hiddenReference = projectWithAliases(false);
    hiddenReference.scenes[0]!.sources[1]!.visible = false;
    expect(committedSourceFor(hiddenReference, undefined, runtimeId)?.volume).toBe(0.2);
  });

  it('derives mixer settings with defaults and gates browser audio on its flag', () => {
    expect(committedAudioSettingsFor(undefined, false)).toMatchObject({ volume: 1, muted: false, balance: 0, audioMonitoring: 'off', audioTracks: [1], programActive: false });
    const output = createDefaultProject().output;
    expect(createSource('media', output, 'Video', { mediaKind: 'video' }).audioMonitoring).toBe('monitor-and-output');
    expect(createSource('media', output, 'Audio', { mediaKind: 'audio' }).audioMonitoring).toBe('monitor-and-output');
    expect(createSource('microphone', output, 'New Mic').audioMonitoring).toBe('off');
    const legacyVideo = createSource('media', output, 'Clip', { mediaKind: 'video', audioMonitoring: undefined });
    expect(committedAudioSettingsFor(legacyVideo, true).audioMonitoring).toBe('monitor-and-output');
    const explicitlySilentVideo = { ...legacyVideo, audioMonitoring: 'off' as const };
    expect(committedAudioSettingsFor(explicitlySilentVideo, true).audioMonitoring).toBe('off');
    const microphone = createSource('microphone', createDefaultProject().output, 'Mic', { audioMonitoring: undefined });
    expect(committedAudioSettingsFor(microphone, true).audioMonitoring).toBe('off');
    const browser = { ...createSource('browser', createDefaultProject().output, 'B', { url: 'https://example.com' }), browserAudioEnabled: false };
    expect(committedAudioSettingsFor(browser, true).programActive).toBe(false);
    expect(committedAudioSettingsFor({ ...browser, browserAudioEnabled: true, volume: 0.5 }, true)).toMatchObject({ programActive: true, volume: 0.5 });
  });
});
