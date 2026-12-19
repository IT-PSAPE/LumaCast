import { expect, it } from 'vitest';
import type { StreamSource } from '@lumacast/stream-model';
import { currentSourceSlideIndex, navigateSlidePlayback, resetSlidePlaybackStore, setSlidePlaybackActive } from '../../../packages/stream-studio/src/source/slideshow';
import { pauseRecordingChannels, resumeRecordingChannels } from '../../../packages/stream-studio/src/output/recording-controls';

it('freezes slides off Program and resets them on re-entry when configured', () => {
  const source: StreamSource = { id: crypto.randomUUID(), name: 'Slides', kind: 'slideshow',
    visible: true, muted: false, volume: 1, transform: { x: 0, y: 0, width: 10, height: 10 },
    slideshowImages: ['a', 'b', 'c'].map((assetId) => ({ assetId, assetExtension: 'png', name: assetId })),
    slideshowAutoAdvance: true, slideshowIntervalSeconds: 2, restartPlaybackWhenActive: true };
  try {
    setSlidePlaybackActive(source, true, undefined, 0);
    expect(currentSourceSlideIndex(source, 2500)).toBe(1);
    setSlidePlaybackActive(source, false, undefined, 2500);
    expect(currentSourceSlideIndex(source, 9000)).toBe(1);
    setSlidePlaybackActive(source, true, undefined, 9000);
    expect(currentSourceSlideIndex(source, 9000)).toBe(0);
    navigateSlidePlayback(source, 'next', 9000);
    expect(currentSourceSlideIndex(source, 15000)).toBe(1);
  } finally { resetSlidePlaybackStore(); }
});

it('rolls back earlier recording channels when pausing a later one fails', () => {
  const first = {
    state: 'recording' as RecordingState,
    pause() { this.state = 'paused'; },
    resume() { this.state = 'recording'; },
    stop() { this.state = 'inactive'; },
  };
  const second = { ...first, pause() { throw new Error('Device failed'); } };
  expect(pauseRecordingChannels([{ recorder: first }, { recorder: second }])).toBe(false);
  expect(first.state).toBe('recording');
  expect(resumeRecordingChannels([{ recorder: first }])).toBe(false);
});
