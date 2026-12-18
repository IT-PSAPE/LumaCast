import { expect, it, vi } from 'vitest';
import { NdiService } from '@lumacast/engine';
import { createDefaultNdiOutputConfigs } from '@lumacast/protocol';

it('retries a failed native sender and releases rejected frames', () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const native = { initializeSender: vi.fn(), sendRgbaFrame: vi.fn(), destroySender: vi.fn() };
  let attempts = 0;
  const service = new NdiService({
    outputConfigs: createDefaultNdiOutputConfigs(), onOutputConfigsChanged: vi.fn(),
    moduleLoader: () => { if (++attempts === 1) throw new Error('unavailable'); return native; },
  });
  try {
    service.setOutputEnabled('audience', true);
    expect(service.getDiagnostics().lastError).toBe('unavailable');
    service.setOutputEnabled('audience', true);
    expect(native.initializeSender).toHaveBeenCalledTimes(1);
    const released = vi.fn();
    service.onFrameReleased(released);
    service.receiveFrame('audience', new Uint8Array(4), 1, 1);
    expect(released).toHaveBeenCalledWith(expect.objectContaining({ accepted: false, reason: 'invalidPayload' }));
  } finally {
    service.flushBlackoutAndDestroy(undefined, { frameCount: 1, intervalMs: 0 });
    service.destroy();
    log.mockRestore();
    error.mockRestore();
  }
});
