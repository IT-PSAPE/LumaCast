import { useEffect, useState } from 'react';
import { getSourceRuntimeId, useStreamStudio, useWorkbenchContext } from '@lumacast/stream-studio';
import { publishStreamSourceNames, recordObsEvent } from '../../features/observability';
import { createOutputWatcher, createSourceWatcher } from './stream-events';

/** Records what happens to Stream's outputs and sources, and names its sources for the Observability page. */
export function StreamEventRecorder() {
  return useStreamStudio().ready ? <ReadyEventRecorder /> : null;
}

function ReadyEventRecorder() {
  const { features: { streaming: { outputStatuses } }, runtime: { allSources, resourceStatuses } } = useWorkbenchContext();
  const [watchOutputs] = useState(() => createOutputWatcher(recordObsEvent));
  const [watchSources] = useState(() => createSourceWatcher(recordObsEvent));
  useEffect(() => { watchOutputs(outputStatuses); }, [outputStatuses, watchOutputs]);
  useEffect(() => {
    watchSources(resourceStatuses, (id) => allSources.find((source) => getSourceRuntimeId(source) === id)?.name);
  }, [allSources, resourceStatuses, watchSources]);
  useEffect(() => { publishStreamSourceNames(Object.fromEntries(allSources.map(({ id, name }) => [id, name]))); }, [allSources]);
  return null;
}
