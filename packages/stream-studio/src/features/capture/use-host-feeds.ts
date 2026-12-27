import { useEffect, useRef } from 'react';
import type { StreamSource } from '@lumacast/stream-model';
import type { SourceStatus } from '../../source/source-availability';
import { friendlyError } from '../../shared/friendly-error';

/** A picture the app hosting the studio offers as a source. */
export interface HostFeed {
  id: string;
  name: string;
  /** The picture and its sound, or null while the app is not sending it. The app keeps ownership of its tracks. */
  stream: MediaStream | null;
  /** The feed carries sound, so its sources get a mixer channel. */
  audible: boolean;
  /** False for a feed that only sources already in a project still show. */
  offered: boolean;
  /** What is wrong with a feed that is being sent all the same. */
  warning?: string;
}

export interface UseHostFeedsParams {
  /** Workspace that owns the source runtimes. */
  scopeKey: string;
  feeds: readonly HostFeed[];
  sources: readonly StreamSource[];
  activeIds: ReadonlySet<string>;
  attachRuntime: (source: StreamSource, stream: MediaStream) => Promise<void>;
  stopHostFeedRuntime: (sourceId: string, copy: MediaStream) => void;
  onStatus: (sourceId: string, status: SourceStatus) => void;
  /** The feeds the sources in use show, so the app can send only those. */
  onWanted?: (feedIds: readonly string[]) => void;
}

interface Attached {
  scopeKey: string;
  feed: MediaStream;
  copy: MediaStream;
}

/** Remove the registered copy before stopping any tracks that were not registered. */
function release(id: string, copy: MediaStream, stopHostFeedRuntime: UseHostFeedsParams['stopHostFeedRuntime']): void {
  stopHostFeedRuntime(id, copy);
  for (const track of copy.getTracks()) if (track.readyState !== 'ended') track.stop();
}

/** Gives every source in use that shows a host feed that feed's picture, and takes it away when the feed stops. */
export function useHostFeeds({ scopeKey, feeds, sources, activeIds, attachRuntime, stopHostFeedRuntime, onStatus, onWanted }: UseHostFeedsParams): void {
  const attached = useRef(new Map<string, Attached>());
  const current = useRef({ attachRuntime, stopHostFeedRuntime, onStatus });
  current.current = { attachRuntime, stopHostFeedRuntime, onStatus };

  useEffect(() => {
    const feedById = new Map(feeds.map((feed) => [feed.id, feed]));
    const wanted = new Map(sources.filter((source) => source.kind === 'host-feed' && activeIds.has(source.id)).map((source) => [source.id, source]));
    const feedOf = (source: StreamSource | undefined) => feedById.get(source?.hostFeedId ?? '');

    for (const [id, { scopeKey: ownerScope, feed, copy }] of attached.current) {
      if (ownerScope === scopeKey && feedOf(wanted.get(id))?.stream === feed) continue;
      attached.current.delete(id);
      release(id, copy, current.current.stopHostFeedRuntime);
    }
    for (const [id, source] of wanted) {
      const feed = feedOf(source);
      if (!feed?.stream) {
        current.current.onStatus(id, feed ? { state: 'starting' } : { state: 'unavailable', message: 'This source is no longer available.' });
        continue;
      }
      current.current.onStatus(id, feed.warning ? { state: 'warning', message: feed.warning } : { state: 'ready' });
      if (attached.current.has(id)) continue;
      // The studio stops the tracks it is given, so it gets its own.
      const copy = new MediaStream(feed.stream.getTracks().map((track) => track.clone()));
      attached.current.set(id, { scopeKey, feed: feed.stream, copy });
      void current.current.attachRuntime(source, copy).catch((error: unknown) => {
        if (attached.current.get(id)?.copy !== copy) return;
        attached.current.delete(id);
        release(id, copy, current.current.stopHostFeedRuntime);
        current.current.onStatus(id, { state: 'unavailable', message: friendlyError(error) });
      });
    }
  }, [scopeKey, activeIds, feeds, sources]);

  const wantedIds = [...new Set(sources.flatMap((source) => (source.kind === 'host-feed' && source.hostFeedId && activeIds.has(source.id) ? [source.hostFeedId] : [])))].sort();
  const wantedKey = JSON.stringify(wantedIds);
  useEffect(() => { onWanted?.(JSON.parse(wantedKey) as string[]); }, [onWanted, wantedKey]);
  useEffect(() => () => onWanted?.([]), [onWanted]);

  useEffect(() => {
    const runtimes = attached.current;
    return () => { for (const [id, { copy }] of runtimes) release(id, copy, current.current.stopHostFeedRuntime); runtimes.clear(); };
  }, []);
}
