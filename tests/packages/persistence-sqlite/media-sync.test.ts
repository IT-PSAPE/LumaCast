import { describe, expect, it } from 'vitest';
import { createTestRepository } from '@lumacast/persistence-sqlite';
import type { MediaSyncSchedule } from '@lumacast/automation';

describe('media marker schedules', () => {
  it('round-trips linked audio and video independently, rejecting mismatched assets and slides', () => {
    const { repository, close } = createTestRepository({ seed: false });
    try {
      const add = (type: 'audio' | 'video' | 'image') =>
        repository.createMediaAsset({ name: type, src: '/media/' + type, type }).upserts.mediaAssets![0]!.id;
      const videoAssetId = add('video');
      const audioAssetId = add('audio');
      const image = add('image');
      const deck = repository.createItem({ type: 'presentation', title: 'Intro' });
      const slideId = deck.patch.upserts.slides![0]!.id;
      const base = {
        itemRef: { type: 'presentation' as const, id: deck.itemId }, enabled: true,
        markers: [{ id: 'first', timeMs: 20, slideId }],
      };
      const video: MediaSyncSchedule = { ...base, id: 'video:' + videoAssetId, kind: 'video-sync', videoAssetId };
      const audio: MediaSyncSchedule = { ...base, id: 'audio:' + audioAssetId, kind: 'audio-sync', audioAssetId };
      const stamps = { createdAt: expect.any(String) as string, updatedAt: expect.any(String) as string };
      expect(repository.savePlaybackSchedule(audio).upserts.playbackSchedules).toEqual([{ ...audio, ...stamps }]);
      expect(repository.savePlaybackSchedule(video).upserts.playbackSchedules).toEqual([{ ...video, ...stamps }]);
      expect(repository.listPlaybackSchedules()).toEqual(expect.arrayContaining([video, audio]));
      for (const id of [audioAssetId, image, 'missing']) {
        expect(() => repository.savePlaybackSchedule({ ...video, id: 'video:' + id, videoAssetId: id })).toThrow(/video asset/);
      }
      expect(() => repository.savePlaybackSchedule({ ...video, id: audio.id })).toThrow(/schedule id/);
      expect(() => repository.savePlaybackSchedule({ ...video, markers: [{ id: 'm', timeMs: 5, slideId: null }] })).toThrow(/assign/);
      const other = repository.createItem({ type: 'presentation', title: 'Other' });
      const foreign = { id: 'm', timeMs: 5, slideId: other.patch.upserts.slides![0]!.id };
      expect(() => repository.savePlaybackSchedule({ ...video, markers: [foreign] })).toThrow(/does not belong/);
      const backup = repository.exportProjectBackup();
      repository.deletePlaybackSchedule(video.id);
      expect(repository.getSnapshot().playbackSchedules).toEqual([{ ...audio, ...stamps }]);
      repository.restoreProjectBackup(backup);
      expect(repository.getSnapshot().playbackSchedules).toHaveLength(2);
      expect(repository.listPlaybackSchedules()).toEqual(expect.arrayContaining([video, audio]));
    } finally {
      close();
    }
  });
});
