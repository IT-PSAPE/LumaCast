import { useEffect, type RefObject } from 'react';
import { resolveDisplay } from './output-channels';
import type { ShowPicture } from './show-feeds';
import { useOutputChannelsStore } from './output-channels-store';
import { openOutputWindow, type SubscribeToFrames } from './output-window';

/** Keeps an output's full-screen window open on its display for as long as there is a picture and the display is connected. */
export function useDisplayOutput(channel: Pick<ShowPicture, 'id' | 'destination'>, canvasRef: RefObject<HTMLCanvasElement | null>, subscribe: SubscribeToFrames): void {
  const { id, destination } = channel;
  const displays = useOutputChannelsStore((state) => state.displays);
  const report = useOutputChannelsStore((state) => state.report);
  const setActive = useOutputChannelsStore((state) => state.setActive);
  const display = destination.kind === 'display' ? destination : null;
  const displayId = display && (resolveDisplay(display, displays)?.id ?? null);
  const chosen = display !== null && display.displayId !== null;

  useEffect(() => {
    if (destination.kind !== 'display') return;
    if (displayId === null) {
      report(id, { kind: 'unavailable', message: chosen ? 'The display is not connected.' : 'No display is chosen.' });
      return () => report(id, null);
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    const output = openOutputWindow({
      displayId, channelId: id, canvas, subscribe,
      onClosed: () => setActive(id, false),
      onMissedFrames: (missedFrames) => report(id, { kind: 'live', missedFrames }),
    });
    report(id, output ? { kind: 'live' } : { kind: 'unavailable', message: 'The output window could not be opened.' });
    return () => {
      output?.close();
      report(id, null);
    };
  }, [chosen, destination.kind, displayId, id, report, setActive, canvasRef, subscribe]);
}
