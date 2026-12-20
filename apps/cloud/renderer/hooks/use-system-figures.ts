// CPU and memory for the status bar, polled from main every 2 s while the
// window is visible (the same cadence as LumaCast's status bar). A hidden
// window polls nothing.
import { useEffect, useState } from "react";
import type { CloudDesktopAPI, SystemFigures } from "../../shared/desktop-api";

export const SYSTEM_FIGURES_INTERVAL_MS = 2000;

export function useSystemFigures(api: CloudDesktopAPI): SystemFigures | null {
  const [figures, setFigures] = useState<SystemFigures | null>(null);

  useEffect(() => {
    let timer: number | undefined;
    let cancelled = false;

    async function poll() {
      try {
        const next = await api.systemFigures();
        if (!cancelled) setFigures(next);
      } catch (error) {
        console.error("[status] system figures poll failed", error);
      }
    }

    function sync() {
      if (document.visibilityState === "visible") {
        if (timer !== undefined) return;
        void poll();
        timer = window.setInterval(() => void poll(), SYSTEM_FIGURES_INTERVAL_MS);
      } else if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    }

    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", sync);
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [api]);

  return figures;
}
