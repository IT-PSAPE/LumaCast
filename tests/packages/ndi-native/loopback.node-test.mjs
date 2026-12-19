import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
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
    assert.deepEqual([video.width, video.height, video.stride, video.frameRateN, video.frameRateD], [2, 2, 8, 60, 1]);
    assert.deepEqual([...video.data], [1, 2, 3, 255, 5, 6, 7, 255, 9, 10, 11, 255, 13, 14, 15, 255]);

    ndi.sendAudioFrame('synthetic', Float32Array.of(0.25, 0.5, -0.25, -0.5), 48000, 2, 2);
    const deadline = Date.now() + 2000;
    let audio = null;
    while (!audio && Date.now() < deadline) audio = await ndi.receiveFrame(receiver, 100);
    assert.equal(audio?.kind, 'audio');
    assert.deepEqual([audio.sampleRate, audio.channels, audio.samplesPerChannel, audio.channelStrideBytes], [48000, 2, 2, 8]);
    assert.deepEqual([...audio.data], [0.25, 0.5, -0.25, -0.5]);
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
