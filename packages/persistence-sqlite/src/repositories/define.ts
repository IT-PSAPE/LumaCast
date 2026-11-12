import type { RepositoryContext } from './context';

/**
 * Declares a group of repository methods. Each group is a plain object whose
 * methods run with `this` bound to the composed repository
 * (`RepositoryContext`), so the groups can call each other exactly as the
 * methods of one class would. `T` is inferred from the literal, which is what
 * lets `store.ts` derive the public type without restating any signature.
 */
export function defineMethods<T>(methods: T & ThisType<RepositoryContext>): T {
  return methods;
}
