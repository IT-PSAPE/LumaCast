import { toast, type ToastAction } from '@lumacast/ui';
import type { StreamAPI, StreamPlatform } from '@lumacast/stream-model';
import { ipcErrorMessage } from './friendly-error';

export type SavedRecordingActions = { action: ToastAction; secondaryAction?: ToastAction };

/** Long enough to reach a button after stopping, short enough not to stay over the studio. */
const SAVED_DURATION_MS = 15_000;
const SHOW_LABEL: Record<StreamPlatform, string> = { darwin: 'Show in Finder', win32: 'Show in Explorer', linux: 'Show in Folder' };

/** What can be done with a recording main has saved. Recast is offered only when a copy that opens files is installed. */
export async function savedRecordingActions(api: StreamAPI, id: string): Promise<SavedRecordingActions> {
  const button = (label: string, failure: string, run: () => Promise<void>, keepsOpen = false): ToastAction => ({
    label, keepsOpen,
    onClick: () => void run().catch((error: unknown) => toast({ title: failure, description: ipcErrorMessage(error), tone: 'error', duration: 8000 })),
  });
  const show = button(SHOW_LABEL[api.platform], 'The recording could not be shown', () => api.showRecording(id), true);
  let hasRecast = false;
  try { hasRecast = await api.canOpenInRecast(); } catch { /* The recording is saved all the same. */ }
  if (!hasRecast) return { action: show };
  return { action: button('Open in Recast', 'The recording could not be opened in Recast', () => api.openInRecast(id)), secondaryAction: show };
}

/** One notification per `kind`: a later one replaces it. */
export function announceSaved(kind: 'recording' | 'replay', name: string, actions: SavedRecordingActions): void {
  toast({ id: `${kind}-saved`, title: kind === 'replay' ? 'Replay saved' : 'Recording saved', description: name, tone: 'success', duration: SAVED_DURATION_MS, ...actions });
}
