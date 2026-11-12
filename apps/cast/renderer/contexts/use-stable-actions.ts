import { useMemo, useRef } from 'react';

/**
 * Returns an object with the same keys as `latest` whose members never change
 * identity but always invoke the most recent closure. Lets a provider publish
 * its callbacks through a context that does not churn when the data those
 * callbacks close over changes. The key set must be fixed across renders.
 */
export function useStableActions<T extends object>(latest: T): T {
  const latestRef = useRef(latest);
  latestRef.current = latest;
  return useMemo(() => {
    const stable = {} as Record<string, unknown>;
    for (const key of Object.keys(latest)) {
      stable[key] = (...args: unknown[]) => ((latestRef.current as Record<string, unknown>)[key] as (...a: unknown[]) => unknown)(...args);
    }
    return stable as T;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- wrappers are created once; `latestRef` carries the live closures
  }, []);
}
