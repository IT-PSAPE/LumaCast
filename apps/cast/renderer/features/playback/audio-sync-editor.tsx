import { Link, MapPinPlus, Trash } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { ItemRef, Slide } from '@lumacast/composition';
import { createAudioSlideMarker, roundToMs, type AudioSlideMarker, type PlaybackSchedule } from '@lumacast/automation';
import { Button, DotsThree, DropdownMenu, Select, type MenuEntry } from '@lumacast/ui';
import { FieldInput } from '@renderer/components/form/field';
import { useAudio } from '../../contexts/playback/playback-context';
import { usePlaybackSchedules } from '../../contexts/playback-schedules-context';
import { useProjectContent } from '../../contexts/use-project-content';
import { formatPlaybackTime } from './format-playback-time';

// Audio sync records markers at the playhead into one stable schedule per
// audio asset (`audio:<assetId>`). The schedule borrows content — an optional
// bound lyric/presentation item whose slides the markers advance through — but
// the record itself is independent and starts before any binding.

export function buildAudioSyncScheduleId(assetId: Id): string {
  return `audio:${assetId}`;
}

/**
 * Assign unassigned markers by chronological position in the sorted list, so
 * each new record advances to the next slide instead of restarting at the
 * first one. Markers with an explicit `slideId` are never overwritten.
 * Callers must pass markers sorted by `timeMs`.
 */
export function assignUnassignedMarkers(
  markers: readonly AudioSlideMarker[],
  slideIds: readonly Id[],
): AudioSlideMarker[] {
  if (slideIds.length === 0) return markers.map((marker) => ({ ...marker }));
  return markers.map((marker, index) => {
    if (marker.slideId !== null) return marker;
    return { ...marker, slideId: slideIds[index % slideIds.length] };
  });
}

/**
 * Rebind all markers to a new item's slides by chronological position. Old
 * slide ids belong to the previous item and are never valid for the new one,
 * so every marker is reassigned (explicit bindings included).
 */
export function reassignMarkersForSlides(
  markers: readonly AudioSlideMarker[],
  slideIds: readonly Id[],
): AudioSlideMarker[] {
  if (slideIds.length === 0) return markers.map((marker) => ({ ...marker, slideId: null }));
  return markers.map((marker, index) => ({
    ...marker,
    slideId: slideIds[index % slideIds.length],
  }));
}

export interface AudioSyncDraft {
  enabled: boolean;
  itemRef: ItemRef | null;
  markers: AudioSlideMarker[];
}

/** Enabling requires a bound item, at least one marker, and every marker on a valid bound slide. */
export function canEnableAudioSync(draft: AudioSyncDraft, boundSlides: readonly Slide[]): boolean {
  if (!draft.itemRef) return false;
  if (draft.markers.length === 0) return false;
  if (boundSlides.length === 0) return false;
  const valid = new Set<Id>(boundSlides.map((slide) => slide.id));
  return draft.markers.every((marker) => marker.slideId !== null && valid.has(marker.slideId));
}

const EMPTY_DRAFT: AudioSyncDraft = { enabled: false, itemRef: null, markers: [] };

function buildSchedule(assetId: Id, draft: AudioSyncDraft): PlaybackSchedule {
  return {
    id: buildAudioSyncScheduleId(assetId),
    itemRef: draft.itemRef,
    enabled: draft.enabled,
    kind: 'audio-sync',
    audioAssetId: assetId,
    markers: draft.markers,
  };
}

function byMarkerTime(left: AudioSlideMarker, right: AudioSlideMarker): number {
  return left.timeMs - right.timeMs;
}

function toErrorMessage(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : 'Could not save audio sync.';
  if (message.includes('No handler registered') && message.includes('PlaybackSchedule')) {
    return 'Restart LumaCast to finish updating audio sync. This change has not been saved.';
  }
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

function draftSignature(draft: AudioSyncDraft): string {
  return JSON.stringify(draft);
}

export interface AudioSyncCandidateItem {
  itemRef: ItemRef;
  title: string;
}

export interface AudioSyncController {
  assetId: Id | null;
  enabled: boolean;
  itemRef: ItemRef | null;
  markers: AudioSlideMarker[];
  error: string | null;
  syncSuspended: boolean;
  candidateItems: AudioSyncCandidateItem[];
  boundSlides: Slide[];
  hasSavedSchedule: boolean;
  record: () => void;
  setEnabled: (next: boolean) => void;
  setItemRef: (ref: ItemRef | null) => void;
  setMarkerSlide: (markerId: Id, slideId: Id) => void;
  setMarkerTime: (markerId: Id, seconds: number) => void;
  removeMarker: (markerId: Id) => void;
  seekToMarker: (timeMs: number) => void;
  removeSchedule: () => void;
  resumeSync: () => void;
}

export function useAudioSync(): AudioSyncController {
  const { currentAudioAsset, getCurrentTime, seekTo: seekAudio } = useAudio();
  const { schedules, saveSchedule, deleteSchedule, syncSuspended, resumeSync } = usePlaybackSchedules();
  const { lyrics, presentations, slidesForItemRef } = useProjectContent();

  const assetId = currentAudioAsset?.id ?? null;
  const assetIdRef = useRef<Id | null>(assetId);
  assetIdRef.current = assetId;
  const [draft, setDraft] = useState<AudioSyncDraft>(EMPTY_DRAFT);
  // Synchronous mirror of the draft: every mutation commits through this ref
  // first, so two records before a rerender both apply instead of the second
  // one clobbering the first via a stale `draft` closure.
  const draftRef = useRef<AudioSyncDraft>(draft);
  const [error, setError] = useState<string | null>(null);
  // Which asset a visible error belongs to; switching assets clears errors
  // queued for the previous asset.
  const errorAssetRef = useRef<Id | null>(null);
  const [loadedForAssetId, setLoadedForAssetId] = useState<Id | null>(null);
  // In-flight saves. While > 0 the draft is ahead of the snapshot and must
  // not be overwritten by external (undo/redo/snapshot) updates.
  const pendingSavesRef = useRef(0);
  // Serializes rapid saves: each mutation enqueues one write of the snapshot
  // it captured at commit time, so interleaved records never drop markers.
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());

  const readPersistedDraft = useCallback((forAssetId: Id): AudioSyncDraft => {
    const id = buildAudioSyncScheduleId(forAssetId);
    const existing = schedules.find((schedule) => schedule.id === id && schedule.kind === 'audio-sync');
    if (existing && existing.kind === 'audio-sync') {
      return {
        enabled: existing.enabled,
        itemRef: existing.itemRef,
        markers: existing.markers.map((marker) => ({ ...marker })),
      };
    }
    return { enabled: false, itemRef: null, markers: [] };
  }, [schedules]);

  // Load on asset switch, then follow external undo/redo/snapshot changes
  // only while no saves are pending. Saves capture their target asset id at
  // commit time, so a queued write for the old asset can never land on the
  // newly loaded draft.
  useEffect(() => {
    if (!assetId) {
      draftRef.current = EMPTY_DRAFT;
      setDraft(EMPTY_DRAFT);
      setLoadedForAssetId(null);
      errorAssetRef.current = null;
      setError(null);
      return;
    }
    if (loadedForAssetId !== assetId) {
      const next = readPersistedDraft(assetId);
      draftRef.current = next;
      setDraft(next);
      setLoadedForAssetId(assetId);
      if (errorAssetRef.current !== null && errorAssetRef.current !== assetId) {
        errorAssetRef.current = null;
        setError(null);
      }
      return;
    }
    if (pendingSavesRef.current > 0 || errorAssetRef.current === assetId) return;
    const next = readPersistedDraft(assetId);
    if (draftSignature(draftRef.current) !== draftSignature(next)) {
      draftRef.current = next;
      setDraft(next);
    }
    if (errorAssetRef.current !== null && errorAssetRef.current !== assetId) {
      errorAssetRef.current = null;
      setError(null);
    }
  }, [assetId, loadedForAssetId, readPersistedDraft]);

  const enqueueSave = useCallback((target: Id, schedule: PlaybackSchedule) => {
    pendingSavesRef.current += 1;
    saveChainRef.current = saveChainRef.current
      .then(async () => {
        await saveSchedule(schedule);
        pendingSavesRef.current -= 1;
        if (assetIdRef.current === target) {
          errorAssetRef.current = null;
          setError(null);
        }
      })
      .catch((cause: unknown) => {
        pendingSavesRef.current -= 1;
        if (assetIdRef.current === target) {
          errorAssetRef.current = target;
          setError(toErrorMessage(cause));
        }
      });
  }, [saveSchedule]);

  // Single commit path: derive the next draft from the synchronous ref,
  // publish it immediately, and persist the captured snapshot under the
  // asset that owned it at commit time.
  const commit = useCallback((updater: (prev: AudioSyncDraft) => AudioSyncDraft) => {
    const target = assetIdRef.current;
    if (!target || loadedForAssetId !== target) return;
    const next = updater(draftRef.current);
    if (next === draftRef.current) {
      if (errorAssetRef.current === target) enqueueSave(target, buildSchedule(target, next));
      return;
    }
    draftRef.current = next;
    setDraft(next);
    enqueueSave(target, buildSchedule(target, next));
  }, [enqueueSave, loadedForAssetId]);

  const record = useCallback(() => {
    if (!assetIdRef.current) return;
    const recorded = createAudioSlideMarker(roundToMs(getCurrentTime()));
    commit((prev) => {
      if (prev.markers.some((marker) => marker.timeMs === recorded.timeMs)) return prev;
      const merged = [...prev.markers, recorded].sort(byMarkerTime);
      let markers = merged;
      if (prev.itemRef) {
        const slides = slidesForItemRef(prev.itemRef);
        if (slides.length > 0) {
          markers = assignUnassignedMarkers(merged, slides.map((slide) => slide.id));
        }
      }
      return { ...prev, markers };
    });
  }, [commit, getCurrentTime, slidesForItemRef]);

  const setEnabled = useCallback((next: boolean) => {
    if (!assetIdRef.current) return;
    if (!next) {
      commit((prev) => ({ ...prev, enabled: false }));
      return;
    }
    const prev = draftRef.current;
    const slides = prev.itemRef ? slidesForItemRef(prev.itemRef) : [];
    if (!canEnableAudioSync(prev, slides)) {
      errorAssetRef.current = assetIdRef.current;
      setError('Attach slides and give every marker a slide before syncing.');
      return;
    }
    commit((previous) => ({ ...previous, enabled: true }));
  }, [commit, slidesForItemRef]);

  const setItemRef = useCallback((next: ItemRef | null) => {
    if (!assetIdRef.current) return;
    if (!next) {
      // The repository rejects enabled unbound schedules, so unbinding
      // always disables.
      commit((prev) => ({ ...prev, itemRef: null, enabled: false }));
      return;
    }
    const slides = slidesForItemRef(next);
    const slideIds = slides.map((slide) => slide.id);
    commit((prev) => {
      if (prev.itemRef?.id === next.id && prev.itemRef.type === next.type) return prev;
      const ordered = [...prev.markers].sort(byMarkerTime);
      const markers = reassignMarkersForSlides(ordered, slideIds);
      const keepEnabled = prev.enabled && slideIds.length > 0 && markers.every((marker) => marker.slideId !== null);
      return { ...prev, itemRef: next, markers, enabled: keepEnabled };
    });
  }, [commit, slidesForItemRef]);

  const setMarkerTime = useCallback((markerId: Id, seconds: number) => {
    if (!Number.isFinite(seconds) || seconds < 0) return;
    const timeMs = roundToMs(seconds);
    if (draftRef.current.markers.some((marker) => marker.id !== markerId && marker.timeMs === timeMs)) {
      errorAssetRef.current = assetIdRef.current;
      setError('A marker already exists at this time.');
      return;
    }
    commit((prev) => ({
      ...prev,
      markers: prev.markers
        .map((marker) => (marker.id === markerId ? { ...marker, timeMs } : marker))
        .sort(byMarkerTime),
    }));
  }, [commit]);

  const setMarkerSlide = useCallback((markerId: Id, slideId: Id) => {
    commit((prev) => ({
      ...prev,
      markers: prev.markers.map((marker) => (marker.id === markerId ? { ...marker, slideId } : marker)),
    }));
  }, [commit]);

  const removeMarker = useCallback((markerId: Id) => {
    commit((prev) => {
      const markers = prev.markers.filter((marker) => marker.id !== markerId);
      return { ...prev, markers, enabled: prev.enabled && markers.length > 0 };
    });
  }, [commit]);

  const seekToMarker = useCallback((timeMs: number) => {
    seekAudio(timeMs / 1000);
  }, [seekAudio]);

  const removeSchedule = useCallback(() => {
    const target = assetIdRef.current;
    if (!target) return;
    const id = buildAudioSyncScheduleId(target);
    draftRef.current = EMPTY_DRAFT;
    setDraft(EMPTY_DRAFT);
    pendingSavesRef.current += 1;
    saveChainRef.current = saveChainRef.current
      .then(async () => {
        await deleteSchedule(id);
        pendingSavesRef.current -= 1;
        if (assetIdRef.current === target) {
          errorAssetRef.current = null;
          setError(null);
        }
      })
      .catch((cause: unknown) => {
        pendingSavesRef.current -= 1;
        if (assetIdRef.current === target) {
          errorAssetRef.current = target;
          setError(toErrorMessage(cause));
        }
      });
  }, [deleteSchedule]);

  const candidateItems = useMemo<AudioSyncCandidateItem[]>(() => [
    ...lyrics.map((lyric) => ({ itemRef: { type: 'lyric' as const, id: lyric.id }, title: lyric.title })),
    ...presentations.map((presentation) => ({ itemRef: { type: 'presentation' as const, id: presentation.id }, title: presentation.title })),
  ], [lyrics, presentations]);

  const boundSlides = useMemo(() => (draft.itemRef ? slidesForItemRef(draft.itemRef) : []), [draft.itemRef, slidesForItemRef]);

  // Persisted truth only: the draft is ahead while saves are queued, so
  // deriving this from the draft would make a failed save still look saved.
  const hasSavedSchedule = useMemo(() => {
    if (!assetId) return false;
    return schedules.some((schedule) => schedule.id === buildAudioSyncScheduleId(assetId) && schedule.kind === 'audio-sync');
  }, [assetId, schedules]);

  return useMemo(() => ({
    assetId: loadedForAssetId === assetId ? assetId : null,
    enabled: draft.enabled,
    itemRef: draft.itemRef,
    markers: draft.markers,
    error,
    syncSuspended,
    candidateItems,
    boundSlides,
    hasSavedSchedule,
    record,
    setEnabled,
    setItemRef,
    setMarkerSlide,
    setMarkerTime,
    removeMarker,
    seekToMarker,
    removeSchedule,
    resumeSync,
  }), [
    assetId,
    loadedForAssetId,
    boundSlides,
    candidateItems,
    draft.enabled,
    draft.itemRef,
    draft.markers,
    error,
    hasSavedSchedule,
    record,
    removeMarker,
    removeSchedule,
    resumeSync,
    seekToMarker,
    setEnabled,
    setItemRef,
    setMarkerSlide,
    setMarkerTime,
    syncSuspended,
  ]);
}

/** What the Sync button shows and does. */
export type SyncButtonState = 'unavailable' | 'ready' | 'synced' | 'out-of-sync';

/**
 * Unavailable until slides are attached and every marker has a slide. Synced
 * while markers turn the slides; out of sync once a manual take or clear has
 * suspended that.
 */
export function syncButtonState(controller: AudioSyncController): SyncButtonState {
  if (!controller.assetId) return 'unavailable';
  if (controller.enabled) return controller.syncSuspended ? 'out-of-sync' : 'synced';
  const draft = { enabled: controller.enabled, itemRef: controller.itemRef, markers: controller.markers };
  return canEnableAudioSync(draft, controller.boundSlides) ? 'ready' : 'unavailable';
}

const SYNC_TITLES: Record<SyncButtonState, string> = {
  unavailable: 'Attach slides in More, then give every marker a slide',
  ready: 'Turn the slides with the markers',
  synced: 'Slides follow the markers. Press to stop',
  'out-of-sync': 'A slide was taken by hand. Press to follow the markers again',
};

/** One labelled button: Sync, Synced (on), or Sync in primary when out of sync. */
export function SyncButton({ controller }: { controller: AudioSyncController }) {
  const state = syncButtonState(controller);
  function handleClick() {
    if (state === 'ready') controller.setEnabled(true);
    else if (state === 'synced') controller.setEnabled(false);
    else if (state === 'out-of-sync') controller.resumeSync();
  }
  return (
    <Button
      size="md"
      variant={state === 'out-of-sync' ? 'primary' : 'default'}
      pressed={state === 'synced'}
      disabled={state === 'unavailable'}
      title={SYNC_TITLES[state]}
      onClick={handleClick}
    >
      <Link />
      {state === 'synced' ? 'Synced' : 'Sync'}
    </Button>
  );
}

/** Add marker at the playhead (also M). */
export function AddMarkerButton({ controller, disabled }: { controller: AudioSyncController; disabled: boolean }) {
  return (
    <Button.Icon size="md" label="Add marker" title="Add marker (M)" disabled={disabled || !controller.assetId} onClick={controller.record}>
      <MapPinPlus />
    </Button.Icon>
  );
}

function sameItem(left: ItemRef | null, right: ItemRef): boolean {
  return left !== null && left.type === right.type && left.id === right.id;
}

/**
 * More: "Sync slides with" (lyrics and presentations by title, the attached
 * one checked, then Detach) and Delete markers. Detach unbinds and turns sync
 * off but keeps the markers; Delete markers removes every marker and the
 * attachment for this clip.
 */
export function syncMenuEntries(controller: AudioSyncController): MenuEntry[] {
  const choices = (type: ItemRef['type'], heading: string): MenuEntry[] => {
    const items = controller.candidateItems.filter((candidate) => candidate.itemRef.type === type);
    if (items.length === 0) return [];
    return [
      { heading },
      ...items.map((candidate) => ({
        id: `${candidate.itemRef.type}:${candidate.itemRef.id}`,
        label: candidate.title,
        checked: sameItem(controller.itemRef, candidate.itemRef),
        onSelect: () => controller.setItemRef(candidate.itemRef),
      })),
    ];
  };
  const items = [...choices('lyric', 'Lyrics'), ...choices('presentation', 'Presentations')];
  return [
    {
      id: 'sync-with',
      label: 'Sync slides with',
      children: [
        ...items,
        ...(items.length > 0 ? [{ separator: true as const }] : []),
        { id: 'detach', label: 'Detach', disabled: !controller.itemRef, onSelect: () => controller.setItemRef(null) },
      ],
    },
    { separator: true },
    { id: 'delete-markers', label: 'Delete markers', danger: true, disabled: !controller.hasSavedSchedule, onSelect: controller.removeSchedule },
  ];
}

export function SyncMoreMenu({ controller, disabled }: { controller: AudioSyncController; disabled: boolean }) {
  const unavailable = disabled || !controller.assetId;
  return (
    <DropdownMenu
      align="end"
      disabled={unavailable}
      trigger={<Button.Icon size="md" label="More" disabled={unavailable}><DotsThree /></Button.Icon>}
      entries={syncMenuEntries(controller)}
    />
  );
}

interface MarkerRowProps {
  marker: AudioSlideMarker;
  index: number;
  controller: AudioSyncController;
}

/** The marker popover: its number, time in seconds, timecode, slide, and Remove. Clicking the marker already seeks. */
export function MarkerRow({ marker, index, controller }: MarkerRowProps) {
  const seconds = marker.timeMs / 1000;
  const hasSlides = Boolean(controller.itemRef) && controller.boundSlides.length > 0;
  // Raw editable text: while typing the input shows exactly what the user
  // typed, so clearing the field or typing a decimal never snaps back to a
  // formatted zero mid-keystroke. Commits happen for valid values only.
  const [raw, setRaw] = useState<string | null>(null);

  useEffect(() => {
    setRaw(null);
  }, [marker.id, marker.timeMs]);

  const display = raw ?? String(Number(seconds.toFixed(2)));

  function handleChange(next: string) {
    setRaw(next);
    if (next.trim() === '') return;
    const parsed = Number(next);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    controller.setMarkerTime(marker.id, parsed);
  }

  function handleBlur() {
    if (raw === null) return;
    // The valid prefix (if any) already committed via onChange; resync to
    // the formatted persisted value, discarding empty/invalid text.
    setRaw(null);
  }

  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <span className="w-4 shrink-0 text-right text-caption tabular-nums text-tertiary">{index + 1}</span>
      <FieldInput
        type="number"
        min={0}
        step={0.01}
        value={display}
        onChange={handleChange}
        onBlur={handleBlur}
        onKeyDown={(event) => {
          if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
          if (event.key === 'Escape') setRaw(null);
        }}
        className="w-20"
        ariaLabel={`Marker ${index + 1} time in seconds`}
      />
      <span className="shrink-0 text-caption tabular-nums text-tertiary">{formatPlaybackTime(seconds)}</span>
      <Select<Id | null>
        aria-label={`Marker ${index + 1} slide`}
        size="sm"
        value={marker.slideId}
        placeholder="Unassigned"
        disabled={!hasSlides}
        onValueChange={(slideId) => { if (slideId) controller.setMarkerSlide(marker.id, slideId); }}
        className="min-w-0 flex-1"
      >
        {controller.boundSlides.map((slide, slideIndex) => (
          <Select.Option key={slide.id} value={slide.id}>{`Slide ${slideIndex + 1}`}</Select.Option>
        ))}
      </Select>
      <Button.Icon size="md" variant="danger" label="Remove marker" onClick={() => controller.removeMarker(marker.id)}>
        <Trash />
      </Button.Icon>
    </div>
  );
}
