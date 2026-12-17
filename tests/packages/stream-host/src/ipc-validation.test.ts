import { describe, expect, it } from 'vitest';
import { requireBoolean, requireId, requireOneOf } from '../../../../packages/stream-host/src/ipc-validation';

describe('Stream IPC validators', () => {
  it('accepts ids up to the limit and rejects longer or non-string values', () => {
    expect(requireId('a'.repeat(128), 'bad')).toHaveLength(128);
    expect(() => requireId('a'.repeat(129), 'bad id')).toThrow('bad id');
    expect(() => requireId(42, 'bad id')).toThrow('bad id');
    expect(() => requireId('abc', 'short', 2)).toThrow('short');
  });
  it('requires strict booleans and allow-listed strings', () => {
    expect(requireBoolean(false, 'x')).toBe(false);
    expect(() => requireBoolean('true', 'not boolean')).toThrow('not boolean');
    expect(requireOneOf('screen', ['screen', 'window'], 'x')).toBe('screen');
    expect(() => requireOneOf('camera', ['screen', 'window'], 'bad kind')).toThrow('bad kind');
    expect(() => requireOneOf(undefined, ['screen'], 'bad kind')).toThrow('bad kind');
  });
});

import { createDefaultStreamServiceSettings } from '@lumacast/stream-model';
import {
  decodeRecordingOutputSettings, decodeStreamOutputSettings, decodeStreamServiceSettingsPayload, requireProjectPayload, requireRecord,
} from '../../../../packages/stream-host/src/ipc-validation';

const streamOutput = {
  width: 1920, height: 1080, frameRate: 30, videoBitrateKbps: 6000, audioBitrateKbps: 160,
  rateControl: 'cbr', encoder: 'libopenh264', encoderQuality: 60, hardwareEncoding: false, keyframeIntervalSeconds: 2,
};
const recordingOutput = {
  container: 'mkv', frameRate: 30, videoBitrateKbps: 8000, audioBitrateKbps: 160, audioTracks: [1, 2],
  rateControl: 'cbr', encoder: 'libopenh264', encoderQuality: 60, hardwareEncoding: false, keyframeIntervalSeconds: 2,
};

describe('Stream IPC settings decoders', () => {
  it('accepts well-formed stream output settings and drops unknown fields', () => {
    expect(decodeStreamOutputSettings({ ...streamOutput, extra: '--evil' })).toEqual(streamOutput);
  });

  it.each([
    ['null', null],
    ['an array', []],
    ['a string', 'x'],
    ['odd width', { ...streamOutput, width: 1921 }],
    ['float bitrate', { ...streamOutput, videoBitrateKbps: 6000.5 }],
    ['string bitrate', { ...streamOutput, videoBitrateKbps: '6000' }],
    ['NaN frame rate', { ...streamOutput, frameRate: Number.NaN }],
    ['unknown encoder', { ...streamOutput, encoder: 'rm -rf' }],
    ['unsupported rate control', { ...streamOutput, rateControl: 'quality' }],
    ['non-boolean hardware flag', { ...streamOutput, hardwareEncoding: 'yes' }],
    ['keyframe interval out of range', { ...streamOutput, keyframeIntervalSeconds: 99 }],
  ])('rejects stream output settings: %s', (_label, value) => {
    expect(() => decodeStreamOutputSettings(value)).toThrow(/outside the supported range/);
  });

  it('accepts recording settings and rejects malformed ones', () => {
    expect(decodeRecordingOutputSettings(recordingOutput)).toEqual(recordingOutput);
    for (const bad of [
      { ...recordingOutput, container: 'avi' },
      { ...recordingOutput, audioTracks: [1, 1] },
      { ...recordingOutput, audioTracks: [7] },
      { ...recordingOutput, audioTracks: 'all' },
      { ...recordingOutput, videoBitrateKbps: 100 },
      undefined,
    ]) expect(() => decodeRecordingOutputSettings(bad)).toThrow(/outside the supported range/);
  });

  it('accepts default service settings and rejects wrong types, unknown services and oversized strings', () => {
    const defaults = createDefaultStreamServiceSettings();
    expect(decodeStreamServiceSettingsPayload(defaults)).toEqual(defaults);
    for (const bad of [
      null,
      { ...defaults, service: 'myspace' },
      { ...defaults, streamKey: 42 },
      { ...defaults, streamKey: 'k'.repeat(513) },
      { ...defaults, streamKeyDestination: 'youtube:unknown' },
      { ...defaults, streamKeys: { 'twitch:default': 'k'.repeat(513) } },
      { ...defaults, streamKeys: { 'custom:rtmp://one/live': 'a', 'custom:rtmp://two/live': 'b' } },
      { ...defaults, streamKeys: { 'unknown:default': 'a' } },
      { ...defaults, youtube: null },
      { ...defaults, zoom: { ...defaults.zoom, durationMinutes: 'long' } },
      { ...defaults, youtube: { ...defaults.youtube, privacy: 'secret' } },
    ]) expect(() => decodeStreamServiceSettingsPayload(bad)).toThrow(/invalid/);
  });

  it('gates project payloads by shape and size', () => {
    expect(requireProjectPayload({ version: 1, output: {}, scenes: [], activeSceneId: 'a' })).toBeTruthy();
    for (const bad of [null, [], 'x', { version: 1 }, { version: '1', output: {}, scenes: [], activeSceneId: 'a' }, { version: 1, output: [], scenes: [], activeSceneId: 'a' }]) {
      expect(() => requireProjectPayload(bad)).toThrow(/project data is invalid/);
    }
    expect(() => requireRecord(3, 'nope')).toThrow('nope');
  });
});
