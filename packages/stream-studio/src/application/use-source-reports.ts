import { useMemo } from 'react';
import { mergeSourceStatuses, type SourceStatus } from '../source/source-availability';
import { getOriginSourceId } from '../source/source-runtime';
import { useStreamStudio } from './stream-studio-context';
import { useWorkbenchContext } from './workbench-context';

export interface SourceReport {
  /** The source as the project knows it. It keeps this when another device or file is chosen for it. */
  id: string;
  name: string;
  /** Null while nothing uses the source or nothing has been said about it. */
  status: SourceStatus | null;
}

const SEVERITY: Record<SourceStatus['state'], number> = { ready: 0, starting: 1, warning: 2, unavailable: 3 };
const severity = (status: SourceStatus | null): number => (status ? SEVERITY[status.state] : -1);

/** How every source does, from its picture, its capture and NDI together. */
export function useSourceReports(): readonly SourceReport[] {
  const { monitor } = useStreamStudio();
  const { features: { capture: { sourceStatuses }, ndi: { sourceErrors } }, runtime: { resourceStatuses } } = useWorkbenchContext();
  const runtimeSources = monitor?.runtimeSources;
  return useMemo(() => {
    const sources = runtimeSources ?? [];
    const ndi = Object.fromEntries(Object.entries(sourceErrors).map(([id, message]) => [id, { state: 'unavailable' as const, message }]));
    const merged = mergeSourceStatuses(sources, sourceStatuses, { ...resourceStatuses, ...ndi });
    const reports = new Map<string, SourceReport>();
    for (const source of sources) {
      const status = resourceStatuses[source.id]?.idle && !(source.id in ndi) ? null : merged[source.id] ?? null;
      const id = getOriginSourceId(source);
      const other = reports.get(id);
      // Preview and Program can hold the same source with different devices.
      if (!other || severity(status) > severity(other.status)) reports.set(id, { id, name: source.name, status });
    }
    return [...reports.values()];
  }, [resourceStatuses, runtimeSources, sourceErrors, sourceStatuses]);
}
