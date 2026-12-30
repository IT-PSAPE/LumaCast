import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { spawn } from 'node:child_process';
import { youtubeStreamProfile, youtubeStreamSettings, type StreamOutputSettings } from '@lumacast/stream-model';
import { YouTubeLiveService } from '../../../packages/stream-host/src/youtube-live';
import { buildStreamVideoEncoderArguments } from '../../../packages/stream-host/src/output-encoder';
import { configureMediaEngine } from '../../../packages/stream-host/src/media-engine-path';
import { StreamOutput } from '../../../packages/stream-host/src/stream-output';
import { flvSetup, pictures } from './flv';

vi.mock('electron', () => ({ app: { isPackaged: false }, safeStorage: {} }));

const settings: StreamOutputSettings = {
  width: 1920, height: 1080, frameRate: 120, videoBitrateKbps: 6000, audioBitrateKbps: 160,
  rateControl: 'cbr', encoder: 'libopenh264', encoderQuality: 60, hardwareEncoding: false, keyframeIntervalSeconds: 6,
};

function setup(boundRate?: string) {
  const start = vi.fn((_destination: string, _settings: StreamOutputSettings, _id: string, _mode: string) => 'output');
  const service = new YouTubeLiveService('/unused', { start } as never, 'client', vi.fn(), vi.fn());
  const internals = service as unknown as {
    apiRequest: (path: string, options?: { method?: string; body?: string }) => Promise<unknown>;
    monitorTransition: (...args: unknown[]) => void;
  };
  const stream = { id: 'stream', cdn: { frameRate: boundRate, ingestionInfo: { rtmpsIngestionAddress: 'rtmps://a.rtmps.youtube.com:443/live2', streamName: 'key' } } };
  const request = vi.spyOn(internals, 'apiRequest').mockImplementation(async (path) => {
    if (path.startsWith('liveBroadcasts?')) return { items: [{ id: 'broadcast', snippet: { title: 'Test' }, contentDetails: boundRate ? { boundStreamId: 'stream' } : {} }] };
    if (path.startsWith('liveStreams?') && path.includes('id%2Ccdn%2Cstatus')) return { items: [stream] };
    if (path.startsWith('liveStreams?')) return stream;
    if (path.startsWith('liveBroadcasts/bind?')) return {};
    throw new Error(`Unexpected request ${path}`);
  });
  vi.spyOn(internals, 'monitorTransition').mockImplementation(() => undefined);
  return { service, start, request };
}

describe('YouTube frame rate', () => {
  it('limits the destination independently of the project and respects the 720p boundary', () => {
    expect(youtubeStreamProfile(settings)).toEqual({ frameRate: 60, resolution: '1080p', cdnFrameRate: '60fps' });
    expect(youtubeStreamProfile({ ...settings, height: 718 })).toEqual({ frameRate: 30, resolution: '480p', cdnFrameRate: '30fps' });
    expect(youtubeStreamProfile({ ...settings, height: 720 }).frameRate).toBe(60);
    expect(youtubeStreamSettings({ ...settings, frameRate: 24 }).frameRate).toBe(24);
    expect(settings.frameRate).toBe(120);
  });

  it.each([
    [1080, 60, '60fps', '1080p'],
    [480, 30, '30fps', '480p'],
  ] as const)('creates matching CDN metadata and encoder arguments at %ip', async (height, rate, cdnRate, resolution) => {
    const { service, start, request } = setup();
    await expect(service.startBroadcast('broadcast', { ...settings, height })).resolves.toBe('output');
    const insert = request.mock.calls.find(([path, options]) => path.startsWith('liveStreams?') && options?.method === 'POST');
    expect(JSON.parse(insert![1]!.body!)).toMatchObject({ cdn: { frameRate: cdnRate, resolution } });
    const outputSettings = start.mock.calls[0]![1] as StreamOutputSettings;
    expect(outputSettings).toMatchObject({ frameRate: rate, keyframeIntervalSeconds: 4 });
    const args = buildStreamVideoEncoderArguments(outputSettings);
    expect(args.slice(args.indexOf('-r'), args.indexOf('-r') + 4)).toEqual(['-r', String(rate), '-g', String(rate * 4)]);
  });

  it.each([['30fps', 30], ['60fps', 60], ['variable', 60]] as const)('honors an existing %s stream', async (boundRate, rate) => {
    const { service, start, request } = setup(boundRate);
    await service.startBroadcast('broadcast', settings);
    expect(start.mock.calls[0]![1]).toMatchObject({ frameRate: rate });
    expect(request.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);
  });

  it('rejects a fixed 60fps stream when the project is below 720p', async () => {
    const { service, start } = setup('60fps');
    await expect(service.startBroadcast('broadcast', { ...settings, height: 480 })).rejects.toThrow('at least 720p');
    expect(start).not.toHaveBeenCalled();
  });

  it('reports the encoder rate in connecting and live status', () => {
    configureMediaEngine({ vendorDirectory: '/unused' });
    const engine = () => Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null, kill: () => true,
    });
    const [encoder, sender] = [engine(), engine()];
    const send = vi.fn();
    const spawnEncoder = vi.fn((_command: string, args: string[]) => args.includes('webm') ? encoder : sender);
    const output = new StreamOutput(() => ({ isDestroyed: () => false, send }) as never, spawnEncoder as unknown as typeof spawn);
    try {
      output.start('rtmps://a.rtmps.youtube.com:443/live2/key', settings, 'youtube');
      const args = spawnEncoder.mock.calls[0]![1];
      expect(args.slice(args.indexOf('-r'), args.indexOf('-r') + 2)).toEqual(['-r', '60']);
      encoder.stdout.write(Buffer.concat([flvSetup(), pictures(0, 1_000)]));
      sender.stderr.write('progress=continue\n');
      expect(send).toHaveBeenCalledWith('stream:output-status', expect.objectContaining({ state: 'connecting', frameRate: 60 }));
      expect(send).toHaveBeenCalledWith('stream:output-status', expect.objectContaining({ state: 'live', frameRate: 60 }));
    } finally {
      output.killAll();
    }
  });
});
