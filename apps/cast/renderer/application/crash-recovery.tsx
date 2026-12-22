import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useToast } from '@lumacast/ui';
import { useCast } from '../contexts/app-context';
import { useNavigationActions, useNavigationState } from '../contexts/navigation-context';
import { useSlides } from '../contexts/slide-context';
import { holdLivePublishing } from '../contexts/session/live-ports';
import { useFollowsHost, useSessionStore } from '../contexts/session/session-store';
import { castApi, type LiveRecoveryState } from '@renderer/runtime/cast-gateway';
import { requestRecoveryInfo } from '../runtime/recovery-info';

type Phase = 'checking' | 'restoring' | 'idle';

/**
 * Reports the live output to main so it survives a renderer crash, and after
 * an automatic reload restores that live slide and shows a non-blocking
 * notification. Reporting is held back until the recovery check has finished so a
 * fresh renderer's empty state never overwrites what main is holding.
 *
 * On a session client the host restores the live slide, so nothing is reported
 * or restored here.
 */
export function CrashRecoveryBridge() {
  const { snapshot } = useCast();
  const { currentOutputItemRef, currentOutputPlaylistEntryId, currentPlaylistId, currentPlaylistRows } = useNavigationState();
  const { setCurrentPlaylistId } = useNavigationActions();
  const { liveSlide, restoreLiveSlide } = useSlides();
  const [phase, setPhase] = useState<Phase>('checking');
  const { toast } = useToast();
  const pendingRef = useRef<LiveRecoveryState | null>(null);
  const follows = useFollowsHost();
  const sessionResolved = useSessionStore((state) => state.resolved);

  // A session host that reloads must not blank every other machine first.
  const restored = phase === 'idle' && sessionResolved;
  useLayoutEffect(() => (restored ? undefined : holdLivePublishing()), [restored]);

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
    if (phase !== 'restoring' || !pending || !sessionResolved) return;
    if (follows) {
      pendingRef.current = null;
      setPhase('idle');
      return;
    }
    if (!snapshot) return;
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
  }, [phase, snapshot, currentPlaylistId, currentPlaylistRows, follows, restoreLiveSlide, sessionResolved, setCurrentPlaylistId]);

  const liveItemType = currentOutputItemRef?.type ?? null;
  const liveItemId = currentOutputItemRef?.id ?? null;
  const liveSlideId = liveSlide?.id ?? null;
  useEffect(() => {
    if (phase !== 'idle' || !sessionResolved) return;
    if (!follows && liveItemType && liveItemId && liveSlideId) {
      castApi.reportLiveState?.({
        itemRef: { type: liveItemType, id: liveItemId },
        playlistEntryId: currentOutputPlaylistEntryId,
        slideId: liveSlideId,
      });
    } else {
      castApi.reportLiveState?.(null);
    }
  }, [phase, liveItemType, liveItemId, liveSlideId, currentOutputPlaylistEntryId, follows, sessionResolved]);

  return null;
}
