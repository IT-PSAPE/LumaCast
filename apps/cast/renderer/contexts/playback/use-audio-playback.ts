import { isAudioElementRunning } from './audio-element-clock';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { MediaAsset } from '@lumacast/composition';
import { addNdiAudioElement, removeNdiAudioElement } from '../../runtime/ndi-audio-capture';
import { resolveAdjacentAssetRequiringCurrent } from '@lumacast/playback';
import type { AudioValue, HostTransportControls } from './playback-types';
import { useHostTransport } from './follow-host-transport';
import { watchMediaTriggers } from './media-triggers';
import { followsHost } from '../session/session-store';
import { notifyLiveChange } from '../session/live-ports';

/** The shared <audio> element: intent state in, element calls out. */
export function useAudioPlayback({ mediaAssets, setStatusText }: {
  mediaAssets: readonly MediaAsset[];
  setStatusText: (text: string) => void;
}): AudioValue & { host: HostTransportControls } {
  // ── Audio playback ──
  //
  // State-as-source-of-truth model:
  //  * `currentAudioAssetId` and `requestedPlay` declare the user's intent.
  //  * Effects synchronize the <audio> element to match that intent.
  //  * Audio events (timeupdate, durationchange, ended, error) update derived
  //    state (`currentTime`, `duration`) and revoke `requestedPlay` only on
  //    natural end / failure — never to mirror our own pause()/play() calls,
  //    which is what caused the previous play/pause oscillation.

  const audioAssets = useMemo(() => mediaAssets.filter((asset) => asset.type === 'audio'), [mediaAssets]);
  const audioElementRef = useRef<HTMLAudioElement | null>(null);

  const [currentAudioAssetId, setCurrentAudioAssetId] = useState<Id | null>(null);
  const [requestedPlay, setRequestedPlay] = useState(false);
  const [loopEnabled, setLoopEnabled] = useState(true);
  const [audioMuted, setAudioMuted] = useState(false);
  const [audioVolume, setAudioVolume] = useState(1);
  const changeAudioVolume = useCallback((volume: number) => {
    if (Number.isFinite(volume)) setAudioVolume(Math.max(0, Math.min(1, volume)));
  }, []);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [failed, setFailed] = useState(false);
  /** A finished track shows 0:00 although its element rests at the end. Other machines must be told what is shown. */
  const rewoundRef = useRef(false);

  // In a session, only the host is heard. A client plays the same file silently.
  const {
    follows, transport: hostTransport, receive: receiveHostTransport, catchUp, forget: forgetHostPosition, readOwed,
  } = useHostTransport(currentAudioAssetId, () => setRequestedPlay(false));

  const currentAudioAsset = useMemo(() => {
    if (!currentAudioAssetId) return null;
    return audioAssets.find((asset) => asset.id === currentAudioAssetId) ?? null;
  }, [audioAssets, currentAudioAssetId]);
  const currentAudioSrc = currentAudioAsset?.src ?? null;

  const isPlaying = requestedPlay && currentAudioAsset !== null;

  // Mount the <audio> element + listeners exactly once per provider lifecycle.
  // Creating it inside the effect (rather than in the render body) keeps
  // remount cleanup honest: the cleanup runs, the ref is nulled, and the next
  // mount gets a fresh element instead of reusing one we already tore down.
  useEffect(() => {
    const audioEl = document.createElement('audio');
    audioEl.preload = 'auto';
    // Required so MediaElementAudioSourceNode (NDI audio capture) doesn't
    // taint to silence — pairs with the ACAO header the cast-media protocol
    // handler returns.
    audioEl.crossOrigin = 'anonymous';
    audioElementRef.current = audioEl;

    function handleTimeUpdate() {
      rewoundRef.current = false;
      setCurrentTime(audioEl.currentTime);
    }
    function handleDurationChange() {
      setDuration(Number.isFinite(audioEl.duration) ? audioEl.duration : 0);
    }
    function handleLoadedMetadata() {
      setFailed(false);
      catchUp(audioEl);
    }
    function handleEnded() {
      if (followsHost()) return;
      // Browser handles native looping when `audioEl.loop` is true, so we
      // only see 'ended' for natural finishes.
      setRequestedPlay(false);
      rewoundRef.current = true;
      setCurrentTime(0);
    }
    function handleError() {
      console.error('[Audio] Element error:', audioEl.error);
      setFailed(true);
      if (followsHost()) return;
      forgetHostPosition();
      setRequestedPlay(false);
    }

    audioEl.addEventListener('timeupdate', handleTimeUpdate);
    audioEl.addEventListener('durationchange', handleDurationChange);
    audioEl.addEventListener('ended', handleEnded);
    audioEl.addEventListener('error', handleError);
    audioEl.addEventListener('loadedmetadata', handleLoadedMetadata);
    for (const type of ['playing', 'pause', 'seeked']) audioEl.addEventListener(type, notifyLiveChange);
    const stopTriggers = watchMediaTriggers(audioEl, () => (followsHost() || readOwed() ? null : audioEl.dataset.assetId ?? null));
    addNdiAudioElement(audioEl);

    return () => {
      stopTriggers();
      audioEl.removeEventListener('timeupdate', handleTimeUpdate);
      audioEl.removeEventListener('durationchange', handleDurationChange);
      audioEl.removeEventListener('ended', handleEnded);
      audioEl.removeEventListener('error', handleError);
      audioEl.removeEventListener('loadedmetadata', handleLoadedMetadata);
      for (const type of ['playing', 'pause', 'seeked']) audioEl.removeEventListener(type, notifyLiveChange);
      removeNdiAudioElement(audioEl);
      audioEl.pause();
      audioEl.removeAttribute('src');
      audioEl.load();
      audioElementRef.current = null;
    };
  }, [catchUp, forgetHostPosition, readOwed]);

  // Preserve playback across snapshot refreshes, while reloading a replaced
  // source even when the asset keeps its id.
  useEffect(() => {
    const audioEl = audioElementRef.current;
    if (!audioEl) return;

    if (!currentAudioAssetId) {
      if (audioEl.dataset.assetId) {
        audioEl.pause();
        audioEl.removeAttribute('src');
        delete audioEl.dataset.assetId;
        audioEl.load();
        setCurrentTime(0);
        setDuration(0);
        setFailed(false);
      }
      return;
    }

    const asset = audioAssets.find((a) => a.id === currentAudioAssetId);
    if (!asset) return;
    if (audioEl.dataset.assetId === asset.id && audioEl.getAttribute('src') === asset.src) return;

    audioEl.pause();
    audioEl.src = asset.src;
    audioEl.dataset.assetId = asset.id;
    audioEl.currentTime = 0;
    setCurrentTime(0);
    setDuration(0);
    setFailed(false);
  }, [audioAssets, currentAudioAssetId]);

  // Sync play/pause to the user's intent. Only ever calls play() or pause()
  // when the element is in the opposite state, so it can't fight itself.
  useEffect(() => {
    const audioEl = audioElementRef.current;
    if (!audioEl) return;
    if (!currentAudioAssetId || currentAudioSrc === null) return;

    if (requestedPlay && audioEl.paused) {
      let currentRequest = true;
      void audioEl.play().catch((error: unknown) => {
        if (!currentRequest) return;
        // AbortError fires when a subsequent src change or pause() interrupts
        // a play in progress. The user's intent isn't violated — the new state
        // will run its own play() — so don't unilaterally clear requestedPlay.
        if (error instanceof DOMException && error.name === 'AbortError') return;
        console.error('[Audio] Play failed:', error);
        if (!followsHost()) setRequestedPlay(false);
      });
      return () => { currentRequest = false; };
    } else if (!requestedPlay && !audioEl.paused) {
      audioEl.pause();
    }
  }, [requestedPlay, currentAudioAssetId, currentAudioSrc]);

  useEffect(() => {
    const audioEl = audioElementRef.current;
    if (!audioEl) return;
    audioEl.loop = loopEnabled;
  }, [loopEnabled]);

  useEffect(() => {
    const audioEl = audioElementRef.current;
    if (!audioEl) return;
    audioEl.muted = audioMuted || follows;
  }, [audioMuted, follows]);

  useEffect(() => {
    if (audioElementRef.current) audioElementRef.current.volume = audioVolume;
  }, [audioVolume]);

  useEffect(() => {
    const audioEl = audioElementRef.current;
    if (audioEl && currentAudioSrc !== null) catchUp(audioEl);
  }, [catchUp, currentAudioSrc, follows, hostTransport]);

  // Becoming the host: this element now decides, so settle whatever it could
  // not act on while it followed.
  const followedRef = useRef(follows);
  useEffect(() => {
    const tookOver = followedRef.current && !follows;
    followedRef.current = follows;
    const audioEl = audioElementRef.current;
    if (!tookOver || !audioEl || !requestedPlay || !audioEl.paused) return;
    if (audioEl.ended) setRequestedPlay(false);
    else void audioEl.play().catch(() => setRequestedPlay(false));
  }, [follows, requestedPlay]);

  // Cleanup-only: if the currently armed asset disappears from the project
  // (deleted, filtered out, etc.), null out our state. The src-sync effect
  // above will then tear the source off the element on the next render.
  useEffect(() => {
    if (!currentAudioAssetId || follows) return;
    if (audioAssets.some((asset) => asset.id === currentAudioAssetId)) return;
    setCurrentAudioAssetId(null);
    setRequestedPlay(false);
  }, [audioAssets, currentAudioAssetId, follows]);

  // ── Public actions ─────────────────────────────────────────────
  // Each action only updates state. The effects above translate intent into
  // <audio> element calls, exactly once per state transition.

  /** An element that failed stays failed until it is told to load again. */
  const retryFailed = useCallback(() => {
    const audioEl = audioElementRef.current;
    if (!audioEl?.error) return;
    setFailed(false);
    audioEl.load();
  }, []);

  // A copy that follows the host is silent, so nothing is missing there.
  const failedName = failed && !follows ? currentAudioAsset?.name ?? null : null;
  useEffect(() => {
    if (failedName !== null) setStatusText(`${failedName} can't be played`);
  }, [failedName, setStatusText]);

  const armAudio = useCallback((assetId: Id) => {
    const asset = audioAssets.find((a) => a.id === assetId);
    if (!asset) return;
    if (asset.id === currentAudioAssetId) retryFailed();
    setCurrentAudioAssetId(asset.id);
    setRequestedPlay(true);
    setStatusText(`Audio: ${asset.name}`);
  }, [audioAssets, currentAudioAssetId, retryFailed, setStatusText]);

  const selectAudio = useCallback((assetId: Id) => {
    const asset = audioAssets.find((a) => a.id === assetId);
    if (!asset) return;
    setCurrentAudioAssetId(asset.id);
    // Intentionally does not change `requestedPlay` — switching tracks while
    // playing keeps playing; while paused, stays paused.
  }, [audioAssets]);

  const playAudio = useCallback(() => {
    if (!currentAudioAssetId) return;
    retryFailed();
    setRequestedPlay(true);
  }, [currentAudioAssetId, retryFailed]);

  const pauseAudio = useCallback(() => {
    setRequestedPlay(false);
  }, []);

  const togglePlayback = useCallback(() => {
    if (!currentAudioAssetId) return;
    retryFailed();
    setRequestedPlay((prev) => !prev);
  }, [currentAudioAssetId, retryFailed]);

  const playAdjacent = useCallback((direction: 1 | -1) => {
    const nextAsset = resolveAdjacentAssetRequiringCurrent(audioAssets, currentAudioAssetId, direction);
    if (!nextAsset) return;
    setCurrentAudioAssetId(nextAsset.id);
    setRequestedPlay(true);
  }, [audioAssets, currentAudioAssetId]);

  const playPrevious = useCallback(() => { playAdjacent(-1); }, [playAdjacent]);
  const playNext = useCallback(() => { playAdjacent(1); }, [playAdjacent]);

  const toggleLoop = useCallback(() => {
    setLoopEnabled((prev) => !prev);
  }, []);

  const toggleAudioMuted = useCallback(() => {
    setAudioMuted((prev) => !prev);
  }, []);

  const seekTo = useCallback((time: number) => {
    const audioEl = audioElementRef.current;
    if (!audioEl) return;
    const max = Number.isFinite(audioEl.duration) ? audioEl.duration : time;
    const safe = Number.isFinite(time) ? Math.min(Math.max(time, 0), max) : 0;
    forgetHostPosition();
    rewoundRef.current = false;
    audioEl.currentTime = safe;
    setCurrentTime(safe);
  }, [forgetHostPosition]);

  const clearAudio = useCallback(() => {
    setCurrentAudioAssetId(null);
    setRequestedPlay(false);
  }, []);

  const getCurrentTime = useCallback(() => {
    const audioEl = audioElementRef.current;
    if (!audioEl) return 0;
    const t = audioEl.currentTime;
    return Number.isFinite(t) ? t : 0;
  }, []);

  const isPlaybackRunning = useCallback(() => (
    isAudioElementRunning(audioElementRef.current, currentAudioAssetId, requestedPlay)
  ), [currentAudioAssetId, requestedPlay]);

  const audio = useMemo<AudioValue>(() => ({
    audioAssets,
    currentAudioAsset,
    currentAudioAssetId: currentAudioAsset?.id ?? null,
    currentTime,
    duration,
    // The host plays it. What this machine cannot read is not missing from the show.
    failed: failed && !follows,
    isPlaying,
    loopEnabled,
    muted: audioMuted,
    volume: audioVolume,
    setVolume: changeAudioVolume,
    armAudio,
    clearAudio,
    getCurrentTime,
    isPlaybackRunning,
    pause: pauseAudio,
    play: playAudio,
    playNext,
    playPrevious,
    seekTo,
    selectAudio,
    toggleLoop,
    toggleMuted: toggleAudioMuted,
    togglePlayback,
  }), [armAudio, audioAssets, audioMuted, audioVolume, changeAudioVolume, clearAudio, currentAudioAsset, currentTime, duration, failed, follows, getCurrentTime, isPlaybackRunning, isPlaying, loopEnabled, pauseAudio, playAudio, playNext, playPrevious, seekTo, selectAudio, toggleAudioMuted, toggleLoop, togglePlayback]);

  const host = useMemo<HostTransportControls>(() => ({
    setLoop: setLoopEnabled,
    setMuted: setAudioMuted,
    read: () => ({
      assetId: currentAudioAssetId, playing: requestedPlay, loop: loopEnabled, muted: audioMuted, volume: audioVolume,
      ...(readOwed() || { positionSeconds: rewoundRef.current ? 0 : getCurrentTime(), sampledAtMs: Date.now() }),
    }),
    apply: (state) => {
      setCurrentAudioAssetId(state.assetId);
      setRequestedPlay(state.playing);
      setLoopEnabled(state.loop);
      setAudioMuted(state.muted);
      setAudioVolume(state.volume);
      receiveHostTransport(state);
    },
  }), [audioMuted, audioVolume, currentAudioAssetId, getCurrentTime, loopEnabled, readOwed, receiveHostTransport, requestedPlay]);

  return useMemo(() => ({ ...audio, host }), [audio, host]);
}
