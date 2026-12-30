import { buildOverlayPlaybackSnapshot, type OverlayPlaybackSnapshot } from './overlay-playback-snapshot';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import type { MediaAsset, Overlay } from '@lumacast/composition';
import { activateOverlayPlayback, advanceOverlayPlayback, clearAllOverlayPlayback, clearOverlayPlayback, collapseOverlayPlaybackToSingle, getNextOverlayPlaybackDelay, isWaitingToStart, MAX_OVERLAY_WAIT_MS, resolveLayerClearPlan, resolveMediaLayerTarget, startWaitingOverlay, type OverlayPlaybackMode, type PresentationLayerKey } from '@lumacast/playback';
import { areImagesSettled, whenImagesSettle } from '@lumacast/canvas';
import type { ActiveOverlayLayer, ActiveOverlayPlayback, LayersValue, PresentationLayerActionsValue, PresentationMediaLayerValue, PresentationOverlayLayerValue } from './playback-types';
import type { ObservabilityPort } from '../observability-port';
import type { SessionLiveState } from '@lumacast/protocol';
import { followsHost, useFollowsHost } from '../session/session-store';
import { overlayImageSources } from '../../utils/media-residency';

/** Whether a fade has more to draw. A client never moves an overlay to its next state itself. */
const isFading = ({ state, opacityMultiplier }: OverlayPlaybackSnapshot['renderLayers'][number]): boolean => (
  (state === 'entering' && opacityMultiplier < 1) || (state === 'exiting' && opacityMultiplier > 0)
);

type LayerLiveState = Pick<SessionLiveState, 'contentVisible' | 'mediaAssetId' | 'overlayMode' | 'overlays'>;

export interface LayerPlaybackInputs {
  setStatusText: (text: string) => void;
  record: ObservabilityPort['record'];
  currentOutputItemRef: unknown;
  outputArmVersion: number;
  clearOutputItem: () => void;
  mediaAssetsById: ReadonlyMap<Id, MediaAsset>;
  overlaysById: ReadonlyMap<Id, Overlay>;
}

/** Presentation layers: media/video layer assets, overlays, content-layer visibility. */
export function useLayerPlayback({ setStatusText, record, currentOutputItemRef, outputArmVersion, clearOutputItem, mediaAssetsById, overlaysById }: LayerPlaybackInputs) {
  // A session client shows the host's layers. Nothing here may change them by itself.
  const follows = useFollowsHost();
  const [mediaLayerAssetId, setMediaLayerAssetId] = useState<Id | null>(null);
  const [videoLayerAssetId, setVideoLayerAssetId] = useState<Id | null>(null);
  const [contentLayerVisible, setContentLayerVisible] = useState(true);
  const [overlayMode, setOverlayModeState] = useState<OverlayPlaybackMode>('single');
  const [overlayPlayback, setOverlayPlayback] = useState<OverlayPlaybackSnapshot>({
    entries: [],
    membershipEntries: [],
    renderLayers: [],
  });
  const overlayEntriesRef = useRef(overlayPlayback.entries);
  overlayEntriesRef.current = overlayPlayback.entries;
  const overlayMembershipEntries = overlayPlayback.membershipEntries;
  const activeOverlayLayers = overlayPlayback.renderLayers;

  useEffect(() => {
    // Read, not a dependency: taking over must not reveal content the host had hidden.
    if (!currentOutputItemRef || followsHost()) return;
    setContentLayerVisible(true);
  }, [currentOutputItemRef, outputArmVersion]);

  useEffect(() => {
    if (follows) return;
    const hasMedia = mediaLayerAssetId ? mediaAssetsById.has(mediaLayerAssetId) : false;
    if (!hasMedia) setMediaLayerAssetId(null);
  }, [follows, mediaAssetsById, mediaLayerAssetId]);

  useEffect(() => {
    if (follows) return;
    const hasVideo = videoLayerAssetId ? mediaAssetsById.has(videoLayerAssetId) : false;
    if (!hasVideo) setVideoLayerAssetId(null);
  }, [follows, mediaAssetsById, videoLayerAssetId]);

  // Fades still animate on a client. Only the host decides that one has ended.
  const advanceEntries = useCallback((entries: OverlayPlaybackSnapshot['entries'], now: number) => {
    if (follows) return entries;
    // An overlay that waited for its pictures ends the one it replaces once it starts.
    const current = overlayMode === 'single' ? collapseOverlayPlaybackToSingle(entries, overlaysById, now) : entries;
    return advanceOverlayPlayback(current, overlaysById, now);
  }, [follows, overlayMode, overlaysById]);

  const stepOverlayPlayback = useCallback((now: number) => {
    setOverlayPlayback((current) => buildOverlayPlaybackSnapshot(
      current,
      advanceEntries(current.entries, now),
      overlaysById,
      now,
    ));
  }, [advanceEntries, overlaysById]);

  useEffect(() => {
    let cancelScheduled = () => {};
    function schedule() {
      // On a client only fades are drawn. Auto-clear is the host's to decide, however long it takes to say so.
      const delay = follows
        ? (activeOverlayLayers.some(isFading) ? 33 : null)
        : getNextOverlayPlaybackDelay(overlayEntriesRef.current, overlaysById, Date.now());
      if (delay == null) return;
      function step() {
        stepOverlayPlayback(Date.now());
        // A frame can leave the snapshot unchanged, such as when an overlay
        // is cleared before its first visible frame. Keep its exit scheduled.
        schedule();
      }
      if (delay <= 33) {
        const frameId = requestAnimationFrame(step);
        cancelScheduled = () => { cancelAnimationFrame(frameId); };
      } else {
        const timeoutId = window.setTimeout(step, Math.max(0, delay));
        cancelScheduled = () => { window.clearTimeout(timeoutId); };
      }
    }
    schedule();
    return () => { cancelScheduled(); };
  }, [activeOverlayLayers, follows, overlaysById, stepOverlayPlayback]);

  useEffect(() => {
    stepOverlayPlayback(Date.now());
  }, [stepOverlayPlayback]);

  // The host decides when the pictures are ready. Its clients follow the start time it shares.
  useEffect(() => {
    if (follows) return undefined;
    const waiting = overlayEntriesRef.current.filter((entry) => isWaitingToStart(entry, Date.now()));
    const start = (overlayId: Id) => {
      const now = Date.now();
      setOverlayPlayback((current) => buildOverlayPlaybackSnapshot(
        current,
        advanceEntries(startWaitingOverlay(current.entries, overlaysById, overlayId, now), now),
        overlaysById,
        now,
      ));
    };
    const releases = waiting.map(({ overlayId }) => whenImagesSettle(overlayImageSources(overlaysById.get(overlayId)), () => {
      // A large picture can hold up its first draw. That happens while the overlay is still invisible, not in its animation.
      requestAnimationFrame(() => requestAnimationFrame(() => start(overlayId)));
    }));
    return () => { releases.forEach((release) => release()); };
  }, [advanceEntries, follows, overlayMembershipEntries, overlaysById]);

  const mediaLayerAsset = useMemo(() => {
    if (!mediaLayerAssetId) return null;
    return mediaAssetsById.get(mediaLayerAssetId) ?? null;
  }, [mediaAssetsById, mediaLayerAssetId]);

  const videoLayerAsset = useMemo(() => {
    if (!videoLayerAssetId) return null;
    return mediaAssetsById.get(videoLayerAssetId) ?? null;
  }, [mediaAssetsById, videoLayerAssetId]);

  const activeOverlays = useMemo<ActiveOverlayLayer[]>(() => {
    return overlayMembershipEntries.flatMap((entry) => {
      const overlay = overlaysById.get(entry.overlayId);
      if (!overlay) return [];
      return [{
        overlayId: overlay.id,
        overlay,
        name: overlay.name,
        startedAt: entry.startedAt,
        stackOrder: entry.stackOrder,
      }];
    });
  }, [overlayMembershipEntries, overlaysById]);

  const activeOverlayPlayback = useMemo<ActiveOverlayPlayback[]>(() => {
    return activeOverlayLayers.map((layer) => ({
      overlayId: layer.overlayId,
      overlay: layer.overlay,
      opacityMultiplier: layer.opacityMultiplier,
      name: layer.overlay.name,
      state: layer.state,
      startedAt: layer.startedAt,
      remainingAutoClearMs: layer.remainingAutoClearMs,
      stackOrder: layer.stackOrder,
    }));
  }, [activeOverlayLayers]);

  const activeOverlayIds = useMemo(() => activeOverlays.map((overlay) => overlay.overlayId), [activeOverlays]);

  const setMediaLayerAsset = useCallback((assetId: Id) => {
    const asset = mediaAssetsById.get(assetId);
    if (!asset) return;
    if (resolveMediaLayerTarget(asset.type) === 'video') {
      setVideoLayerAssetId(asset.id);
      setStatusText(`Video layer: ${asset.name}`);
      record('layer', 'Video layer changed', { assetId: asset.id, name: asset.name });
      return;
    }
    setMediaLayerAssetId(asset.id);
    setStatusText(`Media layer: ${asset.name}`);
    record('layer', 'Image layer changed', { assetId: asset.id, name: asset.name });
  }, [mediaAssetsById, record, setStatusText]);

  const activateOverlay = useCallback((overlayId: Id) => {
    const overlay = overlaysById.get(overlayId);
    if (!overlay) return;
    const now = Date.now();
    // Picture and text arrive together: the overlay starts once its pictures are ready, or after the longest wait.
    const startAt = areImagesSettled(overlayImageSources(overlay)) ? now : now + MAX_OVERLAY_WAIT_MS;
    setOverlayPlayback((current) => buildOverlayPlaybackSnapshot(
      current,
      activateOverlayPlayback(current.entries, overlaysById, overlayId, overlayMode, now, startAt),
      overlaysById,
      now,
    ));
    setStatusText(`Overlay: ${overlay.name}`);
    record('overlay', 'Overlay shown', { overlayId, name: overlay.name });
  }, [overlayMode, overlaysById, record, setStatusText]);

  const clearOverlay = useCallback((overlayId: Id) => {
    const overlay = overlaysById.get(overlayId);
    if (!overlay) return;
    const now = Date.now();
    setOverlayPlayback((current) => buildOverlayPlaybackSnapshot(
      current,
      clearOverlayPlayback(current.entries, overlaysById, overlayId, now),
      overlaysById,
      now,
    ));
    setStatusText(`Overlay cleared: ${overlay.name}`);
    record('overlay', 'Overlay cleared', { overlayId, name: overlay.name });
  }, [overlaysById, record, setStatusText]);

  const setOverlayMode = useCallback((mode: OverlayPlaybackMode) => {
    const now = Date.now();
    setOverlayModeState(mode);
    setOverlayPlayback((current) => buildOverlayPlaybackSnapshot(
      current,
      mode === 'single'
        ? collapseOverlayPlaybackToSingle(current.entries, overlaysById, now)
        : current.entries,
      overlaysById,
      now,
    ));
    setStatusText(mode === 'single' ? 'Overlay mode: single' : 'Overlay mode: multiple');
    record('overlay', mode === 'single' ? 'One overlay at a time' : 'Several overlays at once');
  }, [overlaysById, record, setStatusText]);

  const clearAllOverlays = useCallback(() => {
    const now = Date.now();
    setOverlayPlayback((current) => buildOverlayPlaybackSnapshot(
      current,
      clearAllOverlayPlayback(current.entries, overlaysById, now),
      overlaysById,
      now,
    ));
    setStatusText('All overlays cleared');
    record('overlay', 'All overlays cleared');
  }, [overlaysById, record, setStatusText]);

  const showContentLayer = useCallback(() => {
    setContentLayerVisible(true);
  }, []);

  const clearLayer = useCallback((layer: PresentationLayerKey) => {
    const plan = resolveLayerClearPlan(layer);
    record('layer', 'Layer cleared', { layer });
    if (plan.clearsMediaLayer) setMediaLayerAssetId(null);
    if (plan.clearsVideoLayer) setVideoLayerAssetId(null);
    if (plan.hidesContentLayer) setContentLayerVisible(false);
    if (plan.clearsOutputItem) clearOutputItem();
    if (plan.clearsOverlays) {
      const now = Date.now();
      setOverlayPlayback((current) => buildOverlayPlaybackSnapshot(
        current,
        clearAllOverlayPlayback(current.entries, overlaysById, now),
        overlaysById,
        now,
      ));
    }
    setStatusText(plan.statusText);
  }, [clearOutputItem, overlaysById, record, setStatusText]);

  const clearAllLayers = useCallback(() => {
    setMediaLayerAssetId(null);
    setVideoLayerAssetId(null);
    setContentLayerVisible(false);
    setOverlayPlayback({ entries: [], membershipEntries: [], renderLayers: [] });
    clearOutputItem();
    setStatusText('All layers cleared');
    record('layer', 'All layers cleared');
  }, [clearOutputItem, record, setStatusText]);

  const layers = useMemo<LayersValue>(() => ({
    mediaLayerAssetId,
    videoLayerAssetId,
    overlayMode,
    activeOverlays,
    activeOverlayIds,
    contentLayerVisible,
    mediaLayerAsset,
    videoLayerAsset,
    setMediaLayerAsset,
    activateOverlay,
    clearOverlay,
    setOverlayMode,
    showContentLayer,
    clearLayer,
    clearAllOverlays,
    clearAllLayers,
  }), [
    activateOverlay, activeOverlayIds, activeOverlays, clearAllLayers, clearAllOverlays,
    clearLayer, clearOverlay, contentLayerVisible, mediaLayerAsset, mediaLayerAssetId,
    overlayMode, setMediaLayerAsset, setOverlayMode, showContentLayer, videoLayerAsset,
    videoLayerAssetId,
  ]);

  const mediaLayer = useMemo<PresentationMediaLayerValue>(() => ({
    mediaLayerAssetId,
    videoLayerAssetId,
    mediaLayerAsset,
    videoLayerAsset,
    setMediaLayerAsset,
  }), [mediaLayerAsset, mediaLayerAssetId, setMediaLayerAsset, videoLayerAsset, videoLayerAssetId]);

  const overlayLayer = useMemo<PresentationOverlayLayerValue>(() => ({
    overlayMode,
    activeOverlays,
    activeOverlayIds,
    activateOverlay,
    clearOverlay,
    setOverlayMode,
    clearAllOverlays,
  }), [activateOverlay, activeOverlayIds, activeOverlays, clearAllOverlays, clearOverlay, overlayMode, setOverlayMode]);

  const layerActions = useMemo<PresentationLayerActionsValue>(() => ({
    showContentLayer,
    clearLayer,
    clearAllLayers,
  }), [clearAllLayers, clearLayer, showContentLayer]);

  const readLive = useCallback((): LayerLiveState => ({
    contentVisible: contentLayerVisible, mediaAssetId: mediaLayerAssetId, overlayMode, overlays: overlayPlayback.entries,
  }), [contentLayerVisible, mediaLayerAssetId, overlayMode, overlayPlayback.entries]);

  const applyLive = useCallback((state: LayerLiveState) => {
    setContentLayerVisible(state.contentVisible);
    setMediaLayerAssetId(state.mediaAssetId);
    setOverlayModeState(state.overlayMode);
    setOverlayPlayback((current) => buildOverlayPlaybackSnapshot(current, state.overlays, overlaysById, Date.now()));
  }, [overlaysById]);

  return {
    readLive, applyLive,
    layers, mediaLayer, overlayLayer, layerActions,
    contentLayerVisible, mediaLayerAsset, videoLayerAsset, activeOverlays, activeOverlayPlayback,
    setVideoLayerAssetId,
  };
}
