import { describe, expect, it } from 'vitest';
import { WebmReplayBuffer } from '../../../../packages/stream-studio/src/features/replay-buffer/webm-replay-buffer';
import { webmFixture } from './webm-replay-fixture';

function appendFragments(buffer: WebmReplayBuffer, data: Uint8Array, fragmentSize: number): void {
  for (let offset = 0; offset < data.length; offset += fragmentSize) {
    buffer.append(Uint8Array.from(data.subarray(offset, offset + fragmentSize)).buffer);
  }
}

async function readSnapshot(blob: Blob | null): Promise<Uint8Array> {
  expect(blob).not.toBeNull();
  return new Uint8Array(await blob!.arrayBuffer());
}

function find(bytes: Uint8Array, pattern: number[]): number {
  return bytes.findIndex((_, index) => pattern.every((value, offset) => bytes[index + offset] === value));
}

describe('WebM replay buffer', () => {
  it('reads split elements and starts at a keyframe with rebased timestamps and duration', async () => {
    const buffer = new WebmReplayBuffer('video', 2, 10);
    appendFragments(buffer, webmFixture('video'), 1);
    expect(buffer.videoStart()).toBe(5);
    const bytes = await readSnapshot(buffer.snapshot(5));
    const block = find(bytes, [0xa3, 0x85, 0x81]);
    expect([...bytes.subarray(block + 2, block + 7)]).toEqual([0x81, 0, 0, 0x80, 50]);
    const duration = find(bytes, [0x44, 0x89, 0x88]);
    expect(new DataView(bytes.buffer).getFloat64(duration + 3)).toBe(3000);
    const replay = new WebmReplayBuffer('video', 10, 10);
    appendFragments(replay, bytes, 17);
    expect(replay.videoStart()).toBe(0);
  });

  it('retains audio far enough back to match the preceding video keyframe', async () => {
    const buffer = new WebmReplayBuffer('audio', 2, 10);
    appendFragments(buffer, webmFixture('audio'), 103);
    const bytes = await readSnapshot(buffer.snapshot(5));
    const block = find(bytes, [0xa3, 0x85, 0x81]);
    expect([...bytes.subarray(block + 2, block + 7)]).toEqual([0x81, 0, 0, 0x80, 50]);
  });

  it('preserves block groups and their references when rebasing', async () => {
    const buffer = new WebmReplayBuffer('video', 2, 10);
    appendFragments(buffer, webmFixture('video', { blockGroups: true }), 29);
    expect(buffer.videoStart()).toBe(5);
    const bytes = await readSnapshot(buffer.snapshot(5));
    const block = find(bytes, [0xa1, 0x85, 0x81]);
    expect([...bytes.subarray(block + 2, block + 7)]).toEqual([0x81, 0, 0, 0x80, 50]);
    expect(find(bytes, [0xfb, 0x81, 0x9c])).toBeGreaterThan(block);
    const replay = new WebmReplayBuffer('video', 10, 10);
    appendFragments(replay, bytes, 13);
    expect(replay.videoStart()).toBe(0);
  });

  it('waits for a new keyframe once the old one is outside the retention window', () => {
    const buffer = new WebmReplayBuffer('video', 2, 10);
    appendFragments(buffer, webmFixture('video', { onlyFirstKey: true }), 31);
    expect(buffer.videoStart()).toBeNull();
    expect(buffer.snapshot(0)).toBeNull();
  });

  it('rejects unsupported codecs and laced blocks', () => {
    const video = new WebmReplayBuffer('video', 2, 10);
    expect(() => appendFragments(video, webmFixture('audio'), 17)).toThrow(/unsupported WebM/);
    const laced = new WebmReplayBuffer('video', 2, 10);
    expect(() => appendFragments(laced, webmFixture('video', { laced: true }), 17)).toThrow(/unsupported WebM/);
  });

  it('does not offer a replay before a video keyframe is available', () => {
    const buffer = new WebmReplayBuffer('video', 2, 10);
    const bytes = webmFixture('video', { firstKey: false });
    const firstBlock = find(bytes, [0xa3, 0x85, 0x81]);
    const end = firstBlock + 7;
    appendFragments(buffer, bytes.subarray(0, end), 3);
    expect(buffer.ready).toBe(false);
    expect(buffer.videoStart()).toBeNull();
    expect(buffer.snapshot(0)).toBeNull();
  });
});
