import { isAudioElementRunning } from './audio-element-clock';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { MediaAsset } from '@lumacast/composition';
import { addNdiAudioElement, removeNdiAudioElement } from '../../runtime/ndi-audio-capture';
import { resolveAdjacentAssetRequiringCurrent } from '@lumacast/playback';
import type { AudioValue } from './playback-types';

/** The shared <audio> element: intent state in, element calls out. */
export function useAudioPlayback({ mediaAssets, setStatusText }: {
  mediaAssets: readonly MediaAsset[];
  setStatusText: (text: string) => void;
}): AudioValue {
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

    function handleTimeUpdate() { setCurrentTime(audioEl.currentTime); }
    function handleDurationChange() {
      setDuration(Number.isFinite(audioEl.duration) ? audioEl.duration : 0);
    }
    function handleEnded() {
      // Browser handles native looping when `audioEl.loop` is true, so we
      // only see 'ended' for natural finishes.
      setRequestedPlay(false);
      setCurrentTime(0);
    }
    function handleError() {
      console.error('[Audio] Element error:', audioEl.error);
      setRequestedPlay(false);
    }

    audioEl.addEventListener('timeupdate', handleTimeUpdate);
    audioEl.addEventListener('durationchange', handleDurationChange);
    audioEl.addEventListener('ended', handleEnded);
    audioEl.addEventListener('error', handleError);
    addNdiAudioElement(audioEl);

    return () => {
      audioEl.removeEventListener('timeupdate', handleTimeUpdate);
      audioEl.removeEventListener('durationchange', handleDurationChange);
      audioEl.removeEventListener('ended', handleEnded);
      audioEl.removeEventListener('error', handleError);
      removeNdiAudioElement(audioEl);
      audioEl.pause();
      audioEl.removeAttribute('src');
      audioEl.load();
      audioElementRef.current = null;
    };
  }, []);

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
        setRequestedPlay(false);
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
    audioEl.muted = audioMuted;
  }, [audioMuted]);

  useEffect(() => {
    if (audioElementRef.current) audioElementRef.current.volume = audioVolume;
  }, [audioVolume]);

  // Cleanup-only: if the currently armed asset disappears from the project
  // (deleted, filtered out, etc.), null out our state. The src-sync effect
  // above will then tear the source off the element on the next render.
  useEffect(() => {
    if (!currentAudioAssetId) return;
    if (audioAssets.some((asset) => asset.id === currentAudioAssetId)) return;
    setCurrentAudioAssetId(null);
    setRequestedPlay(false);
  }, [audioAssets, currentAudioAssetId]);

  // ── Public actions ─────────────────────────────────────────────
  // Each action only updates state. The effects above translate intent into
  // <audio> element calls, exactly once per state transition.

  const armAudio = useCallback((assetId: Id) => {
    const asset = audioAssets.find((a) => a.id === assetId);
    if (!asset) return;
    setCurrentAudioAssetId(asset.id);
    setRequestedPlay(true);
    setStatusText(`Audio: ${asset.name}`);
  }, [audioAssets, setStatusText]);

  const selectAudio = useCallback((assetId: Id) => {
    const asset = audioAssets.find((a) => a.id === assetId);
    if (!asset) return;
    setCurrentAudioAssetId(asset.id);
    // Intentionally does not change `requestedPlay` — switching tracks while
    // playing keeps playing; while paused, stays paused.
  }, [audioAssets]);

  const playAudio = useCallback(() => {
    if (!currentAudioAssetId) return;
    setRequestedPlay(true);
  }, [currentAudioAssetId]);

  const pauseAudio = useCallback(() => {
    setRequestedPlay(false);
  }, []);

  const togglePlayback = useCallback(() => {
    if (!currentAudioAssetId) return;
    setRequestedPlay((prev) => !prev);
  }, [currentAudioAssetId]);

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
    audioEl.currentTime = safe;
    setCurrentTime(safe);
  }, []);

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
  }), [armAudio, audioAssets, audioMuted, audioVolume, changeAudioVolume, clearAudio, currentAudioAsset, currentTime, duration, getCurrentTime, isPlaybackRunning, isPlaying, loopEnabled, pauseAudio, playAudio, playNext, playPrevious, seekTo, selectAudio, toggleAudioMuted, toggleLoop, togglePlayback]);


  return audio;
}
