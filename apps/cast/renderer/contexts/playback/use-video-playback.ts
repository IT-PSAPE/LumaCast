import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { MediaAsset } from '@lumacast/composition';
import { getLayerVideoElement, isLayerVideoBroken, retainVideoSource, retryLayerVideo, subscribeToVideoPool, type VideoLayerHandle } from '@lumacast/canvas';
import { addNdiAudioElement, removeNdiAudioElement } from '../../runtime/ndi-audio-capture';
import { resolveAdjacentAssetAllowingUnset } from '@lumacast/playback';
import type { HostTransportControls, VideoValue } from './playback-types';
import { useHostTransport } from './follow-host-transport';
import { watchMediaTriggers } from './media-triggers';
import { useLatest } from '../../hooks/use-latest';
import { followsHost } from '../session/session-store';
import { notifyLiveChange } from '../session/live-ports';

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
  const [videoFailed, setVideoFailed] = useState(false);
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

  // In a session, only the host is heard. A client plays the same file silently.
  const {
    follows, transport: hostTransport, receive: receiveHostTransport, catchUp, forget: forgetHostPosition, readOwed,
  } = useHostTransport(videoLayerAssetId, () => setVideoRequestedPlay(false));

  const videoLayerPlayback = useMemo(() => ({
    autoplay: videoRequestedPlay,
    loop: videoLoopEnabled,
    muted: videoMuted || follows,
    volume: videoVolume,
    playbackRate: 1,
  }), [follows, videoLoopEnabled, videoMuted, videoVolume, videoRequestedPlay]);

  // Keep the armed layer video alive even if the currently visible surface
  // changes and temporarily unmounts the SceneStage that was using it. The
  // retain handle is created once per src and updated in place for option
  // changes (mute/loop/play) so toggling a transport control never tears
  // down the underlying <video> and resets currentTime.
  const videoLayerHandleRef = useRef<VideoLayerHandle | null>(null);
  const videoLayerPlaybackRef = useRef(videoLayerPlayback);
  videoLayerPlaybackRef.current = videoLayerPlayback;
  const videoLayerSrc = videoLayerAsset?.src ?? null;
  const videoLayerSrcRef = useRef(videoLayerSrc);
  videoLayerSrcRef.current = videoLayerSrc;
  // Videos that play on until the one that replaces them can.
  const outgoingRef = useRef(new Map<VideoLayerHandle, { element: HTMLVideoElement | null; playing: boolean }>());
  const heardElementRef = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    if (!videoLayerSrc) return undefined;
    const outgoing = outgoingRef.current;
    const handle = retainVideoSource(videoLayerSrc, videoLayerPlaybackRef.current);
    videoLayerHandleRef.current = handle;
    return () => {
      videoLayerHandleRef.current = null;
      const next = videoLayerSrcRef.current;
      if (!next || next === videoLayerSrc) {
        for (const waiting of outgoing.keys()) waiting.release();
        handle.release();
        return;
      }
      const element = getLayerVideoElement(videoLayerSrc);
      outgoing.set(handle, { element, playing: element !== null && !element.paused && !element.ended });
      handle.handOver(next, () => {
        outgoing.delete(handle);
        // It may have been chosen again meanwhile.
        const isHeard = element === heardElementRef.current || [...outgoing.values()].some((other) => other.element === element);
        if (element && !isHeard) removeNdiAudioElement(element);
      });
    };
  }, [videoLayerSrc]);
  useEffect(() => {
    videoLayerHandleRef.current?.setOptions(videoLayerPlayback);
    // Play is meant for the new one. One that stood still must not start again.
    const current = getLayerVideoElement(videoLayerSrcRef.current);
    for (const [handle, { element, playing }] of outgoingRef.current) if (element !== current) handle.setOptions({ ...videoLayerPlayback, autoplay: videoLayerPlayback.autoplay && playing });
  }, [videoLayerPlayback]);

  // Track the live HTMLVideoElement for the armed layer video. Re-checks
  // when the registry signals an entry was created/loaded/removed, and when
  // videoLayerAsset changes.
  useEffect(() => {
    function refresh() {
      const next = videoLayerAsset ? getLayerVideoElement(videoLayerAsset.src) : null;
      setLayerVideoElement((prev) => (prev === next ? prev : next));
      const failed = isLayerVideoBroken(videoLayerAsset?.src ?? null);
      setVideoFailed(failed);
      if (failed && !followsHost()) setVideoRequestedPlay(false);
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
    const outgoing = outgoingRef.current;
    addNdiAudioElement(layerVideoElement);
    heardElementRef.current = layerVideoElement;
    return () => {
      heardElementRef.current = null;
      if (![...outgoing.values()].some(({ element }) => element === layerVideoElement)) removeNdiAudioElement(layerVideoElement);
    };
  }, [layerVideoElement]);

  const videoAssetIdRef = useLatest(videoLayerAssetId);
  useEffect(() => (
    layerVideoElement ? watchMediaTriggers(layerVideoElement, () => (followsHost() || readOwed() ? null : videoAssetIdRef.current)) : undefined
  ), [layerVideoElement, readOwed, videoAssetIdRef]);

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
      // There is none for a moment while the pool loads the file again to get past an error.
      if (Number.isFinite(el.duration)) setVideoDuration(el.duration);
    }
    function handlePlay() { setVideoIsPlaying(true); }
    function handlePause() { setVideoIsPlaying(false); }
    function handleLoadedMetadata() { catchUp(el); }
    function handleEnded() {
      if (followsHost()) return;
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
    el.addEventListener('loadedmetadata', handleLoadedMetadata);
    for (const type of ['playing', 'pause', 'seeked']) el.addEventListener(type, notifyLiveChange);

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
      el.removeEventListener('loadedmetadata', handleLoadedMetadata);
      for (const type of ['playing', 'pause', 'seeked']) el.removeEventListener(type, notifyLiveChange);
    };
  }, [catchUp, layerVideoElement]);

  useEffect(() => {
    // Right after a switch this is still the last one.
    if (!layerVideoElement || layerVideoElement !== getLayerVideoElement(videoLayerSrcRef.current)) return;
    if (videoRequestedPlay) {
      if (layerVideoElement.paused) {
        let currentRequest = true;
        void layerVideoElement.play().catch(() => {
          // Still playing means that the pool loaded the file again and went on.
          if (currentRequest && layerVideoElement.paused && !followsHost()) setVideoRequestedPlay(false);
        });
        return () => { currentRequest = false; };
      }
      return;
    }
    if (!layerVideoElement.paused) {
      layerVideoElement.pause();
    }
  }, [layerVideoElement, videoRequestedPlay]);

  useEffect(() => {
    if (layerVideoElement) catchUp(layerVideoElement);
  }, [catchUp, follows, hostTransport, layerVideoElement]);

  // Becoming the host: this element now decides, so settle whatever it could
  // not act on while it followed.
  const followedRef = useRef(follows);
  useEffect(() => {
    const tookOver = followedRef.current && !follows;
    followedRef.current = follows;
    if (!tookOver || !layerVideoElement || !videoRequestedPlay || !layerVideoElement.paused) return;
    if (layerVideoElement.ended) setVideoRequestedPlay(false);
    else void layerVideoElement.play().catch(() => setVideoRequestedPlay(false));
  }, [follows, layerVideoElement, videoRequestedPlay]);

  const armVideo = useCallback((assetId: Id) => {
    const asset = videoAssets.find((a) => a.id === assetId);
    if (!asset) return;
    retryLayerVideo(asset.src);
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
    retryLayerVideo(videoLayerAsset.src);
    setVideoRequestedPlay(true);
  }, [videoLayerAsset]);

  const pauseVideo = useCallback(() => {
    setVideoRequestedPlay(false);
  }, []);

  const toggleVideoPlayback = useCallback(() => {
    if (!videoLayerAsset) return;
    retryLayerVideo(videoLayerAsset.src);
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
    forgetHostPosition();
    layerVideoElement.currentTime = safe;
    setVideoCurrentTime(safe);
  }, [forgetHostPosition, layerVideoElement]);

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
    failed: videoFailed,
    requestedPlay: videoRequestedPlay,
    isPlaying: follows ? videoRequestedPlay && videoLayerAsset !== null : videoIsPlaying,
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
  }), [follows, videoRequestedPlay, getCurrentTime, isPlaybackRunning, armVideo, changeVideoVolume, videoVolume, clearVideo, pauseVideo, playNextVideo, playPreviousVideo, playVideo, seekVideo, toggleVideoLoop, toggleVideoMuted, toggleVideoPlayback, videoAssets, videoCurrentTime, videoDuration, videoFailed, videoIsPlaying, videoLayerAsset, videoLoopEnabled, videoMuted]);

  const host = useMemo<HostTransportControls>(() => ({
    setLoop: setVideoLoopEnabled,
    setMuted: setVideoMuted,
    read: () => ({
      assetId: videoLayerAssetId, playing: videoRequestedPlay, loop: videoLoopEnabled, muted: videoMuted, volume: videoVolume,
      ...(readOwed() || { positionSeconds: getCurrentTime(), sampledAtMs: Date.now() }),
    }),
    apply: (state) => {
      setVideoLayerAssetId(state.assetId);
      setVideoRequestedPlay(state.playing);
      setVideoLoopEnabled(state.loop);
      setVideoMuted(state.muted);
      setVideoVolume(state.volume);
      receiveHostTransport(state);
    },
  }), [getCurrentTime, readOwed, receiveHostTransport, setVideoLayerAssetId, videoLayerAssetId, videoLoopEnabled, videoMuted, videoRequestedPlay, videoVolume]);

  return { video, videoLayerPlayback, host };
}
