import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

async function loopback(runtime) {
  assert.ok(existsSync(runtime), 'synthetic runtime is missing');
  const probe = { exports: {} };
  process.dlopen(probe, runtime);
  process.env.CAST_NDI_RUNTIME_PATH = runtime;
  const require = createRequire(import.meta.url);
  const ndi = require('../../../packages/ndi-native');
  let receiver;
  try {
    ndi.initializeSender({ senderName: 'synthetic', width: 2, height: 2, withAlpha: false, frameRateN: 60, frameRateD: 1 });
    assert.equal(ndi.getRuntimeInfo().path, runtime);
    receiver = await ndi.createReceiver({ name: 'synthetic' });
    ndi.sendBgraFrame('synthetic', Uint8Array.of(
      1, 2, 3, 4, 5, 6, 7, 8, 99, 99, 99, 99,
      9, 10, 11, 12, 13, 14, 15, 16, 99, 99, 99, 99,
    ), 2, 2, 12);
    const video = await ndi.receiveFrame(receiver, 100);
    assert.equal(video?.kind, 'video');
    assert.equal(video.format, 'BGRA');
    assert.deepEqual([video.width, video.height, video.stride, video.frameRateN, video.frameRateD], [2, 2, 8, 60, 1]);
    assert.deepEqual([...video.data], [1, 2, 3, 255, 5, 6, 7, 255, 9, 10, 11, 255, 13, 14, 15, 255]);

    const planar = await ndi.createReceiver({ name: 'synthetic' }, { videoFormat: 'I422' });
    try {
      for (const offset of [0, 100]) {
        ndi.sendBgraFrame('synthetic', Uint8Array.from({ length: 16 }, (_, index) => index + offset), 2, 2, 8);
        const picture = await ndi.receiveFrame(planar, 100);
        assert.deepEqual([picture.format, picture.width, picture.height, picture.stride], ['I422', 2, 2, 2]);
        // The sender makes every fourth byte opaque.
        assert.deepEqual([...picture.data], [1 + offset, 255, 9 + offset, 255, offset, 8 + offset, 2 + offset, 10 + offset]);
      }
    } finally { await ndi.destroyReceiver(planar); }

    for (const [bandwidth, height] of [['highest', 2], ['lowest', 1]]) {
      const sized = await ndi.createReceiver({ name: 'synthetic' }, { includeAudio: false, bandwidth });
      try {
        ndi.sendBgraFrame('synthetic', new Uint8Array(16), 2, 2, 8);
        assert.equal((await ndi.receiveFrame(sized, 100)).height, height, bandwidth);
      } finally { await ndi.destroyReceiver(sized); }
    }

    ndi.sendAudioFrame('synthetic', Float32Array.of(0.25, 0.5, -0.25, -0.5), 48000, 2, 2);
    const deadline = Date.now() + 2000;
    let audio = null;
    while (!audio && Date.now() < deadline) audio = await ndi.receiveFrame(receiver, 100);
    assert.equal(audio?.kind, 'audio');
    assert.deepEqual([audio.sampleRate, audio.channels, audio.samplesPerChannel, audio.channelStrideBytes], [48000, 2, 2, 8]);
    assert.deepEqual([...audio.data], [0.25, 0.5, -0.25, -0.5]);

    const videoEntered = join(dirname(runtime), 'video-entered');
    const videoRelease = join(dirname(runtime), 'video-release');
    const audioEntered = join(dirname(runtime), 'audio-entered');
    const videoTimeout = join(dirname(runtime), 'video-timeout');
    process.env.LUMACAST_TEST_NDI_VIDEO_ENTERED = videoEntered;
    process.env.LUMACAST_TEST_NDI_VIDEO_RELEASE = videoRelease;
    process.env.LUMACAST_TEST_NDI_AUDIO_ENTERED = audioEntered;
    process.env.LUMACAST_TEST_NDI_VIDEO_TIMEOUT = videoTimeout;
    process.env.LUMACAST_TEST_NDI_VIDEO_SENDER = 'synthetic';
    const waitFor = async (path) => {
      const until = Date.now() + 1500;
      while (!existsSync(path) && Date.now() < until) await delay(5);
      assert.ok(existsSync(path), `timed out waiting for ${path}`);
    };
    let finished = false;
    ndi.initializeSender({ senderName: 'secondary', width: 2, height: 2, withAlpha: false });
    const input = Uint8Array.of(9, 8, 7, 255, 6, 5, 4, 255, 3, 2, 1, 255, 8, 7, 6, 255);
    const pendingVideo = ndi.sendRgbaFrameAsync('synthetic', input, 2, 2).then(() => { finished = true; });
    input.fill(0); // The native worker owns an independent snapshot.
    try {
      await waitFor(videoEntered);
      ndi.sendAudioFrame('synthetic', Float32Array.of(0.75, -0.75), 48000, 2, 1);
      await waitFor(audioEntered);
      assert.equal(finished, false, 'audio must reach the runtime while video is stalled');
      assert.equal(ndi.getSenderConnections('synthetic', 0), 1);
      assert.equal(existsSync(videoTimeout), false, 'sender queries must not block the JS thread behind video');
      await ndi.sendRgbaFrameAsync('secondary', new Uint8Array(16), 2, 2);
      assert.equal(finished, false, 'another sender must progress during a stalled send');
      ndi.destroySender('secondary');
    } finally {
      writeFileSync(videoRelease, '1');
      await pendingVideo;
      delete process.env.LUMACAST_TEST_NDI_VIDEO_ENTERED;
      delete process.env.LUMACAST_TEST_NDI_VIDEO_RELEASE;
      delete process.env.LUMACAST_TEST_NDI_AUDIO_ENTERED;
      delete process.env.LUMACAST_TEST_NDI_VIDEO_TIMEOUT;
      delete process.env.LUMACAST_TEST_NDI_VIDEO_SENDER;
    }
    let captured = null;
    const until = Date.now() + 1000;
    while (captured?.kind !== 'video' && Date.now() < until) captured = await ndi.receiveFrame(receiver, 100);
    assert.equal(captured?.kind, 'video');
    assert.deepEqual([...captured.data], [7, 8, 9, 255, 4, 5, 6, 255, 1, 2, 3, 255, 6, 7, 8, 255]);

    // Teardown, replacement and legacy writes can race a native video job.
    for (const operation of ['destroy', 'replace', 'legacy']) {
      const entered = join(dirname(runtime), `video-${operation}`);
      process.env.LUMACAST_TEST_NDI_VIDEO_ENTERED = entered;
      process.env.LUMACAST_TEST_NDI_VIDEO_DELAY_MS = '80';
      const job = ndi.sendRgbaFrameAsync('synthetic', new Uint8Array(16), 2, 2);
      try {
        await waitFor(entered);
        if (operation === 'destroy') {
          ndi.destroySender('synthetic');
          ndi.initializeSender({ senderName: 'synthetic', width: 2, height: 2, withAlpha: false });
        } else if (operation === 'replace') {
          ndi.initializeSender({ senderName: 'synthetic', width: 2, height: 2, withAlpha: false, frameRateN: 60, frameRateD: 1 });
        } else {
          ndi.sendRgbaFrame('synthetic', Uint8Array.of(42, 2, 3, 255, 42, 2, 3, 255, 42, 2, 3, 255, 42, 2, 3, 255), 2, 2);
        }
        await job;
      } finally {
        delete process.env.LUMACAST_TEST_NDI_VIDEO_ENTERED;
        delete process.env.LUMACAST_TEST_NDI_VIDEO_DELAY_MS;
      }
    }
    captured = await ndi.receiveFrame(receiver, 100);
    assert.equal(captured?.kind, 'video');
    assert.deepEqual([...captured.data].slice(0, 4), [3, 2, 42, 255]);
  } finally {
    try {
      if (receiver) await ndi.destroyReceiver(receiver);
    } finally {
      ndi.destroySender('synthetic');
    }
  }
}

if (process.argv[2] === '--worker') {
  await loopback(process.argv[3]);
} else {
  test('synthetic NDI video and planar audio round trip', {
    skip: !['darwin', 'linux'].includes(process.platform) && 'requires a Unix C++ compiler',
  }, () => {
    const directory = mkdtempSync(join(tmpdir(), 'lumacast-ndi-loopback-'));
    try {
      const runtime = join(directory, process.platform === 'darwin' ? 'synthetic.dylib' : 'synthetic.so');
      const source = fileURLToPath(new URL('./loopback-runtime.cc', import.meta.url));
      const compile = spawnSync(process.env.CXX || 'c++', [
        '-std=c++17', process.platform === 'darwin' ? '-dynamiclib' : '-shared', '-fPIC', '-pthread',
        source, '-o', runtime,
      ], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
      if (compile.error) throw compile.error;
      assert.equal(compile.status, 0, compile.stderr);
      assert.ok(existsSync(runtime), 'compiler did not produce synthetic runtime');
      const worker = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--worker', runtime], {
        encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
      });
      if (worker.error) throw worker.error;
      assert.equal(worker.status, 0, worker.stderr || worker.stdout);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}
