import type { Id } from '@lumacast/kernel';
import type { SessionActionResult } from '@lumacast/protocol';

/** Runs a `RemoteStudioCommand` on the host. The command is still undecoded peer data. `receivedAtMs` is when main took it in. */
export type StreamPerformer = (command: unknown, memberId: Id, receivedAtMs: number) => SessionActionResult | Promise<SessionActionResult>;

let performer: StreamPerformer | null = null;

/** Set by the host's Stream bridge while its studio is running. */
export function registerStreamPerformer(next: StreamPerformer): () => void {
  performer = next;
  return () => { if (performer === next) performer = null; };
}

export async function performStreamCommand(command: unknown, memberId: Id, receivedAtMs: number): Promise<SessionActionResult> {
  if (!performer) return { ok: false, reason: 'Stream is not ready on the host' };
  return performer(command, memberId, receivedAtMs);
}
