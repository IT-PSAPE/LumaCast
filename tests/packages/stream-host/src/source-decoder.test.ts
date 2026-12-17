import { describe, expect, it } from 'vitest';
import { MAX_SOURCE_TEXT_LENGTH } from '@lumacast/stream-model';
import { decodeSource } from '../../../../packages/stream-host/src/source-decoder';

function source(overrides: Record<string, unknown> = {}) {
  return {
    id: 'source-id',
    name: 'Clip',
    kind: 'media',
    mediaKind: 'video',
    assetId: '7d09a69c-8726-45ce-98d2-9e6f72cf1735',
    assetExtension: 'mp4',
    visible: true,
    muted: false,
    volume: 1,
    transform: { x: 0, y: 0, width: 1920, height: 1080 },
    ...overrides,
  };
}

describe('source audio monitoring defaults', () => {
  it('defaults legacy file audio and video to Program plus local monitoring', () => {
    expect(decodeSource(source()).audioMonitoring).toBe('monitor-and-output');
    expect(decodeSource(source({ mediaKind: 'audio', assetExtension: 'wav' })).audioMonitoring).toBe('monitor-and-output');
  });

  it('preserves an explicit saved Off choice and keeps missing capture monitoring off', () => {
    expect(decodeSource(source({ audioMonitoring: 'off' })).audioMonitoring).toBe('off');
    expect(decodeSource(source({ kind: 'microphone', mediaKind: undefined, assetId: undefined, assetExtension: undefined })).audioMonitoring).toBe('off');
  });
});

describe('app output sources', () => {
  const output = (hostFeedId: unknown) => source({ kind: 'host-feed', mediaKind: undefined, assetId: undefined, assetExtension: undefined, hostFeedId });

  it('keeps the output a source shows', () => {
    expect(decodeSource(output('audience'))).toMatchObject({ kind: 'host-feed', hostFeedId: 'audience' });
  });

  it.each([undefined, '', 7, 'x'.repeat(129)])('rejects %j as the output', (hostFeedId) => {
    expect(() => decodeSource(output(hostFeedId))).toThrow('invalid output source');
  });
});

describe('source text validation', () => {
  const textSource = (text: string) => source({
    kind: 'text', mediaKind: undefined, assetId: undefined, assetExtension: undefined, name: 'Lower third', text,
  });

  it('accepts text at the limit and identifies an oversized source inside a group', () => {
    expect(decodeSource(textSource('x'.repeat(MAX_SOURCE_TEXT_LENGTH))).text).toHaveLength(MAX_SOURCE_TEXT_LENGTH);
    const group = source({
      kind: 'group', name: 'Overlay', mediaKind: undefined, assetId: undefined, assetExtension: undefined,
      children: [textSource('x'.repeat(MAX_SOURCE_TEXT_LENGTH + 1))],
    });
    expect(() => decodeSource(group)).toThrow('Project contains invalid text. Source “Lower third”.');
  });
});
