import { createContext, useContext } from 'react';
import type { SourcesDockParts } from '@lumacast/stream-studio';

const StreamSourcesContext = createContext<SourcesDockParts | null>(null);

/** The studio's sources dock, split into parts: the screen places its add menu, layer list and properties itself. */
export const StreamSourcesProvider = StreamSourcesContext.Provider;

export function useStreamSources(): SourcesDockParts {
  const parts = useContext(StreamSourcesContext);
  if (!parts) throw new Error('useStreamSources must be used inside the Stream screen.');
  return parts;
}
