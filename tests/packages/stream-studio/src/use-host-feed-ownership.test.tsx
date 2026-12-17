import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProject, type StreamAPI, type StreamSource } from '@lumacast/stream-model';
import { useCapture, type UseCaptureParams } from '../../../../packages/stream-studio/src/features/capture/use-capture';
import { useHostFeeds, type HostFeed } from '../../../../packages/stream-studio/src/features/capture/use-host-feeds';
import { getSourceRuntimeId, toRuntimeProject } from '../../../../packages/stream-studio/src/source/source-runtime';

vi.mock('../../../../packages/stream-studio/src/audio/audio-mixer', () => ({
  AudioMixerEngine: class {
    private routes = new Set<string>();
    async add(id: string) { this.routes.add(id); return true; }
    remove(id: string) { this.routes.delete(id); }
    sourceIds() { return [...this.routes]; }
    setSettings() {}
    setBalance() {}
    setProgramActive() {}
    setAudioMonitoring() {}
    setAudioTracks() {}
    setAudioFilters() { return true; }
    async setNoiseSuppression() { return true; }
    async resume() {}
    async close() {}
  },
}));

class Track extends EventTarget {
  readyState: MediaStreamTrackState = 'live';
  readonly stop = vi.fn(() => { this.readyState = 'ended'; });
  readonly clone = vi.fn(() => new Track(this.kind));
  constructor(readonly kind: 'video' | 'audio') { super(); }
}

class Stream {
  constructor(private readonly tracks: Track[]) {}
  getTracks() { return this.tracks; }
  getVideoTracks() { return this.tracks.filter((track) => track.kind === 'video'); }
  getAudioTracks() { return this.tracks.filter((track) => track.kind === 'audio'); }
}

const source: StreamSource = {
  id: 'host-original', name: 'Audience', kind: 'host-feed', hostFeedId: 'audience',
  visible: true, muted: false, volume: 1, transform: { x: 0, y: 0, width: 100, height: 100 },
};
const duplicate: StreamSource = { ...source, id: 'host-duplicate' };
const api = {
  platform: 'darwin',
  loadAudioSettings: vi.fn(async () => ({ monitoringDeviceId: '' })),
  onApplicationAudioFrame: vi.fn(() => () => undefined),
  onBrowserSourceFrame: vi.fn(() => () => undefined),
} as unknown as StreamAPI;
const onStatus = vi.fn();

function paramsFor(sources: StreamSource[]): UseCaptureParams {
  const project = createDefaultProject('darwin');
  project.scenes = [{ id: 'scene', name: 'Scene', sources }];
  project.activeSceneId = project.liveSceneId = 'scene';
  const runtimeProject = toRuntimeProject(project);
  const allSources = runtimeProject.scenes[0]!.sources;
  const activeSourceIds = new Set(allSources.map(({ id }) => id));
  return {
    api, project: runtimeProject, projectRef: { current: runtimeProject },
    allSources, allSourcesRef: { current: allSources }, programProject: runtimeProject,
    programSourceIds: new Set(), activeSourceIds, activeSourceIdsRef: { current: activeSourceIds },
    liveScene: runtimeProject.scenes[0]!, setActionError: vi.fn(), working: false, setWorking: vi.fn(),
    displayCaptureSystemAudio: false, imageElements: { current: new Map() }, closeSourceMenu: vi.fn(),
    addToActiveScene: (source) => source, updateSource: vi.fn(),
  };
}

function feed(id: string, stream: Stream | null): HostFeed {
  return { id, name: id, stream: stream as unknown as MediaStream | null, audible: false };
}

const originalDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
beforeEach(() => {
  vi.stubGlobal('MediaStream', Stream);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: Object.assign(new EventTarget(), { enumerateDevices: vi.fn(async () => []) }),
  });
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (originalDevices) Object.defineProperty(navigator, 'mediaDevices', originalDevices);
  else Reflect.deleteProperty(navigator, 'mediaDevices');
});

describe('host-feed runtime ownership', () => {
  it('releases Program sound with the picture while leaving the host tracks alone', async () => {
    const audibleSource = { ...source, captureAudioEnabled: true };
    const params = paramsFor([audibleSource]);
    const video = new Track('video');
    const audio = new Track('audio');
    const live: HostFeed = { ...feed('audience', new Stream([video, audio])), audible: true };
    const view = renderHook(({ feeds }) => {
      const capture = useCapture(params);
      useHostFeeds({ scopeKey: 'workspace-a', feeds, sources: params.allSources, activeIds: params.activeSourceIds,
        attachRuntime: capture.attachRuntime, stopHostFeedRuntime: capture.stopHostFeedRuntime, onStatus });
      return capture;
    }, { initialProps: { feeds: [live] } });
    await act(async () => {});
    const id = getSourceRuntimeId(audibleSource);
    const copy = view.result.current.runtimes.current.get(id)!;
    expect(copy.getAudioTracks()).toHaveLength(1);
    expect(view.result.current.mixer.current?.sourceIds()).toContain(id);
    view.rerender({ feeds: [feed('audience', null)] });
    expect(view.result.current.mixer.current?.sourceIds()).not.toContain(id);
    expect(copy.getTracks().every((track) => track.readyState === 'ended')).toBe(true);
    expect(video.stop).not.toHaveBeenCalled();
    expect(audio.stop).not.toHaveBeenCalled();
  });

  it('attaches duplicates only through the feed hook and releases stale copies on off, on, and route changes', async () => {
    const firstTrack = new Track('video');
    const secondTrack = new Track('video');
    const stageTrack = new Track('video');
    const firstFeed = new Stream([firstTrack]);
    const secondFeed = new Stream([secondTrack]);
    const stageFeed = new Stream([stageTrack]);
    const initial = { params: paramsFor([source]), feeds: [feed('audience', firstFeed)] };
    const view = renderHook(({ params, feeds }) => {
      const capture = useCapture(params);
      useHostFeeds({
        scopeKey: 'workspace-a', feeds, sources: params.allSources, activeIds: params.activeSourceIds,
        attachRuntime: capture.attachRuntime, stopHostFeedRuntime: capture.stopHostFeedRuntime, onStatus,
      });
      return capture;
    }, { initialProps: initial });

    const sourceId = getSourceRuntimeId(source);
    const duplicateId = getSourceRuntimeId(duplicate);
    expect(firstTrack.clone).toHaveBeenCalledTimes(1);
    expect(view.result.current.runtimes.current.has(sourceId)).toBe(true);

    await act(async () => {
      const lease = await view.result.current.createSceneRuntimePort(new Set([source.id]))
        .duplicateSceneRuntimes([{ source, duplicate }]);
      lease.commit();
    });
    expect(firstTrack.clone).toHaveBeenCalledTimes(1);
    expect(view.result.current.runtimes.current.has(duplicateId)).toBe(false);

    const both = paramsFor([source, duplicate]);
    view.rerender({ params: both, feeds: [feed('audience', firstFeed)] });
    expect(firstTrack.clone).toHaveBeenCalledTimes(2);
    const oldCopy = view.result.current.runtimes.current.get(duplicateId)!;
    expect(oldCopy.getTracks()[0]!.readyState).toBe('live');

    view.rerender({ params: both, feeds: [feed('audience', null)] });
    expect(view.result.current.runtimes.current.has(sourceId)).toBe(false);
    expect(view.result.current.runtimes.current.has(duplicateId)).toBe(false);
    expect(oldCopy.getTracks()[0]!.readyState).toBe('ended');
    expect(firstTrack.stop).not.toHaveBeenCalled();

    view.rerender({ params: both, feeds: [feed('audience', secondFeed)] });
    const newCopy = view.result.current.runtimes.current.get(duplicateId)!;
    expect(newCopy).not.toBe(oldCopy);
    expect(newCopy.getTracks()[0]!.readyState).toBe('live');
    expect(secondTrack.clone).toHaveBeenCalledTimes(2);
    act(() => view.result.current.stopHostFeedRuntime(duplicateId, oldCopy));
    expect(view.result.current.runtimes.current.get(duplicateId)).toBe(newCopy);

    const rerouted = { ...duplicate, hostFeedId: 'stage' };
    const stageId = getSourceRuntimeId(rerouted);
    view.rerender({ params: paramsFor([source, rerouted]), feeds: [feed('audience', secondFeed), feed('stage', stageFeed)] });
    expect(view.result.current.runtimes.current.has(duplicateId)).toBe(false);
    expect(newCopy.getTracks()[0]!.readyState).toBe('ended');
    expect(view.result.current.runtimes.current.get(stageId)?.getTracks()[0]!.readyState).toBe('live');
    expect(stageTrack.clone).toHaveBeenCalledOnce();
    expect(stageTrack.stop).not.toHaveBeenCalled();
  });

  it('reattaches when a workspace reset reuses the same source ID and feed', async () => {
    const params = paramsFor([source]);
    const track = new Track('video');
    const feeds = [feed('audience', new Stream([track]))];
    const view = renderHook(({ scopeKey }) => {
      const capture = useCapture(params);
      useHostFeeds({ scopeKey, feeds, sources: params.allSources, activeIds: params.activeSourceIds,
        attachRuntime: capture.attachRuntime, stopHostFeedRuntime: capture.stopHostFeedRuntime, onStatus });
      return capture;
    }, { initialProps: { scopeKey: 'workspace-a' } });
    const id = getSourceRuntimeId(source);
    const oldCopy = view.result.current.runtimes.current.get(id)!;
    await act(async () => {
      view.result.current.resetForWorkspaceChange();
      view.rerender({ scopeKey: 'workspace-b' });
    });
    const newCopy = view.result.current.runtimes.current.get(id);
    expect(oldCopy.getTracks()[0]!.readyState).toBe('ended');
    expect(newCopy).toBeDefined();
    expect(newCopy).not.toBe(oldCopy);
    expect(newCopy!.getTracks()[0]!.readyState).toBe('live');
    expect(track.clone).toHaveBeenCalledTimes(2);
    expect(track.stop).not.toHaveBeenCalled();
  });
});
