// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AutomationTriggerEventDetail } from '@lumacast/automation';
import { createVideoRecovery } from '../../../packages/canvas/src/video-recovery';
import { watchMediaTriggers } from '../../../apps/cast/renderer/contexts/playback/media-triggers';
import { AUTOMATION_TRIGGER_EVENT } from '../../../apps/cast/renderer/utils/automation-events';

const fired: AutomationTriggerEventDetail[] = [];
const listen = (event: Event) => { fired.push((event as CustomEvent<AutomationTriggerEventDetail>).detail); };
beforeEach(() => { fired.length = 0; window.addEventListener(AUTOMATION_TRIGGER_EVENT, listen); });
afterEach(() => { window.removeEventListener(AUTOMATION_TRIGGER_EVENT, listen); vi.restoreAllMocks(); });

function element() {
  const video = document.createElement('video');
  return { video, say: (type: string, at = 0) => { video.currentTime = at; video.dispatchEvent(new Event(type)); } };
}

it('fires once for each time media starts from the top, and when it plays to the end', () => {
  const { video, say } = element();
  const stop = watchMediaTriggers(video, () => 'intro');
  say('playing');
  // Seeking back, a stall and each round of a loop say this too.
  say('playing', 0.2);
  say('playing', 30);
  expect(fired).toEqual([{ triggerType: 'media.started', sourceId: 'intro' }]);
  say('ended', 60);
  say('playing');
  expect(fired.map(({ triggerType }) => triggerType)).toEqual(['media.started', 'media.ended', 'media.started']);
  stop();
  say('ended', 60);
  expect(fired).toHaveLength(3);
});

it('leaves out carrying on part way, and an element with nothing in it', () => {
  const { video, say } = element();
  let asset: string | null = 'intro';
  watchMediaTriggers(video, () => asset);
  say('playing', 30);
  expect(fired).toEqual([]);
  // Other media in the same element.
  say('emptied');
  asset = 'outro';
  say('playing');
  expect(fired).toEqual([{ triggerType: 'media.started', sourceId: 'outro' }]);
  asset = null;
  say('ended');
  expect(fired).toHaveLength(1);
});

it('does not call it a start when a video loads its file again to get past an error', () => {
  for (const method of ['load', 'play'] as const) vi.spyOn(HTMLMediaElement.prototype, method).mockReturnValue(undefined as never);
  const { video, say } = element();
  const recovery = createVideoRecovery(video);
  watchMediaTriggers(video, () => 'intro');
  say('playing');
  video.currentTime = 0.4;
  recovery.resume();
  say('emptied', 0.4);
  say('loadeddata', 0.4);
  say('playing', 0.4);
  expect(fired).toHaveLength(1);
  say('emptied');
  say('playing');
  expect(fired).toHaveLength(2);
  recovery.dispose();
});
