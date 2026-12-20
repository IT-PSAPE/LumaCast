import { useEffect, type RefObject } from 'react';
import { resolveDisplay, type OutputChannel } from './output-channels';
import { useOutputChannelsStore } from './output-channels-store';
import { openOutputWindow, type SubscribeToFrames } from './output-window';

/** Keeps a channel's full-screen window open on its display for as long as there is a picture and the display is connected. */
export function useDisplayOutput(channel: OutputChannel, canvasRef: RefObject<HTMLCanvasElement | null>, subscribe: SubscribeToFrames): void {
  const { id, destination } = channel;
  const displays = useOutputChannelsStore((state) => state.displays);
  const report = useOutputChannelsStore((state) => state.report);
  const setActive = useOutputChannelsStore((state) => state.setActive);
  const displayId = resolveDisplay(destination, displays)?.id ?? null;
  const chosen = destination.kind === 'display' && destination.displayId !== null;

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
