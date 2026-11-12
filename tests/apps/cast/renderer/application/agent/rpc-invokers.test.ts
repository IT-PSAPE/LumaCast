import { describe, expect, it, vi } from 'vitest';
import { ACTION_RPC_BINDINGS, type MainApi } from '@lumacast/protocol';
import { RPC_INVOKERS, invokeRpc } from '../../../../../../apps/cast/renderer/application/agent/rpc-invokers';

describe('rpc invokers', () => {
  it('has an invoker for every method any action binding names', () => {
    for (const binding of Object.values(ACTION_RPC_BINDINGS)) {
      if (binding.method) expect(RPC_INVOKERS).toHaveProperty(binding.method);
    }
  });

  it('calls the bridge method with this bound and the given arguments', async () => {
    const api = { getSnapshot: vi.fn(function (this: unknown) { return Promise.resolve({ self: this }); }) } as unknown as MainApi;
    await expect(invokeRpc(api, 'getSnapshot', [1, 2])).resolves.toEqual({ self: api });
    expect(api.getSnapshot).toHaveBeenCalledWith(1, 2);
  });

  it('rejects when the running bridge lacks the method', async () => {
    await expect(invokeRpc({} as MainApi, 'getSnapshot', [])).rejects.toThrow('castApi.getSnapshot is unavailable');
  });

  it('rejects method names outside the IPC contract at compile time', () => {
    // @ts-expect-error not an RPC method
    void invokeRpc({} as MainApi, 'notAnRpcMethod', []).catch(() => undefined);
  });
});
