import { maskManagedMediaResult, resolveManagedMediaArgs } from '../media-capability';
import { assertTrustedIpcSender } from '../security';
import { type CodecContext, IPC, type PrimitiveArgSpec, RPC_CHANNEL_NAMES, type RpcOperations, expectRpcPrimitiveArgs } from '@lumacast/protocol';
import { type IpcMainInvokeEvent, ipcMain } from 'electron';

export function safeHandle<Args extends unknown[], R>(
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: Args) => R,
): void {
  ipcMain.handle(channel, async (event, ...args: unknown[]) => {
    try {
      assertTrustedIpcSender(event);
      return await handler(event, ...(args as Args));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[IPC ${channel}]`, message);
      throw new Error(message, { cause: error });
    }
  });
}

// Registration is keyed by the canonical operation map (issue #152).
// `RpcChannelName` is every non-frame `IPC` key — the same set `RpcOperations`
// covers (`RpcOperationsMatchIpcChannels` in `packages/protocol/src/ipc.ts` already proves
// those are identical) — and `RpcHandlerMap` requires exactly one property per
// name, typed against that operation's own input/output tuple via
// `RpcOperations`. Building `rpcHandlers` below as an object literal assigned
// to this type makes a missing operation a compile error ("Property '...' is
// missing in type ...") and a stray or renamed one a compile error too
// ("Object literal may only specify known properties") — the same
// excess-property checking that already makes `preload.ts`'s
// `satisfies MainApi` complete. Per-operation argument and return types are
// preserved on every entry; nothing here type-erases to `unknown[]`.
//
// This is a compile-time guarantee about the *shape* of `rpcHandlers`, not a
// guarantee that `registerRpcHandlers(rpcHandlers)` is actually called, or
// called exactly once, or that nothing else in this file calls
// `ipcMain.handle` directly outside this path. Those are runtime properties,
// covered by `tests/apps/cast/main/ipc-registration.test.ts`, which asserts the
// exact set of channels the mocked `ipcMain.handle` receives against `IPC`.
export type RpcChannelName = keyof RpcOperations;

type RpcHandlerFn<K extends RpcChannelName> = (
  event: IpcMainInvokeEvent,
  ...args: RpcOperations[K]['input']
) => RpcOperations[K]['output'] | Promise<RpcOperations[K]['output']>;

export type RpcHandlerMap = { [K in RpcChannelName]: RpcHandlerFn<K> };

/**
 * Registers every operation in `handlers` through `safeHandle`, driven by the
 * `IPC` map rather than a hand-maintained sequence of `safeHandle(IPC.x, ...)`
 * calls. Iterating `RPC_CHANNEL_NAMES` (every `IPC` key except the frame/control
 * channels) rather than `Object.keys(handlers)` means a rogue registration under
 * a channel string absent from `IPC` is structurally impossible from inside this
 * function. Frame channels are excluded by construction, so the NDI frame/control channels can never
 * reach this path; they are registered directly via `ipcMain.on` below,
 * exactly as before.
 *
 * The cast to `AnyRpcHandler` below is deliberate, narrow type-erasure at the
 * dispatch boundary only: by this point `rpcHandlers` has already been
 * type-checked in full against `RpcHandlerMap` at its construction site, so
 * nothing here can compile with a missing or mistyped entry. The alternative
 * — keeping the precise per-key type through this loop — would require
 * TypeScript to unify a 107-member union of unrelated function signatures,
 * which is neither possible nor meaningful once the per-operation shape has
 * already been verified.
 */
type AnyRpcHandler = (event: IpcMainInvokeEvent, ...args: never[]) => unknown;

// Operations that resolve their own managed-media arguments and must therefore
// see the raw capability id rather than the pre-resolved stored source (issue
// #159). `getAudioCoverArt` is the only one: it asserts the *declared use* of
// the id it is given ('audio'), which the generic argument transform
// deliberately does not do — a background or element may legitimately
// reference any granted media, while cover art may not.
const SELF_RESOLVING_MEDIA_OPERATIONS: ReadonlySet<RpcChannelName> = new Set<RpcChannelName>([
  'getAudioCoverArt',
]);

// The managed-media translation boundary (issue #159): every operation's
// arguments have managed media ids resolved back to stored sources on the way
// in, and every result has stored sources replaced by managed ids on the way
// out. Wrapping here rather than per handler means no operation can be added
// that accidentally hands the renderer a filesystem path, and no repository
// method has to know that managed ids exist at all.
export function registerRpcHandlers(
  handlers: RpcHandlerMap,
  transformResult: (result: unknown) => unknown = (result) => result,
): void {
  for (const operation of RPC_CHANNEL_NAMES) {
    const handler = handlers[operation] as AnyRpcHandler;
    const resolvesOwnMedia = SELF_RESOLVING_MEDIA_OPERATIONS.has(operation);

    safeHandle(IPC[operation], async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      const resolvedArgs = resolvesOwnMedia ? args : resolveManagedMediaArgs(args);
      const result = await handler(event, ...(resolvedArgs as never[]));
      return maskManagedMediaResult(transformResult(result));
    });
  }
}

/** Context for the renderer-originated RPC codecs in @lumacast/protocol (issue #150). */
export function rpcContext(operation: string, path = ''): CodecContext {
  return { boundary: 'rpc', operation, path };
}

/**
 * Declares one domain's slice of the handler map. `K` is inferred from the
 * keys written, which both contextually types each handler against its
 * operation and lets `index.ts` prove the union of slices is complete.
 */
export function defineHandlers<K extends RpcChannelName>(handlers: Pick<RpcHandlerMap, K>): Pick<RpcHandlerMap, K> {
  return handlers;
}


/** The one-string-argument spec that most pass-through operations use (`id`, `playlistId`, ...). */
export const stringArg = (name: string): PrimitiveArgSpec => ({ name, kind: 'string' });

/**
 * Handlers that only validate their arguments and forward them to the repository
 * method of the same name. An array validates positional primitive arguments
 * (`[]` forwards none); a function decodes the single object argument. Either
 * way the repository only ever sees validated values, and the error context
 * names the operation exactly as a hand-written handler would.
 */
export function repoHandlers<R extends object, K extends RpcChannelName & keyof R>(
  repo: R,
  forwards: Record<K, readonly PrimitiveArgSpec[] | ((value: unknown, context: CodecContext) => unknown)>,
): Pick<RpcHandlerMap, K> {
  const methods = repo as unknown as Record<string, (...args: unknown[]) => unknown>;
  const handlers = Object.entries(forwards).map(([operation, forward]) => {
    const handler = (_event: IpcMainInvokeEvent, ...args: unknown[]) => {
      const context = rpcContext(operation);
      if (typeof forward === 'function') return methods[operation](forward(args[0], context));
      const values = (forward as readonly PrimitiveArgSpec[]).map((_, index) => args[index]);
      expectRpcPrimitiveArgs(values, forward as readonly PrimitiveArgSpec[], context);
      return methods[operation](...values);
    };
    return [operation, handler] as const;
  });
  return Object.fromEntries(handlers) as unknown as Pick<RpcHandlerMap, K>;
}
