import { useCallback, useEffect, useRef, useState } from 'react';
import { useAgentApp } from '../app';
import type { AgentConfig, AgentCredentialStatus, AgentMcpStatus } from '@lumacast/agent-model';

// Module-level, so an edit still being saved when the page closes finishes
// before the reopened page reads the settings or saves over it.
let saves: Promise<unknown> = Promise.resolve();

/** Runs a save after every earlier one has finished, whether it worked or not. */
export function saveInOrder<T>(save: () => Promise<T>): Promise<T> {
  const result = saves.then(save);
  saves = result.catch(() => undefined);
  return result;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs a task and keeps the reason the latest one failed, for the one line a section shows. */
export function useTask() {
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (task: () => Promise<unknown>): Promise<boolean> => {
    try {
      await task();
      setError(null);
      return true;
    } catch (failure) {
      setError(errorMessage(failure));
      return false;
    }
  }, []);
  return { error, run };
}

export type ChangeConfig = (save: () => Promise<AgentConfig | null>, preview?: (config: AgentConfig) => AgentConfig) => Promise<void>;

/** Everything Settings › Assistant shows, loaded together and kept current. */
export function useAssistantSettings() {
  const { bridge } = useAgentApp();
  const [config, setConfig] = useState<AgentConfig | null>(null);
  const [statuses, setStatuses] = useState<AgentCredentialStatus[]>([]);
  const [mcpStatus, setMcpStatus] = useState<AgentMcpStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const saved = useRef<AgentConfig | null>(null);
  const edits = useRef({ started: 0, running: 0 });

  const refreshConfig = useCallback(async () => {
    await saves;
    const { started } = edits.current;
    const next = await bridge.agentGetConfig();
    // An edit made while this was loading is newer than what it read.
    if (edits.current.running > 0 || edits.current.started !== started) return;
    saved.current = next;
    setConfig(next);
  }, [bridge]);

  const refresh = useCallback(async () => {
    const [nextStatuses] = await Promise.all([bridge.agentGetCredentialStatus(), refreshConfig()]);
    setStatuses(nextStatuses);
  }, [bridge, refreshConfig]);

  // Main may choose a model when a connection changes, so the config is read again with it.
  const acceptStatuses = useCallback((next: AgentCredentialStatus[]) => {
    setStatuses(next);
    void refreshConfig().catch(() => undefined);
  }, [refreshConfig]);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [, status] = await Promise.all([refresh(), bridge.agentGetMcpStatus()]);
      // A live update that arrived first is newer.
      setMcpStatus((current) => current ?? status);
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }, [bridge, refresh]);

  useEffect(() => {
    void load();
    const unsubscribe = bridge.onAgentMcpStatus(setMcpStatus);
    // The chat can save "Always Allow", and a provider's app can be signed in
    // to, while this page is open. A failed refresh leaves the page as it was.
    const handleFocus = () => { void refresh().catch(() => undefined); };
    window.addEventListener('focus', handleFocus);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', handleFocus);
    };
  }, [bridge, load, refresh]);

  // `preview` shows the edit at once. When the last running save settles, the
  // page shows what main confirmed, so a failed edit goes back.
  const changeConfig = useCallback<ChangeConfig>(async (save, preview) => {
    edits.current.started += 1;
    edits.current.running += 1;
    if (preview) setConfig((current) => current && preview(current));
    try {
      const next = await saveInOrder(save);
      if (next) saved.current = next;
    } finally {
      edits.current.running -= 1;
      if (edits.current.running === 0) setConfig(saved.current);
    }
  }, []);

  return { config, statuses, acceptStatuses, mcpStatus, setMcpStatus, loadError, load, changeConfig };
}
