import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  availableCodecs, availableFormats, inputArguments, isDiskFull, pickVideoEncoder, runEngine, uprightFilters, type MediaEngine,
} from '@lumacast/media-tools';

const node = process.execPath;
const engine = (...encoders: string[]): MediaEngine => ({ ffmpeg: 'ffmpeg', version: 'test', encoders: new Set(encoders), filters: new Set() });
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe('what an FFmpeg can do', () => {
  it('prefers a software encoder and falls back to hardware', () => {
    expect(pickVideoEncoder(engine('h264_videotoolbox', 'libx264'), 'h264')).toBe('libx264');
    expect(pickVideoEncoder(engine('libopenh264', 'h264_nvenc'), 'h264')).toBe('h264_nvenc');
    expect(pickVideoEncoder(engine('libx264'), 'av1')).toBeUndefined();
  });

  it('offers only what it can write', () => {
    const lgpl = engine('h264_videotoolbox', 'hevc_videotoolbox', 'aac', 'flac', 'pcm_s16le', 'pcm_s16be', 'opus', 'vorbis');
    expect(availableCodecs(lgpl)).toEqual(['h264', 'h265']);
    expect(availableCodecs(lgpl, 'webm')).toEqual([]);
    expect(availableFormats(lgpl)).toEqual(['mp4', 'mov', 'mkv', 'm4a', 'wav', 'flac', 'aiff']);
    expect(availableFormats(engine('libsvtav1', 'libopus'))).toContain('webm');
  });

  it('gives awkward names to FFmpeg as whole paths', () => {
    const args = inputArguments('-y:%d.mp4');
    expect(args.at(-1)).toBe(path.resolve('-y:%d.mp4'));
    expect(args).toContain('-protocol_whitelist');
  });

  it('starts filters with whole frames and square pixels', () => {
    expect(uprightFilters({ width: 1024, height: 576, codec: 'mpeg2video', hdr: false, bitDepth: 8, interlaced: true })).toEqual(['bwdif=mode=send_frame', 'scale=1024:576', 'setsar=1']);
  });
});

describe('running a tool', () => {
  it('returns what it wrote, and explains a failure from its log', async () => {
    expect((await runEngine(node, ['-e', 'process.stdout.write("hello")'])).stdout.toString()).toBe('hello');
    await expect(runEngine(node, ['-e', 'console.error("bad file"); process.exit(3)'])).rejects.toMatchObject({ code: 'failed', message: 'bad file' });
    await expect(runEngine('/nowhere/ffmpeg', [])).rejects.toMatchObject({ code: 'failed' });
  });

  it('recognises a full disk', async () => {
    await expect(runEngine(node, ['-e', 'console.error("av_write: No space left on device"); process.exit(1)'])).rejects.toMatchObject({ code: 'disk-full' });
    expect(isDiskFull(Object.assign(new Error('write'), { code: 'ENOSPC' }))).toBe(true);
    expect(isDiskFull(new Error('something else'))).toBe(false);
  });

  it('kills the tool when stopped and settles only once it is gone', async () => {
    const stop = new AbortController();
    let pid = 0;
    const running = runEngine(node, ['-e', 'process.stdout.write(String(process.pid)); setInterval(() => {}, 1000)'], {
      signal: stop.signal, stdout: (chunk) => { pid = Number(chunk); stop.abort(new Error('stopped')); },
    });
    await expect(running).rejects.toThrow('stopped');
    expect(pid).toBeGreaterThan(0);
    expect(alive(pid)).toBe(false);
    await expect(runEngine(node, ['-e', ''], { signal: stop.signal })).rejects.toThrow('stopped');
  });

  it.skipIf(process.platform === 'win32')('stops a stalled tool but not a slow one', async () => {
    const run = (script: string) => runEngine('/bin/sh', ['-c', script], { idleTimeout: 600 });
    // Without exec, dash leaves sleep running after the kill, and its open pipes hold back the close.
    await expect(run('exec sleep 5')).rejects.toMatchObject({ code: 'took-too-long' });
    await expect(run('for i in 1 2 3 4; do echo $i; sleep 0.3; done')).resolves.toBeTruthy();
  });
});
