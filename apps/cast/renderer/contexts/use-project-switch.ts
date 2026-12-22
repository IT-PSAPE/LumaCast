import { useEffect, useRef, useState } from 'react';
import { tellEditDropped, useAppStore } from './app-store';

export const useOpenProject = (): number => useAppStore((state) => state.project);

/** Whether `project` is still the open one. A callback kept from an earlier render has to ask. */
export const isProjectOpen = (project: number): boolean => useAppStore.getState().project === project;

/**
 * Drops what the calling hook keeps of the last project, before anything of the next one is rendered with it.
 * `reset` runs while rendering, so it may only touch the hook's own state and refs.
 */
export function useResetOnProjectSwitch(reset: () => void): void {
  const project = useOpenProject();
  const [shown, setShown] = useState(project);
  if (shown === project) return;
  setShown(project);
  reset();
}

/** Tells the operator when the project changes while something here is not saved, even if that takes the component away. */
export function useUnsavedWork(isUnsaved: boolean): void {
  const project = useOpenProject();
  const unsavedRef = useRef(isUnsaved);
  useEffect(() => () => {
    if (unsavedRef.current && !isProjectOpen(project)) tellEditDropped();
  }, [project]);
  // After the cleanup above, which asks about the project that was left.
  useEffect(() => { unsavedRef.current = isUnsaved; }, [isUnsaved]);
}
