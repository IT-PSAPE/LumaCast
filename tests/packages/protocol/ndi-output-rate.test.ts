import { describe, expect, it } from 'vitest';
import {
  createDefaultNdiOutputConfigs, decodeNdiOutputConfigInput, decodeStoredNdiOutputConfigMap,
  ndiVideoFrameRate, normalizeNdiOutputConfigs,
} from '@lumacast/protocol';

const context = { boundary: 'test', operation: 'decode', path: 'outputs' };

describe('NDI output frame rates', () => {
  it('preserves the broadcast default and represents integer rates exactly', () => {
    expect(ndiVideoFrameRate()).toEqual({ frameRateN: 30_000, frameRateD: 1_001 });
    expect(ndiVideoFrameRate(29.97)).toEqual({ frameRateN: 30_000, frameRateD: 1_001 });
    for (const rate of [30, 60, 120] as const) {
      expect(ndiVideoFrameRate(rate)).toEqual({ frameRateN: rate, frameRateD: 1 });
      expect(decodeNdiOutputConfigInput({ frameRate: rate }, context)).toEqual({ frameRate: rate });
    }
  });

  it('loads old and new preferences and heals an invalid stored rate independently', () => {
    const configs = createDefaultNdiOutputConfigs();
    configs.audience.frameRate = 120;
    expect(decodeStoredNdiOutputConfigMap(configs, context)).toEqual(configs);
    const invalid = { ...configs, stage: { ...configs.stage, senderName: 'Stage', frameRate: 144 } };
    expect(() => decodeStoredNdiOutputConfigMap(invalid, context)).toThrow(/frameRate/);
    expect(normalizeNdiOutputConfigs(invalid as never)).toEqual({
      ...configs, stage: { ...configs.stage, senderName: 'Stage' },
    });
    for (const frameRate of [0, 24, 144, '60', null, Infinity]) {
      expect(() => decodeNdiOutputConfigInput({ frameRate }, context)).toThrow(/frameRate/);
    }
  });
});
