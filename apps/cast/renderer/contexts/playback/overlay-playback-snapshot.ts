import type { Id } from '@lumacast/kernel';
import type { Overlay } from '@lumacast/composition';
import {
  getOverlayRenderLayers,
  type ActiveOverlayEntry,
  type OverlayRenderLayer,
} from '@lumacast/playback';

export interface OverlayPlaybackSnapshot {
  entries: ActiveOverlayEntry[];
  membershipEntries: ActiveOverlayMembershipEntry[];
  renderLayers: OverlayRenderLayer<Overlay>[];
}

export interface ActiveOverlayMembershipEntry {
  overlayId: Id;
  startedAt: number;
  stackOrder: number;
}

export function overlayEntriesEqual(left: ActiveOverlayEntry[], right: ActiveOverlayEntry[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((entry, index) => {
    const other = right[index];
    return Boolean(other)
      && entry.overlayId === other.overlayId
      && entry.state === other.state
      && entry.startedAt === other.startedAt
      && entry.exitStartedAt === other.exitStartedAt
      && entry.exitStartOpacity === other.exitStartOpacity
      && entry.stackOrder === other.stackOrder
      && entry.autoClearAt === other.autoClearAt;
  });
}

export function overlayMembershipEntriesEqual(left: ActiveOverlayMembershipEntry[], right: ActiveOverlayMembershipEntry[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((entry, index) => {
    const other = right[index];
    return Boolean(other)
      && entry.overlayId === other.overlayId
      && entry.startedAt === other.startedAt
      && entry.stackOrder === other.stackOrder;
  });
}

export function overlayRenderLayersEqual(
  left: OverlayRenderLayer<Overlay>[],
  right: OverlayRenderLayer<Overlay>[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((layer, index) => {
    const other = right[index];
    return Boolean(other)
      && layer.overlayId === other.overlayId
      && layer.overlay === other.overlay
      && layer.opacityMultiplier === other.opacityMultiplier
      && layer.state === other.state
      && layer.startedAt === other.startedAt
      && layer.remainingAutoClearMs === other.remainingAutoClearMs
      && layer.stackOrder === other.stackOrder;
  });
}

export function overlayPlaybackSnapshotsEqual(left: OverlayPlaybackSnapshot, right: OverlayPlaybackSnapshot): boolean {
  return overlayEntriesEqual(left.entries, right.entries)
    && overlayMembershipEntriesEqual(left.membershipEntries, right.membershipEntries)
    && overlayRenderLayersEqual(left.renderLayers, right.renderLayers);
}

export function buildOverlayPlaybackSnapshot(
  previous: OverlayPlaybackSnapshot,
  entries: ActiveOverlayEntry[],
  overlaysById: ReadonlyMap<Id, Overlay>,
  now: number,
): OverlayPlaybackSnapshot {
  const membershipEntries = entries.map((entry) => ({
    overlayId: entry.overlayId,
    startedAt: entry.startedAt,
    stackOrder: entry.stackOrder,
  }));
  const renderLayers = getOverlayRenderLayers(entries, overlaysById, now);
  const nextSnapshot: OverlayPlaybackSnapshot = {
    entries: overlayEntriesEqual(previous.entries, entries) ? previous.entries : entries,
    membershipEntries: overlayMembershipEntriesEqual(previous.membershipEntries, membershipEntries)
      ? previous.membershipEntries
      : membershipEntries,
    renderLayers: overlayRenderLayersEqual(previous.renderLayers, renderLayers) ? previous.renderLayers : renderLayers,
  };
  return overlayPlaybackSnapshotsEqual(previous, nextSnapshot) ? previous : nextSnapshot;
}
