import type { StreamAPI, StreamHotkeyAction } from '@lumacast/stream-model';
import { useNativeShortcuts } from '../../runtime/native-shortcuts';

// Register the OS listener before the full studio exists. A first press starts
// the studio. Deliver it once, after the project loads, never on a later retry.
export function createStreamShortcutRelay(start: () => void) {
  let receiver: ((action: StreamHotkeyAction) => void) | null = null;
  let pending: { action: StreamHotkeyAction; until: number } | null = null;
  let destinationsReady = false;
  let retry: (() => void) | null = null;

  function deliver() {
    if (!pending || !receiver) return;
    if (pending.action === 'toggleStreaming' && !destinationsReady) return;
    const first = pending;
    pending = null;
    if (first.until > Date.now() && !useNativeShortcuts.getState().capturing) receiver(first.action);
  }

  const subscribe: StreamAPI['onGlobalHotkey'] = listener => {
    receiver = listener;
    deliver();
    return () => { if (receiver === listener) receiver = null; };
  };
  return {
    subscribe,
    // The project and saved destinations load separately. A cold Stream
    // toggle must not open setup on the strength of empty initial settings.
    setDestinationsReady(ready: boolean, retryLoad: (() => void) | null = null) {
      retry = retryLoad;
      if (retry && pending?.action === 'toggleStreaming') pending = null;
      destinationsReady = ready;
      deliver();
    },
    cancel() { pending = null; },
    receive(action: StreamHotkeyAction) {
      if (useNativeShortcuts.getState().capturing) return;
      if (receiver && (action !== 'toggleStreaming' || destinationsReady)) { receiver(action); return; }
      if (pending && pending.until > Date.now()) return;
      pending = { action, until: Date.now() + 5000 };
      if (!receiver) start();
      if (action === 'toggleStreaming') retry?.();
    },
  };
}
