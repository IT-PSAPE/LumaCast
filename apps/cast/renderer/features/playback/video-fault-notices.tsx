import { useEffect, useRef } from 'react';
import { useToast } from '@lumacast/ui';
import { subscribeToSkippedVideos } from '@lumacast/canvas';
import { useVideo } from '../../contexts/playback/playback-context';

/** Says on every page that a video has damaged parts, once for each file, or that the one on the video layer has stopped. */
export function VideoFaultNotices() {
  const { toast } = useToast();
  const { failed, videoAssets, currentVideoAsset } = useVideo();
  const assets = useRef(videoAssets);
  assets.current = videoAssets;
  useEffect(() => {
    const told = new Set<string>();
    return subscribeToSkippedVideos((src) => {
      if (told.has(src)) return;
      told.add(src);
      const name = assets.current.find((asset) => asset.src === src)?.name;
      toast({ id: `video-damaged-${src}`, tone: 'warning', title: name ? `${name} is damaged` : 'A video is damaged', description: 'The parts that can’t be played are skipped.' });
    });
  }, [toast]);
  const failedName = failed ? currentVideoAsset?.name : undefined;
  useEffect(() => {
    if (failedName) toast({ id: 'video-stopped', tone: 'error', title: `${failedName} can’t be played`, description: 'The file may be damaged or missing.' });
  }, [failedName, toast]);
  return null;
}
