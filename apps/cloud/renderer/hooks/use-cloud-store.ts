// React bindings for the cloud store. `useCloudStore` owns one store per
// bridge for the life of the calling component (start on mount, stop on
// unmount); `useCloudSelector` subscribes a component to a slice of it.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { CloudDesktopAPI } from "../../shared/desktop-api";
import { createCloudStore, type CloudSnapshot, type CloudStore } from "../store/cloud-store";

export function useCloudStore(api: CloudDesktopAPI): CloudStore {
  const store = useMemo(() => createCloudStore(api), [api]);
  useEffect(() => {
    store.start();
    return () => store.stop();
  }, [store]);
  return store;
}

export function useCloudSelector<T>(store: CloudStore, selector: (state: CloudSnapshot) => T): T {
  return useSyncExternalStore(store.subscribe, () => selector(store.getSnapshot()));
}
