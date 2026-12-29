import { useEffect, useRef, useState } from 'react';
import { useLatest } from '@renderer/hooks/use-latest';
import type { MediaAsset } from '@lumacast/composition';
import type { MediaTransportValue } from '../../contexts/playback/playback-types';
import { useAudio, useVideo, usePresentationLayerActions } from '../../contexts/playback/playback-context';
import { useWorkbench } from '../../contexts/workbench-context';
import { useSessionLock } from '../../contexts/session/session-store';
import { MediaTrack } from './media-track';
import { AddMarkerButton, SyncButton, SyncMoreMenu, useMediaSync } from './media-sync-editor';
import { MediaTransport } from './media-transport-controls';

function canRecordMarker(event: KeyboardEvent, scope: string): boolean {
  if (event.repeat || event.isComposing || event.defaultPrevented) return false;
  if (event.key.toLowerCase() !== 'm' || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
  const target = event.target;
  if (!(target instanceof Element) || target.closest('input, textarea, select, [contenteditable="true"]')) return false;
  return target.closest('[data-shortcuts-scope]')?.getAttribute('data-shortcuts-scope') === scope;
}

export function AudioTransportControls() {
  const audio = useAudio();
  return <Transport kind="Audio" player={audio} asset={audio.currentAudioAsset} onStop={audio.clearAudio}
    error={audio.failed ? 'This audio can\'t be played. The file may be damaged or missing.' : null} />;
}

export function VideoTransportControls() {
  const video = useVideo();
  const { clearLayer } = usePresentationLayerActions();
  return <Transport kind="Video" player={video} asset={video.currentVideoAsset} onStop={() => clearLayer('video')}
    error={video.failed ? 'This video can\'t be played. The file may be damaged or missing.' : null} />;
}

interface TransportProps {
  kind: 'Audio' | 'Video';
  player: MediaTransportValue;
  asset: MediaAsset | null;
  onStop: () => void;
  error?: string | null;
}

function Transport({ kind, player, asset, onStop, error = null }: TransportProps) {
  const { overlayStack } = useWorkbench();
  const scope = kind === 'Audio' ? 'audio-focus' : 'video-focus';
  const sync = useMediaSync(kind === 'Audio' ? 'audio' : 'video', asset?.id ?? null, player);
  const locked = useSessionLock('show') !== null;
  // While the clip is turning slides, its markers are live too.
  const markersLocked = locked && sync.enabled;
  const safeDuration = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : 0;
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [draftTime, setDraftTime] = useState(0);
  const resumeAfterScrubRef = useRef(false);
  const overlayOpen = overlayStack.stack.length > 0;

  function handleMarkerShortcut(event: KeyboardEvent) {
    if (overlayOpen) return;
    if (markersLocked || !asset || !sync.assetId || !canRecordMarker(event, scope)) return;
    event.preventDefault();
    sync.record();
  }

  // One stable listener that always calls the latest handler, so it is not
  // re-registered on every playback tick.
  const markerShortcutRef = useLatest(handleMarkerShortcut);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => markerShortcutRef.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [markerShortcutRef]);

  function handleSeek(next: number) {
    if (!Number.isFinite(next)) return;
    setDraftTime(next);
    player.seekTo(next);
  }

  function handleScrubStart() {
    if (!asset || safeDuration === 0) return;
    resumeAfterScrubRef.current = player.isPlaying;
    setDraftTime(Math.min(player.currentTime, safeDuration));
    setIsScrubbing(true);
    if (player.isPlaying) player.pause();
  }

  function handleScrubEnd() {
    if (!isScrubbing) return;
    setIsScrubbing(false);
    if (resumeAfterScrubRef.current) {
      player.play();
    }
    resumeAfterScrubRef.current = false;
  }

  const shownTime = isScrubbing ? draftTime : player.currentTime;

  return (
    <MediaTransport
      kind={kind}
      locked={locked}
      name={asset?.name ?? null}
      mediaId={asset?.id ?? null}
      isPlaying={player.isPlaying}
      loopEnabled={player.loopEnabled}
      muted={player.muted}
      volume={player.volume}
      currentTime={shownTime}
      duration={safeDuration}
      onTogglePlayback={player.togglePlayback}
      onSeek={handleSeek}
      onToggleLoop={player.toggleLoop}
      onStop={onStop}
      onToggleMuted={player.toggleMuted}
      onVolumeChange={player.setVolume}
      shortcutsScope={scope}
      shortcutsEnabled={!overlayOpen}
      sync={<SyncButton controller={sync} locked={locked} />}
      actions={(
        <>
          <AddMarkerButton controller={sync} disabled={markersLocked || !asset} />
          <SyncMoreMenu controller={sync} disabled={markersLocked || !asset} />
        </>
      )}
      track={(
        <MediaTrack
          kind={kind}
          key={asset?.id ?? 'empty'}
          src={asset?.src}
          duration={safeDuration}
          currentTime={shownTime}
          disabled={!asset}
          locked={locked}
          controller={sync}
          onSeek={handleSeek}
          onScrubStart={handleScrubStart}
          onScrubEnd={handleScrubEnd}
        />
      )}
      error={error ?? sync.error}
    />
  );
}
