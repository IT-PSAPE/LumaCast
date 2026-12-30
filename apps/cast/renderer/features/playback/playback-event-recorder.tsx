import { useEffect, useRef } from 'react';
import { subscribeToSkippedVideos } from '@lumacast/canvas';
import { useObservabilityPort } from '../../contexts/observability-port';
import { useAudio, useVideo } from '../../contexts/playback/playback-context';
import { useLatest } from '../../hooks/use-latest';

interface Transport {
  kind: 'Video' | 'Audio';
  name: string | undefined;
  /** Meant to play. The element itself pauses for a moment whenever another file is loaded. */
  isPlaying: boolean;
  failed: boolean;
}

/** Records what the video layer and the audio player do, and what they could not play. */
export function PlaybackEventRecorder() {
  const { record } = useObservabilityPort();
  const video = useVideo();
  const audio = useAudio();
  useTransportEvents({ kind: 'Video', name: video.currentVideoAsset?.name, isPlaying: video.requestedPlay, failed: video.failed });
  useTransportEvents({ kind: 'Audio', name: audio.currentAudioAsset?.name, isPlaying: audio.isPlaying, failed: audio.failed });

  const videoAssets = useLatest(video.videoAssets);
  useEffect(() => subscribeToSkippedVideos((src) => {
    const name = videoAssets.current.find((asset) => asset.src === src)?.name;
    record('playback', 'Video skipped a damaged part', { name }, 'warn');
  }), [record, videoAssets]);
  return null;
}

function useTransportEvents({ kind, name, isPlaying, failed }: Transport): void {
  const { record } = useObservabilityPort();
  const playing = useRef<string | null>(null);
  const failedName = useRef<string | null>(null);
  useEffect(() => {
    const next = isPlaying && name !== undefined ? name : null;
    if (next === playing.current) return;
    if (next !== null) record('playback', `${kind} started`, { name: next });
    else record('playback', `${kind} stopped`, { name: playing.current });
    playing.current = next;
  }, [isPlaying, kind, name, record]);
  useEffect(() => {
    const next = failed && name !== undefined ? name : null;
    if (next === failedName.current) return;
    if (next !== null) record('playback', `${kind} could not be played`, { name: next }, 'error');
    // The same file came back, for example once its drive was connected again.
    else if (name === failedName.current) record('playback', `${kind} plays again`, { name });
    failedName.current = next;
  }, [failed, kind, name, record]);
}
