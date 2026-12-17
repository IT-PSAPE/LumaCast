import { vi } from 'vitest';
import { createDefaultProject, createDefaultStreamServiceSettings, type StreamAPI, type StreamProject, type StreamWorkspace } from '@lumacast/stream-model';

export function fakeWorkspace(project: StreamProject = createDefaultProject('win32')): StreamWorkspace {
  return {
    activeCollectionId: 'collection-a', collections: [{ id: 'collection-a', name: 'Collection A' }],
    activeProfileId: 'profile-a', profiles: [{ id: 'profile-a', name: 'Profile A' }], project,
  };
}

/**
 * A StreamAPI whose calls all succeed with an empty result: enough for the studio provider to load a project and
 * stay idle. Unlisted `on*` subscriptions return an unsubscribe function; every other method resolves to `undefined`
 * unless given in `overrides`.
 */
export function createFakeStreamApi(overrides: Partial<Record<keyof StreamAPI, unknown>> = {}) {
  const calls = new Map<string, ReturnType<typeof vi.fn>>();
  const base: Record<string, unknown> = {
    platform: 'win32',
    loadProject: async () => fakeWorkspace(),
    saveProject: async () => undefined,
    getRuntimeStats: async () => ({ cpuPercent: 3, memoryMb: 128, diskFreeBytes: null, recordingBytes: null }),
    loadStreamServiceSettings: async () => createDefaultStreamServiceSettings(),
    loadAudioSettings: async () => ({ monitoringDeviceId: null }),
    listRecoveryFiles: async () => [],
    listAudioApplications: async () => [],
    listDesktopSources: async () => [],
    ...overrides,
  };
  const api = new Proxy(base, {
    get(target, key) {
      if (typeof key !== 'string' || key === 'then') return undefined;
      if (key in target) return target[key];
      let fn = calls.get(key);
      if (!fn) {
        fn = key.startsWith('on') ? vi.fn(() => () => undefined) : vi.fn(async () => undefined);
        calls.set(key, fn);
      }
      return fn;
    },
  }) as unknown as StreamAPI;
  return { api, calls };
}

/** The few browser services the provider touches on mount that jsdom lacks. Call once per test file, in `beforeEach`. */
export function stubStudioBrowser() {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { enumerateDevices: async () => [], getUserMedia: async () => { throw new Error('No media in tests'); }, addEventListener: () => undefined, removeEventListener: () => undefined },
  });
  vi.stubGlobal('ResizeObserver', class { observe() { /* sizing is not under test */ } unobserve() { /* none */ } disconnect() { /* none */ } });
}
