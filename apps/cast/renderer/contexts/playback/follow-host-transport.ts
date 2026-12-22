import { useCallback, useRef, useState } from 'react';
import type { Id } from '@lumacast/kernel';
import { projectMediaClockTime, shouldSeekMediaClock } from '@lumacast/playback';
import type { SessionTransportState } from '@lumacast/protocol';
import { useLatest } from '../../hooks/use-latest';
import { followsHost, useFollowsHost } from '../session/session-store';

/** The host's transport, with `sampledAtMs` already on this machine's clock. */
export type HostTransport = SessionTransportState;

/** Where the host's transport is now, or null until the element has read its file. */
function positionNow(element: HTMLMediaElement, host: HostTransport): number | null {
  const { duration } = element;
  if (element.readyState < 1 || !Number.isFinite(duration) || duration <= 0) return null;
  return projectMediaClockTime({
    currentTime: host.positionSeconds, playing: host.playing, loop: host.loop, playbackRate: 1, observedAtMs: host.sampledAtMs,
  }, Date.now(), duration);
}

function moveTo(element: HTMLMediaElement, target: number, host: HostTransport) {
  if (shouldSeekMediaClock(element.currentTime, target, host.playing, host.loop ? element.duration : undefined)) element.currentTime = target;
}

/**
 * Keeps a session client's own (silent) element in step with the host's, so a takeover has nothing to catch up on.
 * A machine that becomes the host before its element has read the file still owes it that position, once.
 */
export function useHostTransport(assetId: Id | null, onRanOut: () => void) {
  const follows = useFollowsHost();
  const [transport, setTransport] = useState<HostTransport | null>(null);
  const latest = useLatest({ transport, assetId, onRanOut });
  const owed = useRef<HostTransport | null>(null);

  const receive = useCallback((next: HostTransport) => {
    owed.current = next;
    setTransport(next);
  }, []);

  /** Call when the element, the asset or the host's transport changes, and when the element has read its file. */
  const catchUp = useCallback((target: HTMLMediaElement) => {
    const following = followsHost();
    if (owed.current?.assetId !== latest.current.assetId) owed.current = null;
    const host = following ? latest.current.transport : owed.current;
    if (!host) return;
    if (target.error) {
      // The file may only now have arrived from the host. `loadedmetadata` brings us back here.
      if (following) target.load();
      return;
    }
    const position = positionNow(target, host);
    if (position === null) return;
    owed.current = null;
    moveTo(target, position, host);
    const ranOut = !host.loop && position >= target.duration;
    if (!host.playing) return;
    if (!following) {
      if (ranOut) latest.current.onRanOut();
    } else if (target.paused && !ranOut) void target.play().catch(() => undefined);
  }, [latest]);

  /** The position owed no longer matters: an operator chose another one, or the file cannot be read. */
  const forget = useCallback(() => { owed.current = null; }, []);
  /** What to publish while the element is not there yet. Its own clock would say 0. */
  const readOwed = useCallback(() => (
    owed.current && owed.current.assetId === latest.current.assetId && { positionSeconds: owed.current.positionSeconds, sampledAtMs: owed.current.sampledAtMs }
  ), [latest]);

  return { follows, transport, receive, catchUp, forget, readOwed };
}
