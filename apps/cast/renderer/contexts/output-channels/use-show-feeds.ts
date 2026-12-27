import { useMemo } from 'react';
import { useOutputChannelsStore } from './output-channels-store';
import { SHOW_FEEDS, type ShowFeed } from './show-feeds';

/** Every feed a Stream source can show, the offered ones first. */
export function useShowFeeds(): readonly ShowFeed[] {
  const savedFeeds = useOutputChannelsStore((state) => state.savedFeeds);
  return useMemo(() => [...SHOW_FEEDS, ...savedFeeds], [savedFeeds]);
}
