import { useEffect, useRef, useState } from 'react';
import { useLatest } from '@renderer/hooks/use-latest';
import { useAudio } from '../../contexts/playback/playback-context';
import { useWorkbench } from '../../contexts/workbench-context';
import { AudioWaveformTrack } from './audio-waveform-track';
import { AddMarkerButton, SyncButton, SyncMoreMenu, useAudioSync } from './audio-sync-editor';
import { MediaTransport } from './media-transport-controls';

function isEditableTargetScoped(target: HTMLElement | null): boolean {
  if (!target) return false;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return true;
  return target.isContentEditable || target.closest<HTMLElement>('[contenteditable="true"]') !== null;
}

// The marker shortcut is deliberately narrow: it only fires while focus sits
// inside an audio-focus scope (transport or audio bin), never from editable
// controls, with modifier keys, on auto-repeat, once consumed, or while an
// overlay is open.
function canRecordAudioMarker(event: KeyboardEvent): boolean {
  if (event.repeat || event.isComposing) return false;
  if (event.key !== 'm' && event.key !== 'M') return false;
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
  const target = event.target;
  if (!(target instanceof Element)) return false;
  if (isEditableTargetScoped(target as HTMLElement)) return false;
  // The bin opts out of Show keys, then opts its track list into M. An
  // ignored control nested in the transport still owns its own keys.
  return target.closest('[data-shortcuts-scope]')?.getAttribute('data-shortcuts-scope') === 'audio-focus';
}

// Player for the picked audio, above the audio bin: the shared row plus Sync,
// Add marker (M) and More, and markers on the waveform.
export function AudioTransportControls() {
  const audio = useAudio();
  const audioSync = useAudioSync();
  const { overlayStack } = useWorkbench();
  const armed = audio.currentAudioAsset;
  const hasAudio = Boolean(armed);
  const safeDuration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [draftTime, setDraftTime] = useState(0);
  const resumeAfterScrubRef = useRef(false);
  const overlayOpen = overlayStack.stack.length > 0;

  function handleMarkerShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    if (overlayOpen) return;
    if (!hasAudio || !audioSync.assetId || !canRecordAudioMarker(event)) return;
    event.preventDefault();
    audioSync.record();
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
    audio.seekTo(next);
  }

  function handleScrubStart() {
    if (!hasAudio || safeDuration === 0) return;
    resumeAfterScrubRef.current = audio.isPlaying;
    setDraftTime(Math.min(audio.currentTime, safeDuration));
    setIsScrubbing(true);
    if (audio.isPlaying) audio.pause();
  }

  function handleScrubEnd() {
    if (!isScrubbing) return;
    setIsScrubbing(false);
    if (resumeAfterScrubRef.current) {
      audio.play();
    }
    resumeAfterScrubRef.current = false;
  }

  const shownTime = isScrubbing ? draftTime : audio.currentTime;

  return (
    <MediaTransport
      kind="Audio"
      name={armed?.name ?? null}
      mediaId={armed?.id ?? null}
      isPlaying={audio.isPlaying}
      loopEnabled={audio.loopEnabled}
      muted={audio.muted}
      volume={audio.volume}
      currentTime={shownTime}
      duration={safeDuration}
      onTogglePlayback={audio.togglePlayback}
      onSeek={handleSeek}
      onToggleLoop={audio.toggleLoop}
      onStop={audio.clearAudio}
      onToggleMuted={audio.toggleMuted}
      onVolumeChange={audio.setVolume}
      shortcutsScope="audio-focus"
      shortcutsEnabled={!overlayOpen}
      sync={<SyncButton controller={audioSync} />}
      actions={(
        <>
          <AddMarkerButton controller={audioSync} disabled={!hasAudio} />
          <SyncMoreMenu controller={audioSync} disabled={!hasAudio} />
        </>
      )}
      track={(
        <AudioWaveformTrack
          key={armed?.id ?? 'empty'}
          src={armed?.src}
          duration={safeDuration}
          currentTime={shownTime}
          disabled={!hasAudio}
          controller={audioSync}
          onSeek={handleSeek}
          onScrubStart={handleScrubStart}
          onScrubEnd={handleScrubEnd}
        />
      )}
      error={audioSync.error}
    />
  );
}
