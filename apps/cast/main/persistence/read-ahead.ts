import { isWriteOperation } from '../session/project/operations';
import { PERSISTENCE_METHODS, type PersistenceServiceLike } from './persistence-protocol';

/**
 * Starts reading the project at once, so the read runs while the window is
 * still loading instead of after it. The first `getSnapshot` is answered with
 * it, unless something was written in the meantime or the read failed.
 */
export function readAhead(service: PersistenceServiceLike): PersistenceServiceLike {
  let early: ReturnType<PersistenceServiceLike['getSnapshot']> | null = service.getSnapshot();
  early.catch(() => { early = null; });

  function getSnapshot(): ReturnType<PersistenceServiceLike['getSnapshot']> {
    const answer = early;
    early = null;
    return answer ? answer.catch(() => service.getSnapshot()) : service.getSnapshot();
  }

  return Object.fromEntries(PERSISTENCE_METHODS.map((operation) => [operation, operation === 'getSnapshot' ? getSnapshot : (...args: unknown[]) => {
    if (isWriteOperation(operation)) early = null;
    return Reflect.apply(service[operation], service, args) as unknown;
  }])) as unknown as PersistenceServiceLike;
}
