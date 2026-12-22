import type { StreamSource } from '@lumacast/stream-model';
import { getOriginSourceId, getSourceRuntimeId } from '../source/source-runtime';

export type RuntimeProjector = <T>(values: ReadonlyMap<string, T>) => Map<string, T>;

/**
 * Editor controls address logical sources; resource owners use session-local runtime IDs. Resolving every source's
 * runtime ID is the costly part, so keep the projector for as long as `sources` stays the same.
 */
export function createRuntimeProjector(sources: readonly StreamSource[]): RuntimeProjector {
  const origins = new Map<string, Set<string>>();
  for (const source of sources) {
    const runtimeId = getSourceRuntimeId(source);
    const sourceOrigins = origins.get(runtimeId) ?? new Set<string>();
    sourceOrigins.add(getOriginSourceId(source));
    origins.set(runtimeId, sourceOrigins);
  }
  return <T>(values: ReadonlyMap<string, T>) => {
    const projected = new Map<string, T>();
    for (const [key, value] of values) {
      const resourceId = key.split(':', 1)[0]!;
      const sourceOrigins = origins.get(resourceId);
      if (!sourceOrigins) continue;
      const suffix = key.slice(resourceId.length);
      for (const origin of sourceOrigins) projected.set(origin + suffix, value);
    }
    return projected;
  };
}

export function projectRuntimeRecord<T>(project: RuntimeProjector, values: Readonly<Record<string, T>>): Record<string, T> {
  return Object.fromEntries(project(new Map(Object.entries(values))));
}
