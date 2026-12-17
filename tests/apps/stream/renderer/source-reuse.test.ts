import { describe, expect, it, vi } from 'vitest';
import { decodeSource, duplicateProject } from '@lumacast/stream-host';
import {
  cloneSceneSource, createSource, createSourceOccurrence, defaultTransform, duplicateSource, getOriginSourceId, getSourceRuntimeId, toRuntimeSource,
} from '@lumacast/stream-studio';
import { createDefaultProject } from '@lumacast/stream-model';

// The studio entry loads the audio mixer, which needs browser AudioWorklet classes and Vite-only asset imports this node test never uses.
vi.mock('../../../../packages/stream-studio/src/audio/audio-mixer', () => ({ AudioMixerEngine: class {} }));

describe('Add Existing source placement', () => {
  const output = createDefaultProject().output;

  it('shares a camera input with new placement, visibility, filters and mix settings', () => {
    const original = createSource('camera', output, 'Presenter', {
      deviceId: 'camera-1', captureAudioEnabled: true, audioDeviceId: 'mic-1',
      visible: false, locked: true, muted: true, volume: 0.3,
      transform: { x: 0, y: 0, width: output.baseWidth, height: output.baseHeight },
      crop: { top: 10, left: 10, right: 10, bottom: 10 }, audioTracks: [2],
    });
    const added = decodeSource(createSourceOccurrence(original, output));

    expect(added.id).not.toBe(original.id);
    expect(added).toMatchObject({
      name: 'Presenter', visible: true, locked: false, muted: false, volume: 1, audioTracks: [1],
      deviceId: 'camera-1', captureAudioEnabled: true, audioDeviceId: 'mic-1',
      transform: defaultTransform('camera', output),
    });
    expect(added.crop).toBeUndefined();
    expect(getSourceRuntimeId(added)).toBe(getSourceRuntimeId(original));
    expect(getOriginSourceId(toRuntimeSource(added))).toBe(added.id);
    expect(getSourceRuntimeId(createSourceOccurrence(added, output)!)).toBe(getSourceRuntimeId(original));
    expect(getSourceRuntimeId({ ...added, deviceId: 'camera-2' })).not.toBe(getSourceRuntimeId(original));
    expect(getSourceRuntimeId(duplicateSource(added))).not.toBe(getSourceRuntimeId(original));
    expect(getSourceRuntimeId(cloneSceneSource(added))).not.toBe(getSourceRuntimeId(original));
  });

  it('maintains shared desktop capture ownership in a duplicated collection', () => {
    const project = createDefaultProject();
    const original = createSource('display', output, 'Display', { captureId: 'screen:1' });
    const added = createSourceOccurrence(original, output)!;
    project.scenes[0]!.sources = [original];
    project.scenes.push({ id: 'another-scene', name: 'Another scene', sources: [added] });

    const duplicated = duplicateProject(project);
    const copiedOriginal = duplicated.scenes[0]!.sources[0]!;
    const copiedAlias = duplicated.scenes[1]!.sources[0]!;
    expect(getSourceRuntimeId(added)).toBe(getSourceRuntimeId(original));
    expect(getSourceRuntimeId(copiedAlias)).toBe(getSourceRuntimeId(copiedOriginal));
    expect(getSourceRuntimeId(copiedAlias)).not.toBe(getSourceRuntimeId(original));
  });

  it('reuses video and presentation assets with fresh playback options and placement', () => {
    const original = createSource('media', output, 'Demo', {
      mediaKind: 'video', assetId: crypto.randomUUID(), assetExtension: 'mp4', loop: true,
      restartPlaybackWhenActive: true, showNothingWhenPlaybackEnds: false,
      transform: { x: 15, y: 25, width: 100, height: 100 },
    });
    const added = createSourceOccurrence(original, output)!;
    expect(getSourceRuntimeId(added)).toBe(getSourceRuntimeId(original));
    expect(added).toMatchObject({
      transform: defaultTransform('media', output, 'video'), loop: false,
      restartPlaybackWhenActive: false, showNothingWhenPlaybackEnds: true,
    });

    const page = { assetId: crypto.randomUUID(), assetExtension: 'png', name: 'Title' };
    const presentation = createSource('presentation', output, 'Deck', { presentationSlides: [page, page], slideIndex: 1 });
    const addedPresentation = createSourceOccurrence(presentation, output)!;
    expect(addedPresentation.slideIndex).toBe(0);
    expect(addedPresentation.presentationSlides).toEqual(presentation.presentationSlides);
    expect(addedPresentation.presentationSlides).not.toBe(presentation.presentationSlides);
  });
});
