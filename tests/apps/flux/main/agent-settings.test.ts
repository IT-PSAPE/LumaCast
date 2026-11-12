// @vitest-environment node
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AgentSettingsController } from '../../../../apps/flux/main/agent-settings';

async function setup(saved?: object) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'flux-agent-'));
  if (saved) await writeFile(path.join(dataDir, 'settings.json'), JSON.stringify(saved));
  const close = vi.fn(async () => {});
  const start = vi.fn(async () => ({ url: 'http://127.0.0.1:1/mcp', close }));
  const controller = new AgentSettingsController({
    dataDir, token: 't', commands: {} as never, clientConfig: () => '{}', start: start as never,
  });
  return { dataDir, controller, start, close };
}
const exists = (file: string) => stat(file).then(() => true, () => false);

describe('agent endpoint opt-in', () => {
  it('stays off on a fresh install: nothing listens and no token file exists', async () => {
    const { dataDir, controller, start } = await setup();
    await controller.restore();
    expect(start).not.toHaveBeenCalled();
    expect(controller.state()).toMatchObject({ enabled: false, endpoint: undefined });
    expect(await exists(path.join(dataDir, 'mcp-connection.json'))).toBe(false);
  });

  it('stays off for settings saved before the toggle existed', async () => {
    const { controller, start } = await setup({ roots: [] });
    await controller.restore();
    expect(start).not.toHaveBeenCalled();
    expect(controller.state().enabled).toBe(false);
  });

  it('enabling starts the endpoint, writes the 0600 connection file and persists the choice', async () => {
    const { dataDir, controller, start } = await setup();
    await controller.restore();
    const state = await controller.update(true, []);
    expect(start).toHaveBeenCalledTimes(1);
    expect(state).toMatchObject({ enabled: true, endpoint: 'http://127.0.0.1:1/mcp' });
    expect(((await stat(path.join(dataDir, 'mcp-connection.json'))).mode & 0o777)).toBe(0o600);
    expect(JSON.parse(await readFile(path.join(dataDir, 'settings.json'), 'utf8'))).toEqual({ enabled: true, roots: [] });
  });

  it('restores an enabled choice on the next launch', async () => {
    const { controller, start } = await setup({ enabled: true, roots: [] });
    await controller.restore();
    expect(start).toHaveBeenCalledTimes(1);
    expect(controller.state().enabled).toBe(true);
  });

  it('disabling closes the endpoint and deletes the token file', async () => {
    const { dataDir, controller, close } = await setup();
    await controller.restore();
    await controller.update(true, []);
    const state = await controller.update(false, []);
    expect(close).toHaveBeenCalledTimes(1);
    expect(state).toMatchObject({ enabled: false, endpoint: undefined });
    expect(await exists(path.join(dataDir, 'mcp-connection.json'))).toBe(false);
    expect(JSON.parse(await readFile(path.join(dataDir, 'settings.json'), 'utf8')).enabled).toBe(false);
  });
});
