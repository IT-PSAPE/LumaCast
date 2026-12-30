import { useEffect, useState } from 'react';
import { useSourceReports, useStreamStudio, useWorkbenchContext } from '@lumacast/stream-studio';
import { publishStreamSourceNames, recordObsEvent } from '../../features/observability';
import { createOutputWatcher, createSourceWatcher } from './stream-events';

/** Records what happens to Stream's outputs and sources, and names its sources for the Observability page. */
export function StreamEventRecorder() {
  return useStreamStudio().ready ? <ReadyEventRecorder /> : null;
}

function ReadyEventRecorder() {
  const { features: { streaming: { outputStatuses } }, runtime: { allSources } } = useWorkbenchContext();
  const sourceReports = useSourceReports();
  const [watchOutputs] = useState(() => createOutputWatcher(recordObsEvent));
  const [watchSources] = useState(() => createSourceWatcher(recordObsEvent));
  useEffect(() => { watchOutputs(outputStatuses); }, [outputStatuses, watchOutputs]);
  useEffect(() => { watchSources(sourceReports); }, [sourceReports, watchSources]);
  useEffect(() => { publishStreamSourceNames(Object.fromEntries(allSources.map(({ id, name }) => [id, name]))); }, [allSources]);
  return null;
}
