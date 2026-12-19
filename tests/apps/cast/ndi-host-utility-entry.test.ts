import { describe, expect, it } from 'vitest';

describe('NDI utility entry point', () => {
  it('rejects startup outside an Electron utility process', async () => {
    await expect(import('../../../apps/cast/main/ndi/ndi-host')).rejects.toThrow(
      'ndi-host must run as an Electron utility process',
    );
  });
});
