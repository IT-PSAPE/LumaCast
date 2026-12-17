import { useEffect, useRef } from 'react';
import type { StreamSource } from '@lumacast/stream-model';
import type { SourceStatus } from '../../source/source-availability';

/** A picture the app hosting the studio offers as a source. */
export interface HostFeed {
  id: string;
  name: string;
  /** The picture and its sound, or null while the app is not sending it. The app keeps ownership of its tracks. */
  stream: MediaStream | null;
  /** The feed carries sound, so its sources get a mixer channel. */
  audible: boolean;
}

export interface UseHostFeedsParams {
  feeds: readonly HostFeed[];
  sources: readonly StreamSource[];
  activeIds: ReadonlySet<string>;
  attachRuntime: (source: StreamSource, stream: MediaStream) => Promise<void>;
  stopRuntime: (sourceId: string) => void;
  onStatus: (sourceId: string, status: SourceStatus) => void;
}

interface Attached {
  feed: MediaStream;
  copy: MediaStream;
}

/** `stopRuntime` keeps a source that is still in a scene, so its tracks are stopped here: the scene then shows no signal. */
function release(id: string, copy: MediaStream, stopRuntime: (sourceId: string) => void): void {
  for (const track of copy.getTracks()) track.stop();
  stopRuntime(id);
}

/** Gives every source in use that shows a host feed that feed's picture, and takes it away when the feed stops. */
export function useHostFeeds({ feeds, sources, activeIds, attachRuntime, stopRuntime, onStatus }: UseHostFeedsParams): void {
  const attached = useRef(new Map<string, Attached>());
  const current = useRef({ attachRuntime, stopRuntime, onStatus });
  current.current = { attachRuntime, stopRuntime, onStatus };

  useEffect(() => {
    const feedById = new Map(feeds.map((feed) => [feed.id, feed]));
    const wanted = new Map(sources.filter((source) => source.kind === 'host-feed' && activeIds.has(source.id)).map((source) => [source.id, source]));
    const feedOf = (source: StreamSource | undefined) => feedById.get(source?.hostFeedId ?? '');

    for (const [id, { feed, copy }] of attached.current) {
      if (feedOf(wanted.get(id))?.stream === feed) continue;
      attached.current.delete(id);
      release(id, copy, current.current.stopRuntime);
    }
    for (const [id, source] of wanted) {
      const feed = feedOf(source);
      if (!feed?.stream) {
        current.current.onStatus(id, { state: 'unavailable', message: feed ? `“${feed.name}” is off.` : 'This output was removed.' });
        continue;
      }
      current.current.onStatus(id, { state: 'ready' });
      if (attached.current.has(id)) continue;
      // The studio stops the tracks it is given, so it gets its own.
      const copy = new MediaStream(feed.stream.getTracks().map((track) => track.clone()));
      attached.current.set(id, { feed: feed.stream, copy });
      void current.current.attachRuntime(source, copy);
    }
  }, [activeIds, feeds, sources]);

  useEffect(() => {
    const runtimes = attached.current;
    return () => { for (const [id, { copy }] of runtimes) release(id, copy, current.current.stopRuntime); runtimes.clear(); };
  }, []);
}
