import { Pause, Play, SkipBack, SkipForward, SpeakerHigh, SpeakerX } from '@phosphor-icons/react';
import { VolumeControl } from './volume-control';
import { useRef, useState } from 'react';
import { Button, Repeat } from '@lumacast/ui';
import { useVideo } from '../../contexts/playback/playback-context';
import { VideoFilmstripTrack } from './video-filmstrip-track';

// Transport for the armed video asset. It lives next to the video bin in the
// resource drawer — arming a clip and driving it are the same operator gesture,
// so the controls sit above the bin that arms them.
export function VideoTransportControls() {
  const video = useVideo();
  const armed = video.currentVideoAsset;
  const hasVideo = Boolean(armed);
  const safeDuration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [draftTime, setDraftTime] = useState(0);
  const resumeAfterScrubRef = useRef(false);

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
    <div className="flex flex-col gap-1.5 rounded-container bg-secondary p-2 mt-2">
      <div className="flex min-w-0 items-center gap-1">
        <Button.Icon variant="ghost" label="Previous video" disabled={!hasVideo} onClick={video.playPrevious}>
          <SkipBack />
        </Button.Icon>
        <Button.Icon variant="ghost" label={video.isPlaying ? 'Pause' : 'Play'} disabled={!hasVideo} onClick={video.togglePlayback}>
          {video.isPlaying ? <Pause /> : <Play />}
        </Button.Icon>
        <Button.Icon variant="ghost" label={video.muted ? 'Unmute video' : 'Mute video'} disabled={!hasVideo} onClick={video.toggleMuted}>
          {video.muted ? <SpeakerX /> : <SpeakerHigh />}
        </Button.Icon>
        <VolumeControl kind="Video" volume={video.volume} disabled={!hasVideo} onChange={video.setVolume} />
        <Button.Icon
          variant="ghost"
          pressed={video.loopEnabled}
          label="Loop video"
          title={video.loopEnabled ? 'Loop on — click to stop at end' : 'Loop off — click to repeat'}
          onClick={video.toggleLoop}
        >
          <Repeat />
        </Button.Icon>
        <Button.Icon variant="ghost" label="Next video" disabled={!hasVideo} onClick={video.playNext}>
          <SkipForward />
        </Button.Icon>
        <span className={`min-w-0 flex-1 truncate pl-2 text-body-sm ${hasVideo ? 'text-secondary' : 'text-tertiary'}`}>
          {armed?.name ?? 'No video armed'}
        </span>
      </div>
      <VideoFilmstripTrack
        src={armed?.src}
        duration={safeDuration}
        currentTime={isScrubbing ? draftTime : video.currentTime}
        disabled={!hasVideo}
        onSeek={handleSeek}
        onScrubStart={handleScrubStart}
        onScrubEnd={handleScrubEnd}
      />
    </div>
  );
}
