import { create } from 'zustand';
import type { SessionActionResult } from '@lumacast/protocol';
import type { RemoteStudioCommand, StreamSceneSummary } from '@lumacast/stream-model';
import type { StudioLiveState } from '@lumacast/stream-studio';
import { useNativeShortcuts } from '../runtime/native-shortcuts';
import { useFollowsHost } from './session/session-store';
import { useSessionStream } from './session/session-stream';

// How the rest of LumaCast reaches Stream, which loads only when something needs it.

/** Runs a `RemoteStudioCommand`, which may be undecoded peer data. See `RemoteCommandOptions` in the studio. */
export type StreamCommandRunner = (command: unknown, options?: { refusal?: () => string | null; receivedAtMs?: number; waitMs?: number }) => Promise<SessionActionResult>;

interface StreamControl {
  /** Null while the studio is not loaded. */
  run: StreamCommandRunner | null;
  live: StudioLiveState | null;
}

/** Set by the mounted studio. */
export const useStreamControl = create<StreamControl>(() => ({ run: null, live: null }));

let startStudio: (() => void) | null = null;
/** Set by whoever can load the studio on this machine. */
export function registerStudioStarter(start: () => void): () => void {
  startStudio = start;
  return () => { if (startStudio === start) startStudio = null; };
}

/** Starting the studio, its account settings and an output can each take a while. */
const COMMAND_WITHIN_MS = 30_000;

function studioReady(needsDestinations: boolean, waitMs: number): Promise<StreamCommandRunner> {
  const ready = ({ run, live }: StreamControl) => (run && live && (!needsDestinations || live.destinationsReady) ? run : null);
  const now = ready(useStreamControl.getState());
  if (now) return Promise.resolve(now);
  return new Promise((resolve, reject) => {
    const unsubscribe = useStreamControl.subscribe((state) => {
      const run = ready(state);
      if (!run) return;
      stop();
      resolve(run);
    });
    const timer = setTimeout(() => { stop(); reject(new Error('Stream could not start in time')); }, waitMs);
    function stop() { unsubscribe(); clearTimeout(timer); }
  });
}

/** The studio words its reasons for an operator on another machine. */
const localReason = (reason: string): string => reason.replace(/^The host\b/, 'Stream').replace(' on the host', '');

/**
 * Runs a command on this machine's studio, which is started first if it has to be. `command` is called once the scenes
 * are known. Rejects with the reason when it was not done.
 */
export async function runStreamCommand(command: () => RemoteStudioCommand, { needsDestinations = false } = {}): Promise<void> {
  if (!startStudio) throw new Error('Stream runs on another machine');
  const deadline = Date.now() + COMMAND_WITHIN_MS;
  startStudio();
  const run = await studioReady(needsDestinations, COMMAND_WITHIN_MS);
  const result = await run(command(), { waitMs: Math.max(0, deadline - Date.now()) });
  if (!result.ok) throw new Error(localReason(result.reason));
}

/** The scenes of this machine's open collection, or null until they are known. */
export const readStreamScenes = (): readonly StreamSceneSummary[] | null => useNativeShortcuts.getState().profile?.scenes ?? null;

/** The scenes to choose from: this machine's, or the host's while following one. The host does not say what has audio. */
export function useStreamScenes(): ReadonlyArray<{ id: string; name: string; sources: ReadonlyArray<{ id: string; name: string; audio?: boolean }> }> | null {
  const follows = useFollowsHost();
  const own = useNativeShortcuts(({ profile }) => profile?.scenes ?? null);
  const hosts = useSessionStream(({ studio }) => studio?.scenes ?? null);
  return follows ? hosts : own;
}
