import { useEffect, useRef, useState } from 'react';
import { useToast } from '@lumacast/ui';
import { useCast } from '../contexts/app-context';
import { useNavigationActions, useNavigationState } from '../contexts/navigation-context';
import { useSlides } from '../contexts/slide-context';
import { castApi, type LiveRecoveryState } from '@renderer/runtime/cast-gateway';
import { requestRecoveryInfo } from '../runtime/recovery-info';

type Phase = 'checking' | 'restoring' | 'idle';

/**
 * Reports the live output to main so it survives a renderer crash, and after
 * an automatic reload restores that live slide and shows a non-blocking
 * notification. Reporting is held back until the recovery check has finished so a
 * fresh renderer's empty state never overwrites what main is holding.
 */
export function CrashRecoveryBridge() {
  const { snapshot } = useCast();
  const { currentOutputItemRef, currentOutputPlaylistEntryId, currentPlaylistId, currentPlaylistRows } = useNavigationState();
  const { setCurrentPlaylistId } = useNavigationActions();
  const { liveSlide, restoreLiveSlide } = useSlides();
  const [phase, setPhase] = useState<Phase>('checking');
  const { toast } = useToast();
  const pendingRef = useRef<LiveRecoveryState | null>(null);

  useEffect(() => {
    let cancelled = false;
    requestRecoveryInfo()
      .then((info) => {
        if (cancelled) return;
        if (info.recovered) {
          toast({ id: 'cast-display-recovered', title: 'Cast recovered from a display crash', duration: null });
        }
        pendingRef.current = info.recovered ? info.liveState : null;
        setPhase(pendingRef.current ? 'restoring' : 'idle');
      })
      .catch(() => {
        if (!cancelled) setPhase('idle');
      });
    return () => { cancelled = true; };
  }, [toast]);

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

  return null;
}
