import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Id } from '@lumacast/kernel';
import type { ItemRef } from '@lumacast/composition';
import {
  AUTOMATION_TRIGGER_EVENT,
  createScheduleRuntime,
  selectActiveSchedule,
  mediaSyncAssetId,
  type MediaSyncSchedule,
  type AutomationTriggerEventDetail,
  type PlaybackSchedule,
  type ScheduleRuntime,
} from '@lumacast/automation';
import { useCast } from './app-context';
import { useNavigation } from './navigation-context';
import { useLatest } from '../hooks/use-latest';
import { itemRefsEqual } from '../utils/navigation-context-utils';
import { useWorkbench } from './workbench-context';
import { useAudio, useVideo } from './playback/playback-context';
import { useSlides } from './slide-context';
import { useProjectContent } from './use-project-content';
import { castApi } from '@renderer/runtime/cast-gateway';

// ─── Types ──────────────────────────────────────────────────────────

interface PlaybackSchedulesContextValue {
  schedules: PlaybackSchedule[];
  saveSchedule(schedule: PlaybackSchedule): Promise<void>;
  deleteSchedule(id: Id): Promise<void>;
  syncSuspended: boolean;
  activeSyncKind: MediaSyncSchedule['kind'] | null;
  resumeSync(kind?: MediaSyncSchedule['kind']): void;
}

// ─── Context ────────────────────────────────────────────────────────

const PlaybackSchedulesContext = createContext<PlaybackSchedulesContextValue | null>(null);

// Single tick cadence for both schedule kinds. The runtime does bounded work
// per tick (a step-pointer advance or one marker lookup) and never sets React
// state except on suspend/resume transitions, so this never rerenders at
// frame rate. Monotonic clock with a 20ms bounded tick.
const TICK_INTERVAL_MS = 20;

// ─── Provider ───────────────────────────────────────────────────────

export function PlaybackSchedulesProvider({ children }: { children: ReactNode }) {
  const { snapshot, mutatePatch, setStatusText } = useCast();
  const { currentItemRef, currentOutputItemRef, isDetachedDeckBrowser, browseItem } = useNavigation();
  const { state: { workbenchMode } } = useWorkbench();
  const video = useVideo();
  const audio = useAudio();
  const slides = useSlides();
  const { presentationsById, lyricsById, mediaAssetsById, slidesForItemRef } = useProjectContent();

  // ── Schedules live in the snapshot; persistence goes through the storage
  // worker via snapshot patches. No volatile copy is kept here.

  const schedules = useMemo(() => snapshot?.playbackSchedules ?? [], [snapshot]);

  const [syncSuspended, setSyncSuspended] = useState(false);

  // Only one clock can drive Program. A new playback start takes priority,
  // but pausing, scrubbing or changing tabs never hands off to another clip.
  const [preferred, setPreferred] = useState<MediaSyncSchedule['kind']>('audio-sync');
  const playingAudio = audio.isPlaying && schedules.some((s) =>
    s.kind === 'audio-sync' && s.enabled && s.audioAssetId === audio.currentAudioAssetId) ? audio.currentAudioAssetId : null;
  const playingVideo = video.isPlaying && schedules.some((s) =>
    s.kind === 'video-sync' && s.enabled && s.videoAssetId === video.currentVideoAssetId) ? video.currentVideoAssetId : null;
  useLayoutEffect(() => { if (playingAudio) setPreferred('audio-sync'); }, [playingAudio]);
  useLayoutEffect(() => { if (playingVideo) setPreferred('video-sync'); }, [playingVideo]);

  const selectedSchedule = useMemo(() => {
    const audioTrack = { kind: 'audio-sync', assetId: audio.currentAudioAssetId } as const;
    const videoTrack = { kind: 'video-sync', assetId: video.currentVideoAssetId } as const;
    const tracks = preferred === 'video-sync' ? [videoTrack, audioTrack] : [audioTrack, videoTrack];
    return selectActiveSchedule({
      schedules: schedules.map((schedule) => {
        const validIds = new Set(schedule.itemRef ? slidesForItemRef(schedule.itemRef).map((slide) => slide.id) : []);
        return schedule.kind === 'slide-timing'
          ? { ...schedule, steps: schedule.steps.filter((step) => validIds.has(step.slideId)) }
          : { ...schedule, markers: schedule.markers.map((marker) => marker.slideId && !validIds.has(marker.slideId) ? { ...marker, slideId: null } : marker) };
      }),
      outputItemRef: currentOutputItemRef,
      armed: tracks.filter(({ assetId }) => assetId && mediaAssetsById.has(assetId)),
      itemExists: (ref) => ref.type === 'presentation' ? presentationsById.has(ref.id) : lyricsById.has(ref.id),
    });
  }, [schedules, currentOutputItemRef, audio.currentAudioAssetId, video.currentVideoAssetId, preferred,
    presentationsById, lyricsById, mediaAssetsById, slidesForItemRef]);

  const sync = selectedSchedule && selectedSchedule.kind !== 'slide-timing' ? selectedSchedule : null;
  const activeSyncKind = sync?.kind ?? null;
  const activeAssetId = sync ? mediaSyncAssetId(sync) : null;
  const transport = activeSyncKind === 'video-sync' ? video : audio;
  const slidesRef = useLatest(slides);
  const transportRef = useLatest(transport);
  const armedAssetRef = useLatest(activeSyncKind === 'video-sync' ? video.currentVideoAssetId : audio.currentAudioAssetId);
  const selectedScheduleRef = useLatest(selectedSchedule);
  const heldAssetRef = useRef<Id | null>(null);

  // ── Headless runtime ──

  const runtimeRef = useRef<ScheduleRuntime | null>(null);

  if (!runtimeRef.current) {
    runtimeRef.current = createScheduleRuntime(
      () => ({
        slides: {
          activateSlide(itemRef: ItemRef, slideId: Id) {
            const active = runtimeRef.current?.getActiveSchedule();
            if (active && active.kind !== 'slide-timing') {
              if (heldAssetRef.current === mediaSyncAssetId(active)) return;
              slidesRef.current.activateScheduledSlide(itemRef, slideId, 'media');
            } else {
              slidesRef.current.activateScheduledSlide(itemRef, slideId);
            }
          },
        },
        media: {
          isPlaying: () => transportRef.current.isPlaybackRunning(),
          getCurrentTime: () => transportRef.current.getCurrentTime(),
          armedAssetId: () => armedAssetRef.current,
        },
        sync: {
          onSuspend() {
            setSyncSuspended(true);
          },
          onResume() {
            setSyncSuspended(false);
          },
        },
      }),
      { now: () => performance.now() },
    );
  }
  const runtime = runtimeRef.current;

  // ── Persistence (storage worker owns the tables) ──

  const saveSchedule = useCallback(async (schedule: PlaybackSchedule) => {
    await mutatePatch(() => castApi.savePlaybackSchedule(schedule));
  }, [mutatePatch]);

  const deleteSchedule = useCallback(async (id: Id) => {
    await mutatePatch(() => castApi.deletePlaybackSchedule(id));
  }, [mutatePatch]);

  // Open the deck as the Deck bin does, including before a delayed first
  // marker. Never switch workspaces or force the operator back on each tick.
  const browse = useLatest((item: ItemRef) => {
    if (!isDetachedDeckBrowser || !itemRefsEqual(currentItemRef, item)) browseItem(item);
  });
  const linkedType = sync?.itemRef?.type;
  const linkedId = sync?.itemRef?.id;
  const follow = workbenchMode === 'show' && !syncSuspended && transport.isPlaying;
  useEffect(() => {
    if (follow && linkedType && linkedId) browse.current({ type: linkedType, id: linkedId });
  }, [browse, follow, activeAssetId, linkedType, linkedId]);

  // Follow a marker only in the visible Show deck. Background playback must
  // not move an editor's selection or change the operator's playlist cursor.
  const visibleMarker = workbenchMode === 'show' && !syncSuspended && isDetachedDeckBrowser
    && linkedId && currentOutputItemRef?.id === linkedId && currentOutputItemRef.type === linkedType
    ? slides.browsedLiveSlideId : null;
  useLayoutEffect(() => {
    if (!visibleMarker) return;
    const { liveSlideIndex, slides: deck, setCurrentSlideIndex } = slidesRef.current;
    setCurrentSlideIndex(liveSlideIndex);
    setStatusText(`Live slide ${liveSlideIndex + 1} of ${deck.length}`);
  }, [visibleMarker, slides.liveSlideIndex, slidesRef, setStatusText]);

  // Start/stop only when the selected schedule's identity or content
  // changes. Snapshot churn produces new array identities every patch, so a
  // signature comparison keeps unrelated patches from restarting the timer
  // (and from clearing a manual suspend). Same-schedule content edits
  // preserve media suspension; switching schedules (or clearing selection)
  // clears the suspended UI state.
  const lastSignatureRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const signature = selectedSchedule ? JSON.stringify(selectedSchedule) : null;
    if (signature === lastSignatureRef.current) return;
    lastSignatureRef.current = signature;
    runtime.setActiveSchedule(selectedSchedule, { liveSlideId: slidesRef.current.liveSlide?.id ?? null });
    if (activeAssetId && heldAssetRef.current === activeAssetId) {
      runtime.onManualSlide({ liveSlideId: null });
    }
    setSyncSuspended(runtime.isSuspended());
  }, [selectedSchedule, activeAssetId, runtime, slidesRef]);

  // ── Manual activation detection ──
  //
  // Synchronous AUTOMATION_TRIGGER_EVENT subscription. Schedule-initiated
  // transitions dispatch the same event from inside
  // activateScheduledSlide, but they run while the runtime's own-activation
  // flag is set, so they never count as manual. Everything else — operator
  // activate/take/arm — suspends sync until resume.

  useEffect(() => {
    function handleTrigger(event: Event) {
      const detail = (event as CustomEvent<AutomationTriggerEventDetail>).detail;
      if (!detail) return;
      if (detail.triggerType !== 'slide.activate' && detail.triggerType !== 'slide.take') return;
      if (runtimeRef.current?.isScheduleActivation()) return;
      runtimeRef.current?.onManualSlide({ liveSlideId: detail.sourceId });
    }

    window.addEventListener(AUTOMATION_TRIGGER_EVENT, handleTrigger);
    return () => { window.removeEventListener(AUTOMATION_TRIGGER_EVENT, handleTrigger); };
  }, []);

  // Keep a manual clear suspended through marker edits. Disarming the clip
  // releases the hold, including Clear All followed by rearming the same clip.
  const previousOutput = useRef({ item: currentOutputItemRef, assetId: activeAssetId });
  useLayoutEffect(() => {
    const previous = previousOutput.current;
    const armed = (id: Id | null) => id && (id === audio.currentAudioAssetId || id === video.currentVideoAssetId);
    if (currentOutputItemRef || !armed(heldAssetRef.current)) heldAssetRef.current = null;
    if (previous.item && !currentOutputItemRef && armed(previous.assetId)) {
      heldAssetRef.current = previous.assetId;
      if (activeAssetId === previous.assetId) runtime.onManualSlide({ liveSlideId: null });
    }
    // Deleting the last destination can invalidate the schedule one render
    // before the live selection clears. Preserve its owner until that clear.
    const owner = activeAssetId ?? (currentOutputItemRef && armed(previous.assetId) ? previous.assetId : null);
    previousOutput.current = { item: currentOutputItemRef, assetId: owner };
  }, [currentOutputItemRef, activeAssetId, audio.currentAudioAssetId, video.currentVideoAssetId, runtime]);

  // ── Clock tick (bounded work, no rerenders) ──

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      runtime.tick();
    }, TICK_INTERVAL_MS);
    return () => { window.clearInterval(intervalId); };
  }, [runtime]);

  // ── Resume sync ──

  const resumeSync = useCallback((kind?: MediaSyncSchedule['kind']) => {
    const selected = selectedScheduleRef.current;
    if (kind && selected?.kind !== kind) {
      heldAssetRef.current = null;
      setPreferred(kind);
      return;
    }
    if (!selected) {
      runtime.stop();
      setSyncSuspended(false);
      return;
    }
    // Explicit resume clears suspend and may restore cleared output on the
    // next runtime tick (the playhead re-resolves the current marker).
    heldAssetRef.current = null;
    if (workbenchMode === 'show' && !transportRef.current.isPlaying && selected.kind !== 'slide-timing' && selected.itemRef) {
      browse.current(selected.itemRef);
    }
    runtime.resume({ liveSlideId: slidesRef.current.liveSlide?.id ?? null });
  }, [browse, runtime, selectedScheduleRef, slidesRef, transportRef, workbenchMode]);

  // ── Cleanup on unmount ──

  useEffect(() => {
    return () => { runtime.stop(); lastSignatureRef.current = null; };
  }, [runtime]);

  // ── Context value ──

  const value = useMemo<PlaybackSchedulesContextValue>(() => ({
    schedules,
    saveSchedule,
    deleteSchedule,
    syncSuspended,
    activeSyncKind,
    resumeSync,
  }), [schedules, saveSchedule, deleteSchedule, syncSuspended, activeSyncKind, resumeSync]);

  return (
    <PlaybackSchedulesContext.Provider value={value}>
      {children}
    </PlaybackSchedulesContext.Provider>
  );
}

// ─── Hook ──────────────────────────────────────────────────────────

export function usePlaybackSchedules(): PlaybackSchedulesContextValue {
  const ctx = useContext(PlaybackSchedulesContext);
  if (!ctx) throw new Error('usePlaybackSchedules must be used within PlaybackSchedulesProvider');
  return ctx;
}
