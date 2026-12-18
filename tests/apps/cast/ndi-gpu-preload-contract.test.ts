import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { NDI_GPU_SCENE_CHANNEL, NDI_GPU_SCENE_READY_CHANNEL, type NdiGpuOutputApi } from '@lumacast/protocol';

const bridge = vi.hoisted(() => ({ exposeInMainWorld: vi.fn() }));
const renderer = vi.hoisted(() => ({ emitter: null as unknown as EventEmitter, send: vi.fn() }));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  renderer.emitter = Object.assign(new EventEmitter(), { send: renderer.send });
  return { contextBridge: bridge, ipcRenderer: renderer.emitter };
});

describe('sandboxed NDI GPU preload', () => {
  it('exposes scene subscription, cleanup and readiness over the protocol channels', async () => {
    await import('../../../apps/cast/main/ndi-gpu-preload');
    expect(bridge.exposeInMainWorld).toHaveBeenCalledOnce();
    const [name, api] = bridge.exposeInMainWorld.mock.calls[0] as [string, NdiGpuOutputApi];
    expect(name).toBe('ndiGpuApi');
    const callback = vi.fn();
    const unsubscribe = api.onScene(callback);
    const scene = { revisionId: 'r1' };
    (renderer.emitter as EventEmitter).emit(NDI_GPU_SCENE_CHANNEL, {}, scene);
    expect(callback).toHaveBeenCalledExactlyOnceWith(scene);
    api.ready('r1');
    expect(renderer.send).toHaveBeenCalledExactlyOnceWith(NDI_GPU_SCENE_READY_CHANNEL, 'r1');
    unsubscribe();
    (renderer.emitter as EventEmitter).emit(NDI_GPU_SCENE_CHANNEL, {}, scene);
    expect(callback).toHaveBeenCalledOnce();
    api.ready();
    expect(renderer.send).toHaveBeenLastCalledWith(NDI_GPU_SCENE_READY_CHANNEL, undefined);
  });
});
