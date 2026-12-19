// The typed bridge between canonical action bindings and `castApi`.
//
// `ACTION_RPC_BINDINGS` names an RPC method as data (a string), and some of
// those names are chosen at runtime (`binding.resolve`). `method` is
// constrained to `RpcMethodName`, so a renamed or removed RPC fails tsc here
// rather than only when an agent happens to call it. Arguments arrive as
// `unknown[]` from the model-facing action layer and were shaped by the
// binding; the single widening lives in `invokeRpc` and nowhere else.
import type { MainApi, RpcMethodName } from '@lumacast/protocol';

/** Invokes `method` on the bridge; rejects if the running bridge does not carry it. */
export function invokeRpc(api: MainApi, method: RpcMethodName, args: readonly unknown[]): Promise<unknown> {
  if (typeof (api as Partial<MainApi>)[method] !== 'function') return Promise.reject(new Error(`castApi.${method} is unavailable`));
  const call: (...callArgs: never[]) => Promise<unknown> = api[method];
  return Reflect.apply(call, api, args) as Promise<unknown>;
}
