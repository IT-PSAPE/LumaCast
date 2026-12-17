import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@lumacast/stream-model';
import { STREAM_CHANNELS } from '../../../../apps/cast/main/bridge-channels';

const root = path.resolve(__dirname, '../../../..');
const mainDir = path.join(root, 'apps/cast/main');

function sourcesUnder(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) return sourcesUnder(full);
    return full.endsWith('.ts') ? [full] : [];
  });
}

const exposed = vi.hoisted(() => new Map<string, Record<string, unknown>>());
const ipcRenderer = vi.hoisted(() => ({ invoke: vi.fn(async () => undefined), send: vi.fn(), on: vi.fn(), removeListener: vi.fn() }));

describe('preload exposes both APIs', () => {
  beforeEach(() => { exposed.clear(); vi.clearAllMocks(); vi.resetModules(); });

  async function loadPreload() {
    vi.doMock('electron', () => ({
      contextBridge: { exposeInMainWorld: (name: string, api: Record<string, unknown>) => { exposed.set(name, api); } },
      ipcRenderer,
      webUtils: { getPathForFile: () => '/dropped' },
    }));
    await import('../../../../apps/cast/main/preload');
  }

  it('keeps castApi and adds streamApi, built from the channels LumaStream uses', async () => {
    await loadPreload();
    expect([...exposed.keys()].sort()).toEqual(['castApi', 'streamApi']);
    const castApi = exposed.get('castApi')!;
    const streamApi = exposed.get('streamApi')!;
    expect(typeof castApi.getSystemFigures).toBe('function');
    expect(typeof castApi.reloadRenderer).toBe('function');
    expect(typeof streamApi.loadProject).toBe('function');
    expect(typeof streamApi.ndi).toBe('object');
    // The Zoom media-port forwarder is registered by createStreamApi.
    expect(ipcRenderer.on).toHaveBeenCalledWith(IPC_CHANNELS.zoomMediaPort, expect.any(Function));
  });

  it('tells main while a studio is there to answer a save request', async () => {
    await loadPreload();
    expect(ipcRenderer.send).not.toHaveBeenCalled();
    const stop = (exposed.get('streamApi')!.onProjectFlush as (listener: () => void) => () => void)(vi.fn());
    expect(ipcRenderer.send).toHaveBeenLastCalledWith(IPC_CHANNELS.projectFlushListening, true);
    stop();
    expect(ipcRenderer.send).toHaveBeenLastCalledWith(IPC_CHANNELS.projectFlushListening, false);
  });

  it('starts the stream runtime only when the renderer asks, and does nothing at load', async () => {
    await loadPreload();
    expect(ipcRenderer.invoke).not.toHaveBeenCalled();
    await (exposed.get('castApi')!.startStreamRuntime as () => Promise<void>)();
    expect(ipcRenderer.invoke).toHaveBeenCalledExactlyOnceWith(STREAM_CHANNELS.start);
  });

  it("does not collide with Cast's channels", async () => {
    const { IPC } = await import('@lumacast/protocol');
    const cast = new Set<string>([...Object.values(IPC), ...Object.values(STREAM_CHANNELS)]);
    for (const channel of Object.values(IPC_CHANNELS)) expect(cast.has(channel)).toBe(false);
  });
});

describe('what LumaCast must not take from LumaStream', () => {
  const sources = sourcesUnder(mainDir).map((file) => [path.relative(root, file), readFileSync(file, 'utf8')] as const);

  it('registers custom schemes exactly once, together', () => {
    const registrations = sources.filter(([, text]) => text.includes('registerSchemesAsPrivileged('));
    expect(registrations.map(([file]) => file)).toEqual(['apps/cast/main/index.ts']);
    const [, index] = registrations[0]!;
    expect(index.match(/registerSchemesAsPrivileged\(/g)).toHaveLength(1);
    expect(index).toContain("scheme: 'cast-media'");
    expect(index).toContain('...STREAM_HOST_SCHEMES');
    const hostSources = sourcesUnder(path.join(root, 'packages/stream-host/src')).map((file) => readFileSync(file, 'utf8'));
    expect(hostSources.some((text) => text.includes('registerSchemesAsPrivileged('))).toBe(false);
  });

  it('keeps Cast as the owner of its name, data folder, instance lock, menu and quit', () => {
    const runtime = readFileSync(path.join(mainDir, 'stream/stream-runtime.ts'), 'utf8');
    expect(runtime).not.toMatch(/setName\(|setPath\(|requestSingleInstanceLock|Menu\./);
    expect(runtime).toContain("mode: 'embedded'");
    expect(runtime).toContain("path.join(userDataPath, 'stream')");
    const index = readFileSync(path.join(mainDir, 'index.ts'), 'utf8');
    expect(index.match(/app\.setName\(/g)).toHaveLength(1);
    expect(index).not.toContain('requestSingleInstanceLock');
    expect(index).not.toContain('applyApplicationMenu');
  });

  it("does not hide the stream runtime's windows while shutdown is delayed", () => {
    const index = readFileSync(path.join(mainDir, 'index.ts'), 'utf8');
    expect(index).toMatch(/!streamHost\.isHelperWindow\(window\)\) window\.hide\(\)/);
  });

  it('asks before anything of Cast shuts down, and leaves lost-page cleanup to the stream host', () => {
    const index = readFileSync(path.join(mainDir, 'index.ts'), 'utf8');
    const beforeQuit = index.slice(index.indexOf("app.on('before-quit'"));
    expect(beforeQuit.indexOf('quitGate.handleBeforeQuit(event)')).toBeGreaterThan(-1);
    expect(beforeQuit.indexOf('quitGate.handleBeforeQuit(event)')).toBeLessThan(beforeQuit.indexOf('isShuttingDown = true'));
    expect(beforeQuit.indexOf('quitGate.handleBeforeQuit(event)')).toBeLessThan(beforeQuit.indexOf("teardownNdi('before-quit')"));
    expect(beforeQuit.indexOf('streamHost.teardown()')).toBeLessThan(beforeQuit.indexOf('disposeIpcHandlers()'));
    expect(index).toContain('streamHost.attachWindow(window)');
    expect(index).toContain('attachUnloadGate(window.webContents, streamHost, {');
    // A reload that is refused or fails to save must find its outputs still running.
    expect(index).not.toMatch(/did-start-navigation/);
    expect(index).not.toMatch(/function blackoutNdiOutputs[\s\S]{0,200}streamHost\./);
  });
});

describe('utility bundle names', () => {
  it("never reuse a file name: the stream runtime's NDI host would overwrite Cast's", () => {
    const config = readFileSync(path.join(root, 'apps/cast/electron.vite.config.ts'), 'utf8');
    const outputs = [...config.matchAll(/output: '([^']+)'/g)].map((match) => match[1]!);
    expect(outputs).toEqual(expect.arrayContaining(['ndi-host.js', 'stream-ndi-host.js', 'stream-presentation-worker.js']));
    expect(new Set(outputs).size).toBe(outputs.length);
    // SSR library builds name the file after the entry key, so it must be the output name.
    expect(config).toContain("entry: { [host.output.replace(/\\.js$/, '')]:");
    const runtime = readFileSync(path.join(mainDir, 'stream/stream-runtime.ts'), 'utf8');
    expect(runtime).toContain("ndiHostFile: 'stream-ndi-host.js'");
    expect(runtime).toContain("presentationWorkerFile: 'stream-presentation-worker.js'");
  });

  it('keeps the sandboxed preload free of workspace requires', () => {
    const config = readFileSync(path.join(root, 'apps/cast/electron.vite.config.ts'), 'utf8');
    expect(config).toMatch(/BUNDLED_WORKSPACE_PACKAGES = \[[\s\S]*'@lumacast\/stream-model'/);
    expect(config).toMatch(/preload: \{\s*plugins: \[externalizeDepsPlugin\(\{ exclude: \[\.\.\.BUNDLED_WORKSPACE_PACKAGES\] \}\)\]/);
  });
});
