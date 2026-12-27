'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const ndi = require('../../../packages/ndi-native');

test('the addon starts without a loaded NDI runtime', () => {
  assert.deepEqual(ndi.getRuntimeInfo(), {
    loaded: false,
    path: null,
    asyncVideoSend: false,
    audioSend: false,
    receive: false,
  });
  assert.equal(typeof ndi.getAddonInfo().path, 'string');
  assert.equal(typeof ndi.getSharedTextureSupport(), 'boolean');
  assert.equal(ndi.getSenderTally('missing'), null);
  assert.equal(ndi.getDroppedAudioFrames('missing'), 0);
});

test('sender configuration rejects invalid dimensions and rational rates before loading NDI', () => {
  const config = { senderName: 'contract', width: 2, height: 2, withAlpha: false };
  assert.throws(() => ndi.initializeSender({ ...config, width: 0 }), /width and height/);
  assert.throws(() => ndi.initializeSender({ ...config, frameRateN: 60 }), /provided together/);
  assert.throws(() => ndi.initializeSender({ ...config, frameRateN: '60', frameRateD: 1 }), /must be numbers/);
  for (const [frameRateN, frameRateD] of [[60.5, 1], [1, 0], [121, 1], [1, 2], [Infinity, 1]]) {
    assert.throws(
      () => ndi.initializeSender({ ...config, frameRateN, frameRateD }),
      /valid rational frame rate/,
    );
  }
  assert.equal(ndi.getRuntimeInfo().loaded, false);
});

test('video validation respects the view length and padded row stride', () => {
  const storage = new Uint8Array(24);
  assert.throws(() => ndi.sendBgraFrame('missing', storage, 2, 2, 7), /dimensions or stride/);
  assert.throws(() => ndi.sendBgraFrame('missing', storage.subarray(4, 19), 2, 2, 8), /buffer is too small/);
  assert.throws(() => ndi.sendBgraFrame('missing', storage.subarray(0, 23), 2, 2, 12), /buffer is too small/);
  assert.throws(() => ndi.sendBgraFrame('missing', storage, 2, 2, 12), /sender not initialized/);
  assert.throws(() => ndi.sendRgbaFrame('missing', storage.subarray(0, 15), 2, 2), /buffer is too small/);
  assert.throws(() => ndi.sendRgbaFrame('missing', storage.subarray(4, 20), 2, 2), /sender not initialized/);
});

test('audio validation checks sample type, length, and channel count', () => {
  assert.throws(() => ndi.sendAudioFrame('missing', new Uint8Array(4), 48000, 2, 2), /Float32Array/);
  assert.throws(() => ndi.sendAudioFrame('missing', new Float32Array(3), 48000, 2, 2), /shorter/);
  assert.throws(() => ndi.sendAudioFrame('missing', new Float32Array(0), 48000, 65536, 65536), /overflow/);
  assert.throws(() => ndi.sendAudioFrame('missing', new Float32Array(0), 48000, 0, 2), /positive/);
});

test('receiver timeouts are bounded and destroying an unknown receiver is safe', async () => {
  for (const timeout of [-1, 0.5, 5001, NaN]) {
    assert.throws(() => ndi.discoverSources(timeout), /timeoutMs/);
  }
  for (const timeout of [-1, 0.5, 101, NaN]) {
    assert.throws(() => ndi.receiveFrame('missing', timeout), /timeoutMs/);
  }
  assert.throws(() => ndi.receiveFrame('missing', 100), /receiver was not found/);
  assert.throws(() => ndi.createReceiver({ name: '' }), /name or urlAddress is invalid/);
  assert.throws(() => ndi.createReceiver({ name: 'source' }, { includeAudio: 'yes' }), /includeAudio/);
  for (const videoFormat of ['NV12', 1]) {
    assert.throws(() => ndi.createReceiver({ name: 'source' }, { videoFormat }), /videoFormat must be BGRA or I422/);
  }
  for (const bandwidth of ['low', 0]) {
    assert.throws(() => ndi.createReceiver({ name: 'source' }, { bandwidth }), /bandwidth must be highest or lowest/);
  }
  await ndi.destroyReceiver('missing');
  ndi.destroySender('missing');
});

test('GPU replay requires a cached frame', () => {
  assert.throws(() => ndi.replaySharedTextureFrame('missing'), /unavailable or busy/);
  assert.throws(() => ndi.getSharedTextureId('invalid'), TypeError);
  assert.throws(() => ndi.exportSharedTexture({}, 'invalid', ''), TypeError);
});
