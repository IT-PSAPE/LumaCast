import { createContext, useContext, type ReactNode } from 'react';

/** The part of LumaCast an event is about. How bad it is, is its level: a failed stream is `stream` at `error`. */
export type ObsEventCategory =
  | 'stream'
  | 'recording'
  | 'ndi'
  | 'slide'
  | 'layer'
  | 'overlay'
  | 'playback'
  | 'automation'
  | 'system';

export type ObsEventLevel = 'info' | 'warn' | 'error';

export interface ObservabilityPort {
  /** Cheap, and never throws: it is called from live code. */
  record: (
    category: ObsEventCategory,
    message: string,
    details?: Record<string, unknown>,
    level?: ObsEventLevel,
  ) => void;
}

const ObservabilityPortContext = createContext<ObservabilityPort | null>(null);

export function ObservabilityPortProvider({
  port,
  children,
}: {
  port: ObservabilityPort;
  children: ReactNode;
}) {
  return <ObservabilityPortContext.Provider value={port}>{children}</ObservabilityPortContext.Provider>;
}

export function useObservabilityPort(): ObservabilityPort {
  const port = useContext(ObservabilityPortContext);
  if (!port) throw new Error('ObservabilityPortProvider is missing from the Cast renderer tree.');
  return port;
}
