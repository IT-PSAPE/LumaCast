// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { AppSnapshot } from '@lumacast/protocol';
import { isSafeCastHistoryStep, type LiveHistoryTargets } from '../../../apps/cast/renderer/contexts/history-live-guard';

function project(): AppSnapshot {
  return {
    presentations: [{ id: 'deck', themeId: null }], lyrics: [],
    slides: [{ id: 'slide', notes: 'Intro', order: 0, presentationId: 'deck', lyricId: null, background: null, backgroundSource: 'local', width: 1920, height: 1080, kind: 'presentation' }],
    slideElements: [{ id: 'text', slideId: 'slide', type: 'text', payload: { text: 'Live' } }],
    mediaAssets: [{ id: 'live-media', src: 'live.jpg' }, { id: 'other-media', src: 'other.jpg' }],
    overlays: [{ id: 'overlay', name: 'Live overlay' }], stages: [{ id: 'stage', name: 'Live stage' }],
    presentationThemes: [], lyricThemes: [], overlayThemes: [], playlists: [{ id: 'playlist', name: 'Before' }],
    playlistEntries: [], cues: [], automations: [], triggerBindings: [],
  } as unknown as AppSnapshot;
}

const live: LiveHistoryTargets = {
  slideId: 'slide', overlayIds: ['overlay'], stageId: 'stage', mediaAssetIds: ['live-media'],
};

describe('Cast live history guard', () => {
  it('allows unrelated playlist and media edits while content is live', () => {
    const current = project();
    expect(isSafeCastHistoryStep(current, { ...current, playlists: [{ ...current.playlists[0], name: 'After' }] }, live)).toBe(true);
    expect(isSafeCastHistoryStep(current, { ...current, overlays: [{ ...current.overlays[0], name: 'Renamed' }] }, live)).toBe(true);
    expect(isSafeCastHistoryStep(current, { ...current, mediaAssets: current.mediaAssets.map((asset) =>
      asset.id === 'other-media' ? { ...asset, src: 'new.jpg' } : asset) }, live)).toBe(true);
  });

  it('blocks changes to a live slide, overlay, stage or armed media', () => {
    const current = project();
    const slideChange = { ...current, slideElements: [{ ...current.slideElements[0], payload: { ...current.slideElements[0].payload, text: 'Other' } }] } as AppSnapshot;
    const overlayChange = { ...current, overlays: [{ ...current.overlays[0], enabled: false }] };
    const stageChange = { ...current, stages: [{ ...current.stages[0], width: 900 }] };
    const mediaChange = { ...current, mediaAssets: [{ ...current.mediaAssets[0], src: 'new.jpg' }, current.mediaAssets[1]] };
    for (const target of [slideChange, overlayChange, stageChange, mediaChange]) {
      expect(isSafeCastHistoryStep(current, target, live)).toBe(false);
    }
    expect(isSafeCastHistoryStep(current, overlayChange, { ...live, slideId: null, stageId: null, mediaAssetIds: [] })).toBe(false);
  });

  it('guards notes, the next visible text and linked timers only where live bindings use them', () => {
    const current = project();
    current.slides.push({ ...current.slides[0], id: 'next', order: 1 }, { ...current.slides[0], id: 'last', order: 2 });
    current.slideElements.push({ ...structuredClone(current.slideElements[0]), id: 'other', slideId: 'next' });
    current.timers = [{ id: 'timer', durationSeconds: 30 }] as AppSnapshot['timers'];
    current.stages[0].elements = [{ type: 'group', payload: { children: [
      { type: 'text', payload: { binding: { kind: 'slide-notes' } } },
      { type: 'text', payload: { binding: { kind: 'next-slide-text' } } },
      { type: 'text', payload: { binding: { kind: 'timer', timerId: 'timer' } } },
    ] } }] as unknown as typeof current.slideElements;
    const changed = [structuredClone(current), structuredClone(current), structuredClone(current), structuredClone(current)];
    changed[0].slides[0].notes = 'Changed';
    changed[1].slides[2].order = 0.5;
    changed[2].slideElements[1].payload.visible = false;
    changed[3].timers![0].durationSeconds = 10;
    for (const target of changed) {
      expect(isSafeCastHistoryStep(current, target, live)).toBe(false);
      expect(isSafeCastHistoryStep(current, target, { ...live, stageId: null })).toBe(true);
    }
    const moved = structuredClone(current);
    moved.slideElements[1].x = 100;
    expect(isSafeCastHistoryStep(current, moved, live)).toBe(true);
  });

  it('protects the live lyric blank and the artwork inherited from its theme', () => {
    const current = project();
    current.lyrics = [{ id: 'song', themeId: 'blue', blankSlideMode: 'both' }] as AppSnapshot['lyrics'];
    current.lyricThemes = [{ id: 'blue', elements: [], background: { type: 'color', color: 'blue' } }] as unknown as AppSnapshot['lyricThemes'];
    const change = structuredClone(current);
    change.lyricThemes[0].background = { type: 'color', color: 'green' };
    const artwork = structuredClone(current);
    artwork.lyricThemes[0].elements.push({
      ...current.slideElements[0], type: 'shape', payload: { fillColor: 'blue', borderColor: 'black', borderWidth: 2, borderRadius: 0 },
    });
    const removed = structuredClone(current);
    removed.lyrics[0].blankSlideMode = 'none';
    for (const position of ['start', 'end']) {
      const blank = { ...live, slideId: `runtime:lyric:song:blank:${position}` };
      expect(isSafeCastHistoryStep(current, change, blank)).toBe(false);
      expect(isSafeCastHistoryStep(current, artwork, blank)).toBe(false);
      expect(isSafeCastHistoryStep(current, removed, blank)).toBe(false);
    }
  });

  it('ignores editor names, locks and timestamps without ignoring visibility', () => {
    const current = project();
    const target = structuredClone(current);
    target.slideElements[0].updatedAt = 'later';
    target.slideElements[0].payload.name = 'New name';
    target.slideElements[0].payload.locked = true;
    target.mediaAssets[0].name = 'Renamed';
    expect(isSafeCastHistoryStep(current, target, live)).toBe(true);
    target.slideElements[0].payload.visible = false;
    expect(isSafeCastHistoryStep(current, target, live)).toBe(false);
  });
});
