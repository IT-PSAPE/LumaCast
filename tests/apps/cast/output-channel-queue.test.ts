import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setOutputChannelEnabled } from '../../../apps/cast/renderer/contexts/output-channels/use-output-channels';

const fixture = vi.hoisted(() => ({
  channels: [
    { id: 'audience', input: 'show-program', destination: { kind: 'ndi', sender: 'audience' } },
    { id: 'display', input: 'show-program', destination: { kind: 'display' } },
  ],
  activeIds: new Set<string>(),
  ndi: { audience: false } as Record<string, boolean>,
  setNdi: vi.fn<(sender: string, enabled: boolean) => Promise<void>>(),
  setActive: vi.fn<(id: string, enabled: boolean) => void>(),
}));

vi.mock('../../../apps/cast/renderer/contexts/app-store', () => ({
  useAppStore: { getState: () => ({ ndiOutputState: fixture.ndi, setNdiOutputEnabled: fixture.setNdi }) },
}));
vi.mock('../../../apps/cast/renderer/contexts/app-context', () => ({ useNdiOutputStatus: () => ({}) }));
vi.mock('../../../apps/cast/renderer/contexts/output-channels/output-channels-store', () => ({
  useOutputChannelsStore: {
    getState: () => ({ channels: fixture.channels, activeIds: fixture.activeIds, setActive: fixture.setActive }),
  },
}));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  fixture.ndi.audience = false;
  fixture.activeIds = new Set();
  fixture.setNdi.mockImplementation(async (sender, enabled) => { fixture.ndi[sender] = enabled; });
  fixture.setActive.mockImplementation((id, enabled) => {
    if (enabled) fixture.activeIds.add(id);
    else fixture.activeIds.delete(id);
  });
});

describe('queued output switches', () => {
  it('checks live state at the head of the queue and releases it without switching', async () => {
    const sending = deferred();
    fixture.setNdi.mockImplementationOnce(async (sender, enabled) => {
      await sending.promise;
      fixture.ndi[sender] = enabled;
    });
    const first = setOutputChannelEnabled('audience', true);
    const canSwitch = vi.fn(() => !fixture.ndi.audience);
    const second = setOutputChannelEnabled('display', true, canSwitch);
    expect(canSwitch).not.toHaveBeenCalled();

    sending.resolve();
    await expect(first).resolves.toMatchObject({ audience: true });
    await expect(second).resolves.toBeNull();
    expect(canSwitch).toHaveBeenCalledTimes(1);
    expect(fixture.setActive).not.toHaveBeenCalled();

    // Permission can be requested by the caller without blocking other switches.
    await expect(setOutputChannelEnabled('display', true)).resolves.toEqual({ display: true });
    expect(fixture.setActive).toHaveBeenCalledWith('display', true);
  });

  it('does not switch a cancelled request after an earlier switch finishes', async () => {
    const sending = deferred();
    let cancelled = false;
    fixture.setNdi.mockImplementationOnce(async (sender, enabled) => {
      await sending.promise;
      fixture.ndi[sender] = enabled;
    });
    const first = setOutputChannelEnabled('audience', true);
    const second = setOutputChannelEnabled('display', true, () => !cancelled);
    cancelled = true;
    sending.resolve();
    await first;
    await expect(second).resolves.toBeNull();
    expect(fixture.setActive).not.toHaveBeenCalled();
  });

  it('executes an approved switch and propagates channel errors without blocking the queue', async () => {
    await expect(setOutputChannelEnabled('display', true, () => true)).resolves.toEqual({ display: true });
    await expect(setOutputChannelEnabled('missing', true, () => true)).rejects.toThrow('was removed');
    await expect(setOutputChannelEnabled('display', false)).resolves.toEqual({ display: false });
    expect(fixture.setActive.mock.calls).toEqual([['display', true], ['display', false]]);
  });
});
