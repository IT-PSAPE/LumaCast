import { useCallback, useEffect, useRef, useState } from "react";
import type { LibraryRecovery, SoundLibrary, SoundboardAPI } from "../shared/desktop-api";
import { defaultPlaybackSettings } from "../shared/desktop-api";
import type { SaveSoundSettings } from "./sound-ports";

type LibrarySnapshot = { api: SoundboardAPI | undefined; value: SoundLibrary };
type MutationLifetime = { api: SoundboardAPI | undefined; controller: AbortController };
type MutateOptions = { after?: (next: SoundLibrary) => void; preserveError?: boolean };

// Electron wraps a main-process rejection as "Error invoking remote method '<channel>': Error: <message>".
const IPC_PREFIX = /^Error invoking remote method '[^']*': (?:Error: )?/;

export function friendlyError(error: unknown) {
  return error instanceof Error && error.message ? error.message.replace(IPC_PREFIX, "") : "Something went wrong. Please try again.";
}

function waitForMutation(settled: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => { signal.removeEventListener("abort", finish); resolve(); };
    signal.addEventListener("abort", finish, { once: true });
    void settled.then(finish);
    if (signal.aborted) finish();
  });
}

// Owns the library for one API session: the loaded snapshot, the active board,
// load/recovery status, and the single-flight mutation queue. The refs below
// are the synchronous view of the same state (a handler must see "busy" and the
// newest library before React re-renders); `lifetime` ties every async result
// to the API session it started in, so a replaced API discards late completions.
export function useLibrarySession(api: SoundboardAPI | undefined, onSessionReset: () => void) {
  const [snapshot, setSnapshot] = useState<LibrarySnapshot | null>(null);
  const library = snapshot && snapshot.api === api ? snapshot.value : null;
  const [activeBoardId, setActiveBoardId] = useState<string | null>(null);
  const [loadState, setLoadState] = useState({ api, loading: true, error: "" });
  const loading = loadState.api !== api || loadState.loading;
  const loadError = loadState.api === api ? loadState.error : "";
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [recovery, setRecovery] = useState<LibraryRecovery>("none");
  const busyRef = useRef(false);
  const libraryRef = useRef<LibrarySnapshot | null>(null);
  const mutationSettled = useRef<Promise<void> | null>(null);
  const lifetime = useRef<MutationLifetime | null>(null);
  const loadRequest = useRef(0);
  const activeBoardIdRef = useRef<string | null>(null);
  activeBoardIdRef.current = activeBoardId;
  const resetUi = useRef(onSessionReset);
  resetUi.current = onSessionReset;

  const applyLibrary = useCallback((next: SoundLibrary) => {
    const nextSnapshot = { api, value: next };
    libraryRef.current = nextSnapshot;
    setSnapshot(nextSnapshot);
    setActiveBoardId((current) => next.boards.some((board) => board.id === current) ? current : next.boards[0]?.id ?? null);
  }, [api]);

  const selectBoard = useCallback((boardId: string) => {
    activeBoardIdRef.current = boardId;
    setActiveBoardId(boardId);
  }, []);

  const load = useCallback(async () => {
    const request = ++loadRequest.current;
    setLoadState({ api, loading: true, error: "" });
    let failure = "";
    try {
      if (!api) throw new Error("LumaSoundboard's desktop bridge is missing. Open the LumaSoundboard app window; this page cannot run in a browser tab or an outdated instance.");
      const next = await api.load();
      if (request !== loadRequest.current) return;
      applyLibrary(next);
      setRecovery(await api.recoveryState().catch(() => "none" as const));
    } catch (error) {
      failure = friendlyError(error);
      if (api) setRecovery(await api.recoveryState().catch(() => "none" as const));
    } finally {
      if (request === loadRequest.current) setLoadState({ api, loading: false, error: failure });
    }
  }, [api, applyLibrary]);

  useEffect(() => {
    const current = { api, controller: new AbortController() };
    lifetime.current = current;
    libraryRef.current = null;
    setSnapshot(null);
    mutationSettled.current = null;
    busyRef.current = false;
    activeBoardIdRef.current = null;
    setBusy(false);
    setActiveBoardId(null);
    setActionError("");
    setRecovery("none");
    resetUi.current();
    void load();
    return () => { current.controller.abort(); loadRequest.current += 1; }; // a counter, not a DOM node
  }, [api, load]);

  // Runs one library write at a time. Resolves false when another write is in
  // flight, the session was replaced, or the write failed (the error is shown).
  const mutate = async (operation: () => Promise<SoundLibrary>, options: MutateOptions = {}): Promise<boolean> => {
    if (busyRef.current) return false;
    const owner = lifetime.current;
    if (!owner || owner.api !== api || owner.controller.signal.aborted) return false;
    let release!: () => void;
    const settled = new Promise<void>((resolve) => { release = resolve; });
    mutationSettled.current = settled;
    busyRef.current = true;
    setBusy(true);
    if (!options.preserveError) setActionError("");
    try {
      const next = await operation();
      if (owner.controller.signal.aborted) return false;
      applyLibrary(next);
      options.after?.(next);
      return true;
    } catch (error) {
      if (!owner.controller.signal.aborted) setActionError(friendlyError(error));
      return false;
    } finally {
      if (mutationSettled.current === settled) {
        mutationSettled.current = null;
        busyRef.current = false;
        if (!owner.controller.signal.aborted) setBusy(false);
      }
      release();
    }
  };

  // Starts a multi-step batch (confirm, then several writes). Null when a write
  // is in flight or the session is gone; otherwise a check that the same
  // session is still live after the batch awaited something.
  const beginBatch = (): (() => boolean) | null => {
    const owner = lifetime.current;
    if (busyRef.current || !owner || owner.api !== api || owner.controller.signal.aborted) return null;
    return () => lifetime.current === owner && !owner.controller.signal.aborted;
  };

  // Intent saves queue behind any in-flight write, then merge into the canonical
  // settings of the sound as it is now, so coalesced edits never resurrect stale values.
  const updateSound: SaveSoundSettings = async (soundId, intent, options) => {
    const boardId = activeBoardIdRef.current;
    const owner = lifetime.current;
    if (!api || !boardId || !owner || owner.api !== api || owner.controller.signal.aborted) return "discarded";
    if (!options?.preserveError) setActionError("");
    while (mutationSettled.current) {
      await waitForMutation(mutationSettled.current, owner.controller.signal);
      if (owner.controller.signal.aborted) return "discarded";
    }
    if (activeBoardIdRef.current !== boardId) return "discarded";
    const current = libraryRef.current;
    if (current?.api !== api) return "discarded";
    const sound = current.value.boards.find((board) => board.id === boardId)?.sounds.find((item) => item.id === soundId);
    if (!sound) return "discarded";
    const settings = { ...(sound.playback ?? defaultPlaybackSettings()), ...intent };
    const saved = await mutate(() => api.updateSound(boardId, soundId, settings), { preserveError: true });
    return owner.controller.signal.aborted ? "discarded" : saved ? "saved" : "failed";
  };

  const startFresh = async () => {
    if (!api) return;
    try {
      applyLibrary(await api.startFresh());
      setRecovery("none");
      setLoadState({ api, loading: false, error: "" });
    } catch (error) {
      setLoadState({ api, loading: false, error: friendlyError(error) });
    }
  };

  return {
    library, activeBoardId, activeBoardIdRef, selectBoard, acceptLibrary: applyLibrary, loading, loadError, busy, actionError, setActionError,
    recovery, setRecovery, load, mutate, beginBatch, updateSound, startFresh,
    currentLibrary: () => { const current = libraryRef.current; return current && current.api === api ? current.value : null; },
  };
}
