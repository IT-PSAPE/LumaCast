import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCaptureCore } from '../../../../packages/stream-studio/src/features/capture/capture-core';
import type { UseCaptureParams } from '../../../../packages/stream-studio/src/features/capture/use-capture';
import { useDesktopCapturePicker } from '../../../../packages/stream-studio/src/features/capture/use-desktop-capture-picker';
import { createDefaultProject, type StreamAPI, type StreamProject, type StreamSource } from '@lumacast/stream-model';
import { toRuntimeProject } from '../../../../packages/stream-studio/src/source/source-runtime';

vi.mock('../../../../packages/stream-studio/src/audio/audio-mixer', () => ({
  AudioMixerEngine: class {
    sourceIds = vi.fn(() => []);
    close = vi.fn(async () => undefined);
  },
}));

beforeEach(() => {
  const mediaDevices = new EventTarget() as EventTarget & { enumerateDevices: () => Promise<MediaDeviceInfo[]> };
  mediaDevices.enumerateDevices = async () => [];
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: mediaDevices });
});
afterEach(cleanup);

function source(id: string, overrides: Partial<StreamSource> = {}): StreamSource {
  return { id, name: id, kind: 'camera', visible: true, locked: false, muted: false, volume: 1, transform: { x: 0, y: 0, width: 10, height: 10 }, ...overrides } as StreamSource;
}

function paramsFor(sources: StreamSource[], overrides: Partial<UseCaptureParams> = {}): UseCaptureParams {
  const project: StreamProject = createDefaultProject('darwin');
  project.scenes = [{ id: 'scene', name: 'Scene', sources }];
  project.activeSceneId = 'scene';
  const runtime = toRuntimeProject(project);
  const all = runtime.scenes[0]!.sources;
  return {
    api: {
      platform: 'darwin',
      loadAudioSettings: vi.fn(async () => ({ monitoringDeviceId: '' })),
      saveAudioSettings: vi.fn(async () => undefined),
      listDesktopSources: vi.fn(async () => []),
    } as unknown as StreamAPI,
    project: runtime,
    projectRef: { current: runtime },
    allSources: all,
    allSourcesRef: { current: all },
    programProject: runtime,
    programSourceIds: new Set(),
    retainedSourceIds: new Set(),
    liveScene: runtime.scenes[0]!,
    activeSourceIds: new Set(all.map((item) => item.id)),
    activeSourceIdsRef: { current: new Set(all.map((item) => item.id)) },
    setActionError: vi.fn(),
    working: false,
    setWorking: vi.fn(),
    displayCaptureSystemAudio: false,
    imageElements: { current: new Map() },
    closeSourceMenu: vi.fn(),
    addToActiveScene: vi.fn((next) => next),
    updateSource: vi.fn(),
    ...overrides,
  };
}

describe('useCaptureCore', () => {
  it('sets and clears a per-source status, leaving other sources untouched', () => {
    const { result } = renderHook(() => useCaptureCore(paramsFor([source('a'), source('b')])));
    act(() => result.current.setSourceStatus('a', { state: 'starting' }));
    act(() => result.current.setSourceStatus('b', { state: 'ready' }));
    expect(result.current.sourceStatuses).toEqual({ a: { state: 'starting' }, b: { state: 'ready' } });
    act(() => result.current.clearSourceStatus('a'));
    expect(result.current.sourceStatuses).toEqual({ b: { state: 'ready' } });
  });

  it('reports ownership from current sources, Program and retained transition sources', () => {
    const params = paramsFor([source('a')], { programSourceIds: new Set(['program-only']), retainedSourceIds: new Set(['retained']) });
    const { result } = renderHook(() => useCaptureCore(params));
    expect(result.current.hasRuntimeOwner(params.allSources[0]!.id)).toBe(true);
    expect(result.current.hasRuntimeOwner('program-only')).toBe(true);
    expect(result.current.hasRuntimeOwner('retained')).toBe(true);
    expect(result.current.hasRuntimeOwner('gone')).toBe(false);
  });

  it('finds a source by origin id, optionally constrained by kind', () => {
    const { result } = renderHook(() => useCaptureCore(paramsFor([source('a'), source('m', { kind: 'microphone' })])));
    expect(result.current.findSourceByOrigin('m')?.kind).toBe('microphone');
    expect(result.current.findSourceByOrigin('m', 'camera')).toBeUndefined();
    expect(result.current.findSourceByOrigin('missing')).toBeUndefined();
  });

  it('records a camera-audio failure as a warning status and an action error', () => {
    const params = paramsFor([source('a')]);
    const { result } = renderHook(() => useCaptureCore(params));
    act(() => result.current.reportCameraAudioFailure('a', new Error('mic busy')));
    expect(result.current.sourceStatuses.a).toMatchObject({ state: 'warning' });
    expect(params.setActionError).toHaveBeenCalledWith(expect.stringContaining('mic busy'));
  });

  it('releasing ownership bumps the epoch and drops restore bookkeeping for that source only', () => {
    const { result } = renderHook(() => useCaptureCore(paramsFor([source('a')])));
    result.current.desktopRestoreAttempts.current.set('a', { signature: 's', attempts: 1, inFlight: false, ownershipEpoch: 0 });
    result.current.desktopRestoreAttempts.current.set('b', { signature: 's', attempts: 1, inFlight: false, ownershipEpoch: 0 });
    result.current.inputRestoreAttempts.current.add('a:default:0');
    result.current.inputRestoreAttempts.current.add('b:default:0');
    result.current.releaseRuntimeOwnership('a');
    expect(result.current.runtimeOwnershipEpochs.current.get('a')).toBe(1);
    expect([...result.current.desktopRestoreAttempts.current.keys()]).toEqual(['b']);
    expect([...result.current.inputRestoreAttempts.current]).toEqual(['b:default:0']);
  });
});

describe('useDesktopCapturePicker', () => {
  it('opens the picker with the listed sources and resets all picker state', async () => {
    const params = paramsFor([]);
    (params.api.listDesktopSources as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 'screen:1', name: 'Display', kind: 'screen' }]);
    const { result } = renderHook(() => {
      const core = useCaptureCore(params);
      return useDesktopCapturePicker(core, params, { attachRuntime: vi.fn(), startNativeAudioRuntime: vi.fn() });
    });
    await act(async () => { await result.current.openCapturePicker('screen'); });
    expect(result.current.captureKind).toBe('screen');
    expect(result.current.captureOptions).toHaveLength(1);
    act(() => result.current.resetPicker());
    expect(result.current.captureKind).toBeNull();
    expect(result.current.captureOptions).toBeNull();
    expect(result.current.captureAudioMode).toBe('off');
  });

  it('reports a listing failure and leaves the picker closed', async () => {
    const params = paramsFor([]);
    (params.api.listDesktopSources as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('denied'));
    const { result } = renderHook(() => {
      const core = useCaptureCore(params);
      return useDesktopCapturePicker(core, params, { attachRuntime: vi.fn(), startNativeAudioRuntime: vi.fn() });
    });
    await act(async () => { await result.current.openCapturePicker('window'); });
    expect(result.current.captureOptions).toBeNull();
    expect(params.setActionError).toHaveBeenLastCalledWith(expect.stringContaining('denied'));
  });
});
