import { useEffect, useState } from 'react';
import type { StreamAPI, StreamRuntimeStats } from '@lumacast/stream-model';

export interface UseRuntimeStatsParams {
  api: StreamAPI;
  /** Poll only while true. Default true. */
  enabled?: boolean;
}

export interface UseRuntimeStatsResult {
  runtimeStats: StreamRuntimeStats | null;
}

/**
 * Polls `api.getRuntimeStats()` once a second while the window is visible
 * (paused in the background) while `enabled`, for the status bar's CPU reading
 * and the recording figures. Each poll reads process counters that measure "since the previous call", so a host with
 * another poller of its own turns this off while nothing needs it.
 */
export function useRuntimeStats(params: UseRuntimeStatsParams): UseRuntimeStatsResult {
  const { api, enabled = true } = params;
  const [runtimeStats, setRuntimeStats] = useState<StreamRuntimeStats | null>(null);

  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    let timer: number | null = null;
    const poll = () => {
      void api.getRuntimeStats().then((stats) => { if (active) setRuntimeStats(stats); }).catch(() => undefined);
    };
    const start = () => {
      if (timer !== null) return;
      poll();
      timer = window.setInterval(poll, 1000);
    };
    const stop = () => {
      if (timer === null) return;
      window.clearInterval(timer);
      timer = null;
    };
    const handleVisibility = () => { if (document.visibilityState === 'visible') start(); else stop(); };
    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      active = false;
      stop();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [api, enabled]);

  return { runtimeStats };
}
