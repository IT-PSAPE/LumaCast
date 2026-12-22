import { createContext, useContext, type RefObject } from 'react';
import type { WorkbenchContextValue } from '../application/workbench-context';

/** The studio as the remote bridge uses it: the features without the operator lock, because their operator holds the role. */
export interface RemoteStudioSourceValue extends WorkbenchContextValue {
  programCanvasRef: RefObject<HTMLCanvasElement | null>;
  runInternal: <T>(run: () => T) => T;
  ndiAvailable: boolean;
  defaultNdiName: string;
}

/** Null until the project has loaded. */
export const RemoteStudioSourceContext = createContext<RemoteStudioSourceValue | null>(null);

export const useRemoteStudioSource = (): RemoteStudioSourceValue | null => useContext(RemoteStudioSourceContext);
