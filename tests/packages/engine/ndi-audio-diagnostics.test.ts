import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NdiService } from '@lumacast/engine';
import { createDefaultNdiOutputConfigs } from '@lumacast/protocol';
import type { NdiNativeModule } from '../../../packages/engine/src/ndi-native-module';

const services: NdiService[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  for (const service of services.splice(0)) service.destroy();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function createService(native: NdiNativeModule) {
  const configs = createDefaultNdiOutputConfigs();
  const service = new NdiService({ outputConfigs: configs, onOutputConfigsChanged: () => {}, moduleLoader: () => native });
  services.push(service);
  service.setOutputEnabled('stage', true);
  return { service, senderName: configs.stage.senderName };
}

function nativeModule(): NdiNativeModule {
  return {
    initializeSender: vi.fn(), destroySender: vi.fn(), sendRgbaFrame: vi.fn(), sendAudioFrame: vi.fn(),
  };
}

it('reports native audio evictions separately from submissions without polling per packet', () => {
  let queued = 0;
  let dropped = 0;
  const native = {
    ...nativeModule(),
    sendAudioFrame: vi.fn(() => { if (queued === 8) dropped += 1; else queued += 1; }),
    getDroppedAudioFrames: vi.fn(() => dropped),
  };
  const { service, senderName } = createService(native);
  native.getDroppedAudioFrames.mockClear();
  for (let index = 0; index < 12; index += 1) service.receiveAudioFrame('stage', new Float32Array(8), 48000, 2, 4);
  expect(native.getDroppedAudioFrames).not.toHaveBeenCalled();
  expect(service.getDiagnostics().senders.stage?.audio).toMatchObject({
    audioFramesReceived: 12, audioFramesSent: 12, audioSamplesSent: 48, audioFramesDropped: 4,
  });
  expect(native.getDroppedAudioFrames).toHaveBeenCalledExactlyOnceWith(senderName);

  service.flushBlackoutAndDestroy('stage', { frameCount: 1, destroy: false });
  expect(service.getDiagnostics().senders.stage?.audio).toMatchObject({
    audioFramesSent: 13, audioSilenceFramesSent: 1, audioSamplesSent: 1072, audioFramesDropped: 5,
  });
});

it('marks the native drop counter unavailable when absent or unreliable', () => {
  const native = nativeModule();
  const { service } = createService(native);
  expect(service.getDiagnostics().senders.stage?.audio.audioFramesDropped).toBeNull();
  native.getDroppedAudioFrames = () => { throw new Error('unavailable'); };
  expect(service.getDiagnostics().senders.stage?.audio.audioFramesDropped).toBeNull();
  native.getDroppedAudioFrames = () => Number.NaN;
  expect(service.getDiagnostics().senders.stage?.audio.audioFramesDropped).toBeNull();
});

it('retains native queue drops across sender reconfiguration', () => {
  let drops = 0;
  const native = {
    ...nativeModule(),
    initializeSender: vi.fn(() => { drops = 0; }),
    getDroppedAudioFrames: vi.fn(() => drops),
  };
  const { service } = createService(native);
  drops = 4;
  expect(service.getDiagnostics().senders.stage?.audio.audioFramesDropped).toBe(4);
  service.updateOutputConfig('stage', { senderName: 'Renamed' });
  expect(service.getDiagnostics().senders.stage?.audio.audioFramesDropped).toBe(4);
  drops = 2;
  service.updateOutputConfig('stage', { withAlpha: true });
  drops = 1;
  service.updateOutputConfig('stage', { frameRate: 60 });
  drops = 3;
  expect(service.getDiagnostics().senders.stage?.audio.audioFramesDropped).toBe(10);
});

it('keeps the lifetime count unavailable if a prior generation could not be read', () => {
  const native = { ...nativeModule(), getDroppedAudioFrames: vi.fn(() => 2) };
  const { service } = createService(native);
  native.getDroppedAudioFrames.mockImplementationOnce(() => { throw new Error('unavailable'); });
  service.updateOutputConfig('stage', { senderName: 'Renamed' });
  expect(service.getDiagnostics().senders.stage?.audio.audioFramesDropped).toBeNull();
});
