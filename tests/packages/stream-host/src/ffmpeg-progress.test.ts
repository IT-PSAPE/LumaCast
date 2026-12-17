import { describe, expect, it } from 'vitest';
import { parseFfmpegProgressLine } from '../../../../packages/stream-host/src/ffmpeg-progress';

describe('parseFfmpegProgressLine', () => {
  it('parses bitrate with the kbits/s suffix and rounds', () => {
    expect(parseFfmpegProgressLine('bitrate=2512.7kbits/s')).toEqual({ bitrateKbps: 2513 });
  });

  it('ignores N/A bitrate', () => {
    expect(parseFfmpegProgressLine('bitrate=N/A')).toBeNull();
  });

  it('parses drop_frames and the legacy drop key', () => {
    expect(parseFfmpegProgressLine('drop_frames=42')).toEqual({ droppedFrames: 42 });
    expect(parseFfmpegProgressLine('drop=7')).toEqual({ droppedFrames: 7 });
  });

  it('ignores malformed or negative drop counts', () => {
    expect(parseFfmpegProgressLine('drop_frames=N/A')).toBeNull();
    expect(parseFfmpegProgressLine('drop_frames=-3')).toBeNull();
    expect(parseFfmpegProgressLine('drop_frames=')).toBeNull();
  });

  it('ignores dup_frames, unrelated keys and lines without =', () => {
    expect(parseFfmpegProgressLine('dup_frames=9')).toBeNull();
    expect(parseFfmpegProgressLine('fps=30')).toBeNull();
    expect(parseFfmpegProgressLine('progress=continue')).toBeNull();
    expect(parseFfmpegProgressLine('garbage')).toBeNull();
  });
});
