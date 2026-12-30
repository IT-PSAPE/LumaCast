import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { matroskaCluster, matroskaHeader } from '../../../packages/stream-studio/src/output/matroska-writer';

const video = { width: 1280, height: 720, frameRate: 30, description: new Uint8Array([1, 0x64, 0, 0x28, 0xff, 0xe0, 0]) };
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

it('orders the blocks of a cluster by time and starts another where the offset would not fit', () => {
  const data = new Uint8Array([7]);
  const cluster = hex(matroskaCluster([
    { track: 'video', at: 1000, key: true, data }, { track: 'audio', at: 990.4, key: true, data },
    { track: 'video', at: 1033.3, key: false, data }, { track: 'video', at: 40_000, key: false, data },
  ]));
  const block = (track: string, offset: string, flags: string) => `a30100000000000005${track}${offset}${flags}07`;
  // 990 ms, then the picture 10 ms and the next one 43 ms later.
  expect(cluster).toContain(`e7010000000000000203de${block('82', '0000', '80')}${block('81', '000a', '80')}${block('81', '002b', '00')}`);
  expect(cluster).toContain(`e701000000000000029c40${block('81', '0000', '00')}`);
  expect(cluster.match(/1f43b675/g)).toHaveLength(2);
});

it('leaves out the sound track of a stream without sound', () => {
  expect(Buffer.from(matroskaHeader(video, null)).includes('A_PCM')).toBe(false);
  expect(Buffer.from(matroskaHeader(video, { sampleRate: 48_000, channels: 2 })).includes('A_PCM/INT/LIT')).toBe(true);
});

it.skipIf(spawnSync('ffprobe', ['-version']).status !== 0)('is read by the media engine as it was written', () => {
  const silence = new Uint8Array(480 * 4);
  const blocks = Array.from({ length: 100 }, (_, index) => ({ track: 'audio' as const, at: index * 10, key: true, data: silence }));
  const probe = spawnSync('ffprobe', ['-v', 'error', '-f', 'webm', '-show_entries', 'stream=codec_name,width,height,r_frame_rate,sample_rate,channels:packet=pts_time', '-of', 'json', 'pipe:0'],
    { input: Buffer.concat([matroskaHeader(video, { sampleRate: 48_000, channels: 2 }), matroskaCluster(blocks)]) });
  const { streams, packets } = JSON.parse(probe.stdout.toString()) as { streams: unknown[]; packets: { pts_time: string }[] };
  expect(streams).toEqual([
    expect.objectContaining({ codec_name: 'h264', width: 1280, height: 720 }),
    expect.objectContaining({ codec_name: 'pcm_s16le', sample_rate: '48000', channels: 2 }),
  ]);
  expect(packets.map(({ pts_time }) => Math.round(Number(pts_time) * 1000))).toEqual(blocks.map(({ at }) => at));
});
