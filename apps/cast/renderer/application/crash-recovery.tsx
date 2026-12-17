import { useEffect, useRef, useState } from 'react';
import { Button } from '@lumacast/ui';
import { useCast } from '../contexts/app-context';
import { useNavigationActions, useNavigationState } from '../contexts/navigation-context';
import { useSlides } from '../contexts/slide-context';
import { castApi, type LiveRecoveryState, type RecoveryInfo } from '@renderer/runtime/cast-gateway';

// The main process hands recovery info out once per renderer boot. React
// StrictMode runs effects twice in development, so the one-shot request is
// memoised for the lifetime of this renderer.
let recoveryInfoRequest: Promise<RecoveryInfo> | null = null;
export function requestRecoveryInfo(): Promise<RecoveryInfo> {
  recoveryInfoRequest ??= castApi.takeRecoveryInfo?.() ?? Promise.resolve({ recovered: false, liveState: null });
  return recoveryInfoRequest;
}
export function resetRecoveryInfoRequestForTests(): void {
  recoveryInfoRequest = null;
}

type Phase = 'checking' | 'restoring' | 'idle';

/**
 * Reports the live output to main so it survives a renderer crash, and after
 * an automatic reload restores that live slide and shows a non-blocking
 * banner. Reporting is held back until the recovery check has finished so a
 * fresh renderer's empty state never overwrites what main is holding.
 */
export function CrashRecoveryBridge() {
  const { snapshot } = useCast();
  const { currentOutputItemRef, currentOutputPlaylistEntryId, currentPlaylistId, currentPlaylistRows } = useNavigationState();
  const { setCurrentPlaylistId } = useNavigationActions();
  const { liveSlide, restoreLiveSlide } = useSlides();
  const [phase, setPhase] = useState<Phase>('checking');
  const [bannerVisible, setBannerVisible] = useState(false);
  const pendingRef = useRef<LiveRecoveryState | null>(null);

  useEffect(() => {
    let cancelled = false;
    requestRecoveryInfo()
      .then((info) => {
        if (cancelled) return;
        setBannerVisible(info.recovered);
        pendingRef.current = info.recovered ? info.liveState : null;
        setPhase(pendingRef.current ? 'restoring' : 'idle');
      })
      .catch(() => {
        if (!cancelled) setPhase('idle');
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const pending = pendingRef.current;
    if (phase !== 'restoring' || !pending || !snapshot) return;
    const entry = pending.playlistEntryId
      ? snapshot.playlistEntries.find((row) => row.id === pending.playlistEntryId)
      : undefined;
    // The row only resolves once its playlist is the current one.
    if (entry && entry.playlistId !== currentPlaylistId) {
      setCurrentPlaylistId(entry.playlistId);
      return;
    }
    if (entry && !currentPlaylistRows.some((row) => row.id === entry.id)) return;
    restoreLiveSlide(pending.itemRef, pending.slideId, entry?.id ?? null);
    pendingRef.current = null;
    setPhase('idle');
  }, [phase, snapshot, currentPlaylistId, currentPlaylistRows, restoreLiveSlide, setCurrentPlaylistId]);

  const liveItemType = currentOutputItemRef?.type ?? null;
  const liveItemId = currentOutputItemRef?.id ?? null;
  const liveSlideId = liveSlide?.id ?? null;
  useEffect(() => {
    if (phase !== 'idle') return;
    if (liveItemType && liveItemId && liveSlideId) {
      castApi.reportLiveState?.({
        itemRef: { type: liveItemType, id: liveItemId },
        playlistEntryId: currentOutputPlaylistEntryId,
        slideId: liveSlideId,
      });
    } else {
      castApi.reportLiveState?.(null);
    }
  }, [phase, liveItemType, liveItemId, liveSlideId, currentOutputPlaylistEntryId]);

  if (!bannerVisible) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-ui-region="crash-recovery-banner"
      className="pointer-events-auto fixed top-3 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-container border border-primary bg-secondary px-3 py-2 text-body-sm text-primary shadow-lg"
    >
      <span>Cast recovered from a display crash</span>
      <Button variant="ghost" size="md" onClick={() => setBannerVisible(false)}>Dismiss</Button>
    </div>
  );
}
