import { useEffect, useState } from "react";
import type { RemovedBatch } from "@lumacast/photo-model";
import type { DesktopAPI } from "../../shared/desktop-api";

/**
 * The removals that can still be restored. Re-read whenever the catalog's latest
 * activity changes (every removal, restore and edit is one), not on every refresh.
 */
export function useRemovedBatches(api: DesktopAPI, ready: boolean, version: string | undefined): RemovedBatch[] {
  const [batches, setBatches] = useState<RemovedBatch[]>([]);
  useEffect(() => {
    if (!ready) return;
    let live = true;
    api
      .command("list_removed_photos")
      .then((next) => {
        if (live) setBatches(next);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [api, ready, version]);
  return batches;
}
