// The suite view the screens render from: a thin selector over the cloud
// store, which owns the bridge subscriptions, cached data and error state
// (store/cloud-store.ts). Kept as one hook so the App and tests read the same
// shape; it holds no state of its own.
import { useCallback } from "react";
import type { CloudDesktopAPI, OperationSnapshot, SuiteOverview } from "../../shared/desktop-api";
import { getApi } from "../api";
import type { CloudStore } from "../store/cloud-store";
import { useCloudSelector, useCloudStore } from "./use-cloud-store";

export interface UseSuiteResult {
  overview: SuiteOverview | null;
  operations: OperationSnapshot[];
  loading: boolean;
  operationsLoading: boolean;
  refreshing: boolean;
  operationsError: string | null;
  error: { source: "overview" | "operations" | "refresh"; message: string } | null;
  retry: () => Promise<void>;
  refresh: () => Promise<void>;
  api: CloudDesktopAPI;
  store: CloudStore;
}

export function useSuite(api: CloudDesktopAPI = getApi()): UseSuiteResult {
  const store = useCloudStore(api);
  const state = useCloudSelector(store, (snapshot) => snapshot);
  const retry = useCallback(() => store.retry(), [store]);
  const refresh = useCallback(() => store.refresh(), [store]);

  return {
    overview: state.overview,
    operations: state.operations,
    loading: state.loading,
    operationsLoading: state.operationsLoading,
    refreshing: state.refreshing,
    operationsError: state.operationsError,
    error: state.overviewError
      ? { source: "overview", message: state.overviewError }
      : state.operationsError
        ? { source: "operations", message: state.operationsError }
        : state.refreshError
          ? { source: "refresh", message: state.refreshError }
          : null,
    retry,
    refresh,
    api,
    store,
  };
}
