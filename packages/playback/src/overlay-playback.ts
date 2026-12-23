export type OverlayPlaybackMode = 'single' | 'multiple';
export type OverlayPlaybackState = 'entering' | 'live' | 'exiting';

/** The overlay animation fields needed by the playback state machine. */
export interface OverlayAnimationInput {
  kind: 'none' | 'dissolve' | 'fade' | 'pulse';
  durationMs: number;
  autoClearDurationMs?: number | null;
}

/** How long an overlay may wait for its pictures. It then starts without them. */
export const MAX_OVERLAY_WAIT_MS = 1500;

/** Structural overlay input so consumers do not need the composition package. */
export interface OverlayPlaybackInput {
  id: string;
  animation: OverlayAnimationInput;
}

export interface ActiveOverlayEntry {
  overlayId: string;
  state: OverlayPlaybackState;
  /** While this is still ahead, the overlay is `entering` but waits for its pictures, and nothing of it shows. */
  startedAt: number;
  exitStartedAt: number | null;
  exitStartOpacity: number;
  stackOrder: number;
  autoClearAt: number | null;
}

export interface OverlayRenderLayer<TOverlay extends OverlayPlaybackInput = OverlayPlaybackInput> {
  overlayId: string;
  overlay: TOverlay;
  opacityMultiplier: number;
  state: OverlayPlaybackState;
  startedAt: number;
  remainingAutoClearMs: number | null;
  stackOrder: number;
}

export function normalizeOverlayAnimation(animation: OverlayAnimationInput): Required<OverlayAnimationInput> {
  const kind = animation.kind === 'fade' || animation.kind === 'pulse'
    ? 'dissolve'
    : animation.kind;
  const durationMs = Math.max(0, Number.isFinite(animation.durationMs) ? animation.durationMs : 0);
  const autoClearDurationMs = animation.autoClearDurationMs == null
    ? null
    : Math.max(0, Number.isFinite(animation.autoClearDurationMs) ? animation.autoClearDurationMs : 0);

  return {
    kind,
    durationMs,
    autoClearDurationMs,
  };
}

/** `startAt` is later than `now` for an overlay that waits for its pictures. What it replaces stays until it starts. */
export function activateOverlayPlayback<TOverlay extends OverlayPlaybackInput>(
  entries: ActiveOverlayEntry[],
  overlaysById: ReadonlyMap<string, TOverlay>,
  overlayId: string,
  mode: OverlayPlaybackMode,
  now: number,
  startAt: number = now,
): ActiveOverlayEntry[] {
  const overlay = overlaysById.get(overlayId);
  if (!overlay) return entries;

  const waits = startAt > now;
  // One that was leaving waits as a new overlay, above what it is about to replace.
  const currentEntries = waits
    ? entries.filter((entry) => entry.overlayId !== overlayId || entry.state !== 'exiting')
    : entries;
  const nextEntries = mode === 'single'
    ? currentEntries.map((entry) => {
      if (entry.overlayId === overlayId) return refreshActiveOverlayEntry(entry, overlay, now, waits);
      return waits && !isWaitingToStart(entry, now) ? entry : beginOverlayExit(entry, overlaysById, now);
    }).filter(isActiveOverlayEntry)
    : currentEntries.slice();

  const existingIndex = nextEntries.findIndex((entry) => entry.overlayId === overlayId);
  if (existingIndex >= 0) {
    nextEntries[existingIndex] = refreshActiveOverlayEntry(nextEntries[existingIndex], overlay, now, waits);
    return nextEntries;
  }

  nextEntries.push(createActiveOverlayEntry(overlay, startAt, getNextStackOrder(nextEntries), now));
  return nextEntries;
}

/** Starts an overlay that waited for its pictures. In single mode, collapse afterwards to end what it replaces. */
export function startWaitingOverlay<TOverlay extends OverlayPlaybackInput>(
  entries: ActiveOverlayEntry[],
  overlaysById: ReadonlyMap<string, TOverlay>,
  overlayId: string,
  now: number,
): ActiveOverlayEntry[] {
  const overlay = overlaysById.get(overlayId);
  if (!overlay) return entries;
  return entries.map((entry) => (entry.overlayId === overlayId && isWaitingToStart(entry, now)
    ? createActiveOverlayEntry(overlay, now, entry.stackOrder)
    : entry));
}

export function isWaitingToStart(entry: ActiveOverlayEntry, now: number): boolean {
  return entry.state === 'entering' && entry.startedAt > now;
}

export function clearOverlayPlayback<TOverlay extends OverlayPlaybackInput>(
  entries: ActiveOverlayEntry[],
  overlaysById: ReadonlyMap<string, TOverlay>,
  overlayId: string,
  now: number,
): ActiveOverlayEntry[] {
  return entries
    .map((entry) => (entry.overlayId === overlayId ? beginOverlayExit(entry, overlaysById, now) : entry))
    .filter(isActiveOverlayEntry);
}

export function clearAllOverlayPlayback<TOverlay extends OverlayPlaybackInput>(
  entries: ActiveOverlayEntry[],
  overlaysById: ReadonlyMap<string, TOverlay>,
  now: number,
): ActiveOverlayEntry[] {
  return entries
    .map((entry) => beginOverlayExit(entry, overlaysById, now))
    .filter(isActiveOverlayEntry);
}

/** Keeps the newest overlay that has started. One that still waits ends the others once it starts. */
export function collapseOverlayPlaybackToSingle<TOverlay extends OverlayPlaybackInput>(
  entries: ActiveOverlayEntry[],
  overlaysById: ReadonlyMap<string, TOverlay>,
  now: number,
): ActiveOverlayEntry[] {
  const liveEntries = entries.filter((entry) => entry.state !== 'exiting' && !isWaitingToStart(entry, now));
  if (liveEntries.length <= 1) return entries;

  const retainedEntry = liveEntries.reduce((latest, entry) => {
    return entry.stackOrder > latest.stackOrder ? entry : latest;
  }, liveEntries[0]);

  return entries
    .map((entry) => (entry.overlayId === retainedEntry.overlayId || isWaitingToStart(entry, now)
      ? entry
      : beginOverlayExit(entry, overlaysById, now)))
    .filter(isActiveOverlayEntry);
}

export function advanceOverlayPlayback<TOverlay extends OverlayPlaybackInput>(
  entries: ActiveOverlayEntry[],
  overlaysById: ReadonlyMap<string, TOverlay>,
  now: number,
): ActiveOverlayEntry[] {
  return entries.flatMap((entry) => {
    const overlay = overlaysById.get(entry.overlayId);
    if (!overlay) return [];

    if (isWaitingToStart(entry, now)) return [entry];

    const animation = normalizeOverlayAnimation(overlay.animation);
    if (entry.state === 'entering') {
      if (animation.autoClearDurationMs !== null && entry.autoClearAt !== null && entry.autoClearAt <= now) {
        return beginOverlayExit(entry, overlaysById, now) ? [beginOverlayExit(entry, overlaysById, now) as ActiveOverlayEntry] : [];
      }
      if (animation.kind === 'none' || animation.durationMs === 0 || now - entry.startedAt >= animation.durationMs) {
        return [{
          ...entry,
          state: 'live',
          exitStartedAt: null,
          exitStartOpacity: 1,
        }];
      }
      return [entry];
    }

    if (entry.state === 'live') {
      if (animation.autoClearDurationMs !== null && entry.autoClearAt !== null && entry.autoClearAt <= now) {
        return beginOverlayExit(entry, overlaysById, now) ? [beginOverlayExit(entry, overlaysById, now) as ActiveOverlayEntry] : [];
      }
      return [entry];
    }

    if (animation.kind === 'none' || animation.durationMs === 0 || entry.exitStartedAt === null) {
      return [];
    }
    if (now - entry.exitStartedAt >= animation.durationMs) {
      return [];
    }
    return [entry];
  });
}

export function getOverlayRenderLayers<TOverlay extends OverlayPlaybackInput>(
  entries: ActiveOverlayEntry[],
  overlaysById: ReadonlyMap<string, TOverlay>,
  now: number,
): OverlayRenderLayer<TOverlay>[] {
  return entries
    .map((entry) => {
      const overlay = overlaysById.get(entry.overlayId);
      if (!overlay) return null;

      return {
        overlayId: overlay.id,
        overlay,
        opacityMultiplier: resolveOverlayOpacity(entry, overlay, now),
        state: entry.state,
        startedAt: entry.startedAt,
        remainingAutoClearMs: resolveRemainingAutoClearMs(entry, overlay, now),
        stackOrder: entry.stackOrder,
      };
    })
    .filter(isOverlayRenderLayer)
    .sort((left, right) => left.stackOrder - right.stackOrder);
}

export function getNextOverlayPlaybackDelay<TOverlay extends OverlayPlaybackInput>(
  entries: ActiveOverlayEntry[],
  overlaysById: ReadonlyMap<string, TOverlay>,
  now: number,
): number | null {
  let nextDelay: number | null = null;

  for (const entry of entries) {
    const overlay = overlaysById.get(entry.overlayId);
    if (!overlay) continue;

    if (isWaitingToStart(entry, now)) {
      nextDelay = Math.min(nextDelay ?? Infinity, entry.startedAt - now);
      continue;
    }

    const animation = normalizeOverlayAnimation(overlay.animation);
    if (entry.state === 'entering') {
      // Without an animation it only gets here after a wait, and goes live with the next step.
      nextDelay = nextDelay == null ? 33 : Math.min(nextDelay, 33);
      if (entry.autoClearAt !== null) {
        const autoClearDelay = Math.max(0, entry.autoClearAt - now);
        nextDelay = nextDelay == null ? autoClearDelay : Math.min(nextDelay, autoClearDelay);
      }
      continue;
    }

    if (entry.state === 'exiting') {
      if (animation.kind !== 'none' && animation.durationMs > 0 && entry.exitStartedAt !== null) {
        nextDelay = nextDelay == null ? 33 : Math.min(nextDelay, 33);
      }
      continue;
    }

    if (entry.autoClearAt !== null) {
      const autoClearDelay = Math.max(0, entry.autoClearAt - now);
      nextDelay = nextDelay == null ? autoClearDelay : Math.min(nextDelay, autoClearDelay);
    }
  }

  return nextDelay;
}

function createActiveOverlayEntry(overlay: OverlayPlaybackInput, startAt: number, stackOrder: number, now: number = startAt): ActiveOverlayEntry {
  const animation = normalizeOverlayAnimation(overlay.animation);
  const isInstant = animation.kind === 'none' || animation.durationMs === 0;
  return {
    overlayId: overlay.id,
    state: isInstant && startAt <= now ? 'live' : 'entering',
    startedAt: startAt,
    exitStartedAt: null,
    exitStartOpacity: 1,
    stackOrder,
    autoClearAt: animation.autoClearDurationMs === null ? null : startAt + animation.autoClearDurationMs,
  };
}

function refreshActiveOverlayEntry(entry: ActiveOverlayEntry, overlay: OverlayPlaybackInput, now: number, waits: boolean): ActiveOverlayEntry {
  const animation = normalizeOverlayAnimation(overlay.animation);
  const isWaiting = isWaitingToStart(entry, now);
  // Taking it again does not make it wait longer.
  if (isWaiting && waits) return entry;
  if (isWaiting || entry.state === 'exiting') {
    return createActiveOverlayEntry(overlay, now, entry.stackOrder);
  }

  return {
    ...entry,
    autoClearAt: animation.autoClearDurationMs === null ? null : now + animation.autoClearDurationMs,
  };
}

function beginOverlayExit(
  entry: ActiveOverlayEntry,
  overlaysById: ReadonlyMap<string, OverlayPlaybackInput>,
  now: number,
): ActiveOverlayEntry | null {
  const overlay = overlaysById.get(entry.overlayId);
  if (!overlay || isWaitingToStart(entry, now)) return null;

  const animation = normalizeOverlayAnimation(overlay.animation);
  if (animation.kind === 'none' || animation.durationMs === 0) {
    return null;
  }

  if (entry.state === 'exiting') return entry;

  return {
    ...entry,
    state: 'exiting',
    exitStartedAt: now,
    exitStartOpacity: resolveOverlayOpacity(entry, overlay, now),
    autoClearAt: null,
  };
}

function resolveOverlayOpacity(entry: ActiveOverlayEntry, overlay: OverlayPlaybackInput, now: number): number {
  if (isWaitingToStart(entry, now)) return 0;
  const animation = normalizeOverlayAnimation(overlay.animation);
  if (animation.kind === 'none' || animation.durationMs === 0) {
    return entry.state === 'exiting' ? 0 : 1;
  }

  if (entry.state === 'entering') {
    return clampOpacity((now - entry.startedAt) / animation.durationMs);
  }

  if (entry.state === 'exiting' && entry.exitStartedAt !== null) {
    const progress = clampOpacity((now - entry.exitStartedAt) / animation.durationMs);
    return clampOpacity(entry.exitStartOpacity * (1 - progress));
  }

  return 1;
}

function resolveRemainingAutoClearMs(entry: ActiveOverlayEntry, overlay: OverlayPlaybackInput, now: number): number | null {
  const animation = normalizeOverlayAnimation(overlay.animation);
  if (animation.autoClearDurationMs === null || entry.autoClearAt === null) return null;
  if (entry.state === 'exiting') return null;
  return Math.max(0, entry.autoClearAt - now);
}

function clampOpacity(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function getNextStackOrder(entries: ActiveOverlayEntry[]): number {
  return entries.reduce((highest, entry) => Math.max(highest, entry.stackOrder), -1) + 1;
}

function isActiveOverlayEntry(entry: ActiveOverlayEntry | null): entry is ActiveOverlayEntry {
  return entry !== null;
}

function isOverlayRenderLayer<TOverlay extends OverlayPlaybackInput>(
  layer: OverlayRenderLayer<TOverlay> | null,
): layer is OverlayRenderLayer<TOverlay> {
  return layer !== null;
}
