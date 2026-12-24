import { useEffect } from 'react';
import { useAppStore } from '../contexts/app-store';
import { dismissLoadingScreen } from '../runtime/loading-screen';

/** Takes the loading screen away with the first commit that shows the workbench, or why the project did not open. */
export function LoadingScreenBridge() {
  const opened = useAppStore((state) => state.snapshot !== null || (state.snapshotLoadError !== null && !state.isLoadingSnapshot));
  useEffect(() => {
    if (opened) dismissLoadingScreen();
  }, [opened]);
  return null;
}
