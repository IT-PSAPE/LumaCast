import { useMemo } from 'react';
import { useAppStore } from './app-store';

/**
 * Returns an object with the same keys as `latest` whose members never change
 * identity but always invoke the most recent closure. Lets a provider publish
 * its callbacks through a context that does not churn when the data those
 * callbacks close over changes. The key set must be fixed across renders.
 * Another project gets members of its own: whoever still holds the old ones
 * keeps the last closures made for the old project, whose writes are refused.
 */
export function useStableActions<T extends object>(latest: T): T {
  const project = useAppStore((state) => state.project);
  const latestRef = useMemo(() => ({ project, current: latest }), [project]); // eslint-disable-line react-hooks/exhaustive-deps -- filled in below
  latestRef.current = latest;
  return useMemo(() => {
    const stable = {} as Record<string, unknown>;
    for (const key of Object.keys(latestRef.current)) {
      stable[key] = (...args: unknown[]) => ((latestRef.current as Record<string, unknown>)[key] as (...a: unknown[]) => unknown)(...args);
    }
    return stable as T;
  }, [latestRef]);
}
