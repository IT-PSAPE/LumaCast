import { useRef, useState } from 'react';
import { usePresentationLayerActions, useVideo } from '../../contexts/playback/playback-context';
import { useWorkbench } from '../../contexts/workbench-context';
import { MediaTransport } from './media-transport-controls';
import { VideoFilmstripTrack } from './video-filmstrip-track';

// Player for the picked video, above the video bin. Markers and Sync come to
// video once its sync data can be stored; until then the row ends at volume.
export function VideoTransportControls() {
  const video = useVideo();
  const { overlayStack } = useWorkbench();
  const { clearLayer } = usePresentationLayerActions();
  const armed = video.currentVideoAsset;
  const hasVideo = Boolean(armed);
  const safeDuration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [draftTime, setDraftTime] = useState(0);
  const resumeAfterScrubRef = useRef(false);
  const shownTime = isScrubbing ? draftTime : video.currentTime;

  function handleSeek(next: number) {
    if (!Number.isFinite(next)) return;
    setDraftTime(next);
    video.seekTo(next);
  }

  function handleScrubStart() {
    if (!hasVideo || safeDuration === 0) return;
    resumeAfterScrubRef.current = video.isPlaying;
    setDraftTime(Math.min(video.currentTime, safeDuration));
    setIsScrubbing(true);
    if (video.isPlaying) video.pause();
  }

  function handleScrubEnd() {
    if (!isScrubbing) return;
    setIsScrubbing(false);
    if (resumeAfterScrubRef.current) {
      video.play();
    }
    resumeAfterScrubRef.current = false;
  }

  return (
    <MediaTransport
      kind="Video"
      name={armed?.name ?? null}
      mediaId={armed?.id ?? null}
      isPlaying={video.isPlaying}
      loopEnabled={video.loopEnabled}
      muted={video.muted}
      volume={video.volume}
      currentTime={shownTime}
      duration={safeDuration}
      onTogglePlayback={video.togglePlayback}
      onSeek={handleSeek}
      onToggleLoop={video.toggleLoop}
      onStop={() => clearLayer('video')}
      onToggleMuted={video.toggleMuted}
      onVolumeChange={video.setVolume}
      shortcutsEnabled={overlayStack.stack.length === 0}
      track={(
        <VideoFilmstripTrack
          src={armed?.src}
          duration={safeDuration}
          currentTime={shownTime}
          disabled={!hasVideo}
          onSeek={handleSeek}
          onScrubStart={handleScrubStart}
          onScrubEnd={handleScrubEnd}
        />
      )}
    />
  );
}
