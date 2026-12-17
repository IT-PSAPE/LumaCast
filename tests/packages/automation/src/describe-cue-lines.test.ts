import { describe, expect, it } from 'vitest';
import { describeCueLines } from '../../../../packages/automation/src/describe-cue';

const context = {
  overlays: [{ id: 'o1', name: 'Speaker Name' }],
  mediaAssets: [{ id: 'm1', name: 'Violet Haze' }],
  stages: [{ id: 's1', name: 'Speaker Notes' }],
  automations: [{ id: 'a1', name: 'Worship set' }],
} as unknown as Parameters<typeof describeCueLines>[1];

describe('describeCueLines', () => {
  it('says what the cue does, and to what', () => {
    expect(describeCueLines({ kind: 'overlay.activate', payload: { overlayId: 'o1' } }, context)).toEqual({ action: 'Activate overlay', target: 'Speaker Name', needsTarget: false });
    expect(describeCueLines({ kind: 'stage.set', payload: { stageId: 's1' } }, context)).toMatchObject({ target: 'Speaker Notes', needsTarget: false });
  });

  it('names the layer for a cue that clears a whole one', () => {
    expect(describeCueLines({ kind: 'overlay.clearAll', payload: {} }, context)).toEqual({ action: 'Clear', target: 'All overlays', needsTarget: false });
    expect(describeCueLines({ kind: 'audio.clear', payload: {} }, context)).toEqual({ action: 'Clear', target: 'Audio', needsTarget: false });
  });

  it('asks for a target that is not chosen or no longer exists', () => {
    expect(describeCueLines({ kind: 'overlay.activate', payload: {} }, context)).toMatchObject({ target: 'Choose an overlay', needsTarget: true });
    expect(describeCueLines({ kind: 'overlay.activate', payload: { overlayId: 'gone' } }, context)).toMatchObject({ target: 'Choose an overlay', needsTarget: true });
    expect(describeCueLines({ kind: 'flow.lifecycle', payload: { action: 'cancel', target: 'gone' } }, context)).toMatchObject({ needsTarget: true });
  });

  it('describes a cue that stops other automations', () => {
    expect(describeCueLines({ kind: 'flow.lifecycle', payload: { action: 'revert', target: 'a1' } }, context)).toMatchObject({ target: 'Worship set', needsTarget: false });
    expect(describeCueLines({ kind: 'flow.lifecycle', payload: { action: 'cancel', target: '*' } }, context)).toMatchObject({ target: 'All active automations', needsTarget: false });
  });
});
