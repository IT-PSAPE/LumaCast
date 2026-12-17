import { describe, expect, it } from 'vitest';
import {
  assertNdiAudioShape,
  assertNdiFrameDimensions,
  decodeAppMenuState,
} from '../../../../apps/cast/main/ipc/validation';

const ctx = { boundary: 'rpc', operation: 'updateAppMenuState', path: '' } as const;

function validState(): Record<string, unknown> {
  const state: Record<string, unknown> = { workbenchMode: 'show', slideBrowserMode: 'grid' };
  for (const key of [
    'hasCurrentPlaylist', 'hasCurrentItem', 'hasCurrentSlide', 'hasMultipleSlides', 'hasEditableSelection',
    'canUndo', 'canRedo', 'canCut', 'canCopy', 'canPaste', 'hasEditableFocus', 'canDuplicate', 'canDelete',
    'canClearSelection', 'canTakeSlide', 'canGoToPreviousSlide', 'canGoToNextSlide', 'canExportWorkspace',
    'audienceOutputEnabled', 'hasStageOutput', 'stageOutputEnabled',
  ]) state[key] = false;
  return state;
}

describe('decodeAppMenuState', () => {
  it('accepts a complete state and drops unknown keys', () => {
    const decoded = decodeAppMenuState({ ...validState(), extra: 1 }, ctx);
    expect(decoded).not.toHaveProperty('extra');
    expect(decoded.workbenchMode).toBe('show');
  });
  it('accepts every workbench mode, Stream included', () => {
    for (const workbenchMode of ['show', 'stream', 'item-editor', 'overlay-editor', 'theme-editor', 'stage-editor', 'automation-editor', 'settings']) {
      expect(decodeAppMenuState({ ...validState(), workbenchMode }, ctx).workbenchMode).toBe(workbenchMode);
    }
  });
  it('rejects non-objects, bad enums and non-boolean flags', () => {
    expect(() => decodeAppMenuState(null, ctx)).toThrow();
    expect(() => decodeAppMenuState({ ...validState(), workbenchMode: 'nope' }, ctx)).toThrow(/workbenchMode/);
    expect(() => decodeAppMenuState({ ...validState(), canUndo: 'yes' }, ctx)).toThrow(/canUndo/);
    const missing = validState();
    delete missing.canRedo;
    expect(() => decodeAppMenuState(missing, ctx)).toThrow(/canRedo/);
  });
});

describe('NDI frame validation', () => {
  it('bounds frame dimensions', () => {
    expect(() => assertNdiFrameDimensions(1920, 1080)).not.toThrow();
    for (const bad of [0, -1, 1.5, NaN, Infinity, 100_000, '1920']) {
      expect(() => assertNdiFrameDimensions(bad, 1080)).toThrow();
    }
  });
  it('requires audio shape to be sane and covered by the buffer', () => {
    expect(() => assertNdiAudioShape(48_000, 2, 960, 2 * 960 * 4)).not.toThrow();
    expect(() => assertNdiAudioShape(48_000, 2, 960, 100)).toThrow(/smaller/);
    expect(() => assertNdiAudioShape(48_000, 0, 960, 4096)).toThrow();
    expect(() => assertNdiAudioShape(1, 2, 960, 8192)).toThrow();
    expect(() => assertNdiAudioShape(48_000, 2, 960, 7681)).toThrow();
  });
});
