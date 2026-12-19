import { useCallback } from 'react';
import { useLocalStorage } from '../../hooks/use-local-storage';

/** One of a fixed set of choices, remembered on this computer: an open tab or view stays as the operator left it. */
export function useStoredChoice<T extends string>(storageKey: string, options: readonly [T, ...T[]]): [T, (next: T) => void] {
  const parse = useCallback((raw: string) => options.find((option) => option === raw) ?? null, [options]);
  return useLocalStorage<T>(storageKey, options[0], parse);
}
