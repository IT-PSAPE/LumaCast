import type { NdiDiagnostics, NdiOutputName, NdiOutputState } from '@lumacast/protocol';

/**
 * The single reading of one NDI output's state. The toolbar toggle, the status
 * bar and the menu all derive from this, so they cannot disagree:
 *
 *  - `off`         the output toggle is off
 *  - `unavailable` the toggle is on but the sender cannot run (NDI runtime
 *                  missing, or a sender error); the output is not sending
 *  - `ready`       enabled and sending, no receiver connected yet
 *  - `live`        at least one receiver connected and frames are flowing
 */
export type NdiOutputStatus =
  | { kind: 'off' }
  | { kind: 'unavailable'; reason: 'runtime-missing' | 'host-restarting' | 'host-restart-required' | 'error'; message: string | null }
  | { kind: 'ready' }
  | { kind: 'live' };

// Neutral when off, green when on (live or ready), amber when on but failing.
// Never red: output state is not an error.
export const ndiOutputTone = {
  off: 'neutral',
  unavailable: 'warning',
  ready: 'success',
  live: 'success',
} as const;

export const NDI_TOOLS_URL = 'https://ndi.video/tools/';

type SenderDiagnostics = NdiDiagnostics['senders'][NdiOutputName];

export function isSenderLive(sender: SenderDiagnostics | null | undefined): boolean {
  if (!sender) return false;
  if (sender.connectionCount === null || sender.connectionCount <= 0) return false;
  return sender.performance.framesSent > 0;
}

/**
 * Why an enabled output cannot send, or null when nothing is wrong. A missing
 * runtime is reported by main as `runtimeLoaded: false` plus the loader error.
 */
export function ndiFailure(
  diagnostics: Pick<NdiDiagnostics, 'runtimeLoaded' | 'lastError' | 'hostRestartRequired' | 'hostRestarting'> | null,
): Extract<NdiOutputStatus, { kind: 'unavailable' }> | null {
  if (!diagnostics || !diagnostics.lastError) return null;
  if (diagnostics.hostRestarting) return null;
  if (diagnostics.hostRestartRequired) return { kind: 'unavailable', reason: 'host-restart-required', message: diagnostics.lastError };
  if (!diagnostics.runtimeLoaded) return { kind: 'unavailable', reason: 'runtime-missing', message: diagnostics.lastError };
  return null;
}

export function deriveNdiOutputStatus(
  name: NdiOutputName,
  outputState: NdiOutputState,
  diagnostics: NdiDiagnostics | null,
): NdiOutputStatus {
  if (!outputState[name]) return { kind: 'off' };
  if (diagnostics?.hostRestarting) {
    return { kind: 'unavailable', reason: 'host-restarting', message: 'NDI output service is restarting.' };
  }
  const sender = diagnostics?.senders[name] ?? null;
  if (isSenderLive(sender)) return { kind: 'live' };
  const failure = ndiFailure(diagnostics);
  if (failure) return failure;
  if (!sender && diagnostics?.lastError && diagnostics.runtimeLoaded) {
    return { kind: 'unavailable', reason: 'error', message: diagnostics.lastError };
  }
  return { kind: 'ready' };
}

export function ndiOutputStatusLabel(label: string, status: NdiOutputStatus): string {
  switch (status.kind) {
    case 'off': return `${label} off`;
    case 'unavailable': return status.reason === 'host-restarting' ? `${label} restarting` : `${label} unavailable`;
    case 'ready': return `${label} ready`;
    case 'live': return `${label} live`;
  }
}

/** Stable string form so a store selector can compare statuses by value. */
export function ndiOutputStatusKey(status: NdiOutputStatus): string {
  return status.kind === 'unavailable' ? `unavailable|${status.reason}|${status.message ?? ''}` : status.kind;
}

export function ndiOutputStatusFromKey(key: string): NdiOutputStatus {
  if (key.startsWith('unavailable|')) {
    const [, reason, ...rest] = key.split('|');
    const message = rest.join('|');
    const failureReason = reason === 'runtime-missing' || reason === 'host-restarting' || reason === 'host-restart-required' ? reason : 'error';
    return { kind: 'unavailable', reason: failureReason, message: message || null };
  }
  return { kind: key as 'off' | 'ready' | 'live' };
}
