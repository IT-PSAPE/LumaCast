import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { MediaAsset } from '@lumacast/composition';
import { getLayerVideoElement, retainVideoSource, subscribeToVideoPool, type VideoLayerHandle } from '@lumacast/canvas';
import { addNdiAudioElement, removeNdiAudioElement } from '../../runtime/ndi-audio-capture';
import { resolveAdjacentAssetAllowingUnset } from '@lumacast/playback';
import type { VideoValue } from './playback-types';

/** Transport for the armed layer video (retained via the canvas video pool). */
export function useVideoPlayback({ mediaAssets, videoLayerAsset, videoLayerAssetId, setVideoLayerAssetId, setStatusText }: {
  mediaAssets: readonly MediaAsset[];
  videoLayerAsset: MediaAsset | null;
  videoLayerAssetId: Id | null;
  setVideoLayerAssetId: (id: Id | null) => void;
  setStatusText: (text: string) => void;
}) {
  // ── Video transport ──
  //
  // The layer video is owned by the use-k-video layer registry via
  // `retainVideoSource`. We hold the retain handle for its lifetime, update
  // playback options through it, and look up the live <video> element by src
  // for direct seek/play/pause control.

  const videoAssets = useMemo(
    () => mediaAssets.filter((asset) => asset.type === 'video'),
    [mediaAssets],
  );
  const [layerVideoElement, setLayerVideoElement] = useState<HTMLVideoElement | null>(null);
  const [videoCurrentTime, setVideoCurrentTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [videoIsPlaying, setVideoIsPlaying] = useState(false);
  const [videoMuted, setVideoMuted] = useState(false);
  const [videoVolume, setVideoVolume] = useState(1);
  const changeVideoVolume = useCallback((volume: number) => {
    if (Number.isFinite(volume)) setVideoVolume(Math.max(0, Math.min(1, volume)));
  }, []);
  useEffect(() => {
    if (layerVideoElement) layerVideoElement.volume = videoVolume;
  }, [layerVideoElement, videoVolume]);
  const [videoLoopEnabled, setVideoLoopEnabled] = useState(true);
  const [videoRequestedPlay, setVideoRequestedPlay] = useState(false);
  const videoLayerPlayback = useMemo(() => ({
    autoplay: videoRequestedPlay,
    loop: videoLoopEnabled,
    muted: videoMuted,
    volume: videoVolume,
    playbackRate: 1,
  }), [videoLoopEnabled, videoMuted, videoVolume, videoRequestedPlay]);

  // Keep the armed layer video alive even if the currently visible surface
  // changes and temporarily unmounts the SceneStage that was using it. The
  // retain handle is created once per src and updated in place for option
  // changes (mute/loop/play) so toggling a transport control never tears
  // down the underlying <video> and resets currentTime.
  const videoLayerHandleRef = useRef<VideoLayerHandle | null>(null);
  const videoLayerPlaybackRef = useRef(videoLayerPlayback);
  videoLayerPlaybackRef.current = videoLayerPlayback;
  useEffect(() => {
    if (!videoLayerAsset?.src) return undefined;
    const handle = retainVideoSource(videoLayerAsset.src, videoLayerPlaybackRef.current);
    videoLayerHandleRef.current = handle;
    return () => {
      videoLayerHandleRef.current = null;
      handle.release();
    };
  }, [videoLayerAsset?.src]);
  useEffect(() => {
    videoLayerHandleRef.current?.setOptions(videoLayerPlayback);
  }, [videoLayerPlayback]);

  // Track the live HTMLVideoElement for the armed layer video. Re-checks
  // when the registry signals an entry was created/loaded/removed, and when
  // videoLayerAsset changes.
  useEffect(() => {
    function refresh() {
      const next = videoLayerAsset ? getLayerVideoElement(videoLayerAsset.src) : null;
      setLayerVideoElement((prev) => (prev === next ? prev : next));
    }
    refresh();
    const unsubscribe = subscribeToVideoPool(refresh);
    return () => { unsubscribe(); };
  }, [videoLayerAsset]);

  // Hand each layer-video element to the NDI audio bus while it's the active
  // source. The bus retains its source nodes per element so re-arming the
  // same element later is idempotent.
  useEffect(() => {
    if (!layerVideoElement) return;
    addNdiAudioElement(layerVideoElement);
    return () => { removeNdiAudioElement(layerVideoElement); };
  }, [layerVideoElement]);

  // Mirror the element's playback state into React state for the UI.
  useEffect(() => {
    if (!layerVideoElement) {
      setVideoCurrentTime(0);
      setVideoDuration(0);
      setVideoIsPlaying(false);
      return;
    }

    const el = layerVideoElement;
    function handleTimeUpdate() { setVideoCurrentTime(el.currentTime); }
    function handleDurationChange() {
      setVideoDuration(Number.isFinite(el.duration) ? el.duration : 0);
    }
    function handlePlay() { setVideoIsPlaying(true); }
    function handlePause() { setVideoIsPlaying(false); }
    function handleEnded() {
      // When loop is on the element auto-restarts and 'ended' won't fire.
      // When loop is off, drop the play intent so the toggle button reflects
      // the natural stop instead of staying armed in a "playing" state.
      setVideoIsPlaying(false);
      setVideoRequestedPlay(false);
    }

    el.addEventListener('timeupdate', handleTimeUpdate);
    el.addEventListener('durationchange', handleDurationChange);
    el.addEventListener('play', handlePlay);
    el.addEventListener('playing', handlePlay);
    el.addEventListener('pause', handlePause);
    el.addEventListener('ended', handleEnded);

    setVideoCurrentTime(el.currentTime);
    setVideoDuration(Number.isFinite(el.duration) ? el.duration : 0);
    setVideoIsPlaying(!el.paused && !el.ended);

    return () => {
      el.removeEventListener('timeupdate', handleTimeUpdate);
      el.removeEventListener('durationchange', handleDurationChange);
      el.removeEventListener('play', handlePlay);
      el.removeEventListener('playing', handlePlay);
      el.removeEventListener('pause', handlePause);
      el.removeEventListener('ended', handleEnded);
    };
  }, [layerVideoElement]);

  useEffect(() => {
    if (!layerVideoElement) return;
    if (videoRequestedPlay) {
      if (layerVideoElement.paused) {
        let currentRequest = true;
        void layerVideoElement.play().catch(() => {
          if (currentRequest) setVideoRequestedPlay(false);
        });
        return () => { currentRequest = false; };
      }
      return;
    }
    if (!layerVideoElement.paused) {
      layerVideoElement.pause();
    }
  }, [layerVideoElement, videoRequestedPlay]);

  const armVideo = useCallback((assetId: Id) => {
    const asset = videoAssets.find((a) => a.id === assetId);
    if (!asset) return;
    setVideoLayerAssetId(asset.id);
    setVideoRequestedPlay(true);
    setStatusText(`Video layer: ${asset.name}`);
  }, [videoAssets, setVideoLayerAssetId, setStatusText]);

  const clearVideo = useCallback(() => {
    setVideoLayerAssetId(null);
    setVideoRequestedPlay(false);
  }, [setVideoLayerAssetId]);

  const playVideo = useCallback(() => {
    if (!videoLayerAsset) return;
    setVideoRequestedPlay(true);
  }, [videoLayerAsset]);

  const pauseVideo = useCallback(() => {
    setVideoRequestedPlay(false);
  }, []);

  const toggleVideoPlayback = useCallback(() => {
    if (!videoLayerAsset) return;
    setVideoRequestedPlay((prev) => !prev);
  }, [videoLayerAsset]);

  const toggleVideoMuted = useCallback(() => {
    setVideoMuted((prev) => !prev);
  }, []);

  const toggleVideoLoop = useCallback(() => {
    setVideoLoopEnabled((prev) => !prev);
  }, []);

  const seekVideo = useCallback((time: number) => {
    if (!layerVideoElement) return;
    const max = Number.isFinite(layerVideoElement.duration) ? layerVideoElement.duration : time;
    const safe = Number.isFinite(time) ? Math.min(Math.max(time, 0), max) : 0;
    layerVideoElement.currentTime = safe;
    setVideoCurrentTime(safe);
  }, [layerVideoElement]);

  const playAdjacentVideo = useCallback((direction: 1 | -1) => {
    const nextAsset = resolveAdjacentAssetAllowingUnset(videoAssets, videoLayerAssetId, direction);
    if (!nextAsset) return;
    setVideoLayerAssetId(nextAsset.id);
    setVideoRequestedPlay(true);
    setStatusText(`Video layer: ${nextAsset.name}`);
  }, [videoAssets, videoLayerAssetId, setVideoLayerAssetId, setStatusText]);

  const playPreviousVideo = useCallback(() => { playAdjacentVideo(-1); }, [playAdjacentVideo]);
  const playNextVideo = useCallback(() => { playAdjacentVideo(1); }, [playAdjacentVideo]);

  // Read the retained element for marker timing. React's timeupdate mirror
  // can trail the playhead and briefly belongs to the previous clip on arm.
  const getElement = useCallback(() => videoLayerAsset ? getLayerVideoElement(videoLayerAsset.src) : null, [videoLayerAsset]);
  const getCurrentTime = useCallback(() => {
    const time = getElement()?.currentTime ?? 0;
    return Number.isFinite(time) ? time : 0;
  }, [getElement]);
  const isPlaybackRunning = useCallback(() => {
    const element = getElement();
    return Boolean(videoRequestedPlay && element && !element.paused && !element.ended && element.readyState >= 2);
  }, [getElement, videoRequestedPlay]);

  const video = useMemo<VideoValue>(() => ({
    getCurrentTime,
    isPlaybackRunning,
    videoAssets,
    currentVideoAsset: videoLayerAsset,
    currentVideoAssetId: videoLayerAsset?.id ?? null,
    currentTime: videoCurrentTime,
    duration: videoDuration,
    isPlaying: videoIsPlaying,
    loopEnabled: videoLoopEnabled,
    muted: videoMuted,
    volume: videoVolume,
    setVolume: changeVideoVolume,
    armVideo,
    clearVideo,
    pause: pauseVideo,
    play: playVideo,
    playNext: playNextVideo,
    playPrevious: playPreviousVideo,
    seekTo: seekVideo,
    toggleLoop: toggleVideoLoop,
    toggleMuted: toggleVideoMuted,
    togglePlayback: toggleVideoPlayback,
  }), [getCurrentTime, isPlaybackRunning, armVideo, changeVideoVolume, videoVolume, clearVideo, pauseVideo, playNextVideo, playPreviousVideo, playVideo, seekVideo, toggleVideoLoop, toggleVideoMuted, toggleVideoPlayback, videoAssets, videoCurrentTime, videoDuration, videoIsPlaying, videoLayerAsset, videoLoopEnabled, videoMuted]);


  return { video, videoLayerPlayback };
}
