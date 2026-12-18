import { describe, expect, it } from 'vitest';
import { createTestRepository } from '@lumacast/persistence-sqlite';
import {
  decodeOverlayCreateInput, decodeOverlayUpdateInput, decodeStageCreateInput, decodeStageUpdateInput,
} from '@lumacast/protocol';

const context = { boundary: 'rpc', operation: 'save', path: '' };

describe('overlay and stage backgrounds', () => {
  it('preserves backgrounds on partial updates and stage duplication', () => {
    const handle = createTestRepository({ seed: false });
    const { repository } = handle;
    try {
      const background = { type: 'color', color: '#224466FF' } as const;
      const stage = repository.createStage({ name: 'Stage', background }).upserts.stages![0];
      const overlay = repository.createOverlay({ name: 'Overlay', background }).upserts.overlays![0];
      repository.updateStage(decodeStageUpdateInput({ id: stage.id, name: 'Notes' }, context));
      repository.updateOverlay(decodeOverlayUpdateInput({ id: overlay.id, name: 'Name' }, context));
      const copy = repository.duplicateStage(stage.id).upserts.stages![0];
      expect(copy).toMatchObject({ name: 'Notes copy', order: 1, background });
      expect(copy.slideId).not.toBe(stage.slideId);
      const snapshot = repository.getSnapshot();
      expect(snapshot.stages[0].background).toEqual(background);
      expect(snapshot.overlays[0].background).toEqual(background);
    } finally {
      handle.close();
      handle.cleanup();
    }
  });

  it('rejects malformed backgrounds on creation and update', () => {
    const background = { type: 'gradient', gradient: { kind: 'linear', stops: [] } };
    for (const decode of [decodeOverlayCreateInput, decodeStageCreateInput]) {
      expect(() => decode({ name: 'Draft', background }, context)).toThrow(/background.gradient.stops/);
    }
    for (const decode of [decodeOverlayUpdateInput, decodeStageUpdateInput]) {
      expect(() => decode({ id: 'saved', background }, context)).toThrow(/background.gradient.stops/);
    }
  });
});
