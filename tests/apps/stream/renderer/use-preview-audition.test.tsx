import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePreviewAudition } from '../../../../apps/stream/renderer/features/media/use-preview-audition';
import { getSourceRuntimeId } from '../../../../apps/stream/renderer/source/source-runtime';
import type { StreamSource } from '../../../../apps/stream/shared/desktop-api';

function videoSource(id: string, assetId: string): StreamSource {
  return {
    id,
    name: id,
    kind: 'media',
    mediaKind: 'video',
    assetId,
    assetExtension: 'mp4',
    visible: true,
    muted: false,
    volume: 1,
    transform: { x: 0, y: 0, width: 100, height: 100 },
  };
}

afterEach(cleanup);

describe('usePreviewAudition', () => {
  it('mounts a dedicated decoder on demand and starts only after it is ready', () => {
    const source = videoSource('clip', 'preview-asset');
    const runtimeId = getSourceRuntimeId(source);
    const props = {
      sources: [source],
      previewSourceIds: new Set([runtimeId]),
      previewOriginSourceIds: new Set([source.id]),
      scopeKey: 'collection-a',
      onError: vi.fn(),
    };
    const { result } = renderHook(() => usePreviewAudition(props));

    act(() => result.current.start(source.id));

    expect(result.current.auditionSourceIds).toEqual(new Set([runtimeId]));
    expect(result.current.elements.has(runtimeId)).toBe(false);
    expect(result.current.renderElements.has(runtimeId)).toBe(false);

    const element = {
      tagName: 'VIDEO',
      currentTime: 0,
      ended: false,
      paused: true,
      dataset: {},
      play: vi.fn(() => Promise.resolve()),
      pause: vi.fn(),
    } as unknown as HTMLVideoElement;
    act(() => {
      result.current.registerElement(runtimeId, element);
      result.current.updatePlaybackState(runtimeId, { paused: true, ended: false, ready: true });
    });

    expect(result.current.elements.get(runtimeId)).toBe(element);
    expect(result.current.renderElements.get(runtimeId)).toBe(element);
    expect(element.play).toHaveBeenCalledOnce();
  });

  it('does not carry an audition into another logical alias of the same media resource', () => {
    const firstAlias = videoSource('clip-a', 'shared-preview-asset');
    const secondAlias = videoSource('clip-b', 'shared-preview-asset');
    const runtimeId = getSourceRuntimeId(firstAlias);
    expect(getSourceRuntimeId(secondAlias)).toBe(runtimeId);
    const props = {
      sources: [firstAlias, secondAlias],
      previewSourceIds: new Set([runtimeId]),
      previewOriginSourceIds: new Set([firstAlias.id]),
      scopeKey: 'collection-a',
      onError: vi.fn(),
    };
    const { result, rerender } = renderHook(
      ({ originIds }) => usePreviewAudition({ ...props, previewOriginSourceIds: originIds }),
      { initialProps: { originIds: props.previewOriginSourceIds } },
    );

    act(() => result.current.start(firstAlias.id));
    expect(result.current.auditionSourceIds).toEqual(new Set([runtimeId]));

    rerender({ originIds: new Set([secondAlias.id]) });
    expect(result.current.auditionSourceIds).toEqual(new Set());
    act(() => result.current.start(firstAlias.id));
    expect(result.current.auditionSourceIds).toEqual(new Set());
  });

  it('clears an audition when its workspace scope changes', () => {
    const source = videoSource('clip', 'preview-asset');
    const runtimeId = getSourceRuntimeId(source);
    const props = {
      sources: [source],
      previewSourceIds: new Set([runtimeId]),
      previewOriginSourceIds: new Set([source.id]),
      scopeKey: 'collection-a',
      onError: vi.fn(),
    };
    const { result, rerender } = renderHook(({ scopeKey }) => usePreviewAudition({ ...props, scopeKey }), {
      initialProps: { scopeKey: 'collection-a' },
    });

    act(() => result.current.start(source.id));
    rerender({ scopeKey: 'collection-b' });

    expect(result.current.auditionSourceIds).toEqual(new Set());
  });
});
