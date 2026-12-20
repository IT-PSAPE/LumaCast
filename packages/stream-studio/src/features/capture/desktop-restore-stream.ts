import type { CaptureCursorMode } from '@lumacast/stream-model';
import { CaptureOperationCancelled, desktopRestoreConstraints } from './capture-support';
import { desktopFrameRateMinimums, isFrameRateConstraintError, rememberDesktopFrameRate } from './desktop-frame-rate';

/** Restore the chosen source at the requested rate, retrying without an unsupported minimum. */
export async function requestDesktopRestoreStream(request: {
  sourceId: string;
  frameRate: number;
  cursorMode: CaptureCursorMode;
  includeAudio: boolean;
  prepare: () => Promise<void>;
  isCurrent: () => boolean;
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
}): Promise<MediaStream> {
  const { sourceId, frameRate, cursorMode, includeAudio, prepare, isCurrent, getUserMedia } = request;
  // Desktop capture uses Chromium's legacy constraints. A maximum alone can
  // leave capture at its default rate. Try the exact rate before allowing
  // fractional rates such as 59.94, then try 60 if a higher rate is unavailable.
  for (const minimum of desktopFrameRateMinimums(frameRate)) {
    if (!isCurrent()) throw new CaptureOperationCancelled();
    // Each getUserMedia request consumes the automatic capture authorization.
    await prepare();
    if (!isCurrent()) throw new CaptureOperationCancelled();
    try {
      const stream = await getUserMedia(desktopRestoreConstraints(sourceId, frameRate, cursorMode, includeAudio, minimum));
      return rememberDesktopFrameRate(stream, frameRate, cursorMode);
    } catch (error) {
      if (!isFrameRateConstraintError(error) || minimum === undefined) throw error;
    }
  }
  throw new Error('Desktop capture could not be started.');
}
