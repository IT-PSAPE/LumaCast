import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RemoteChannelId, RemoteStudioChannel } from '@lumacast/stream-model';
import { createRemoteCommandRunner, type RemoteCommandRunner } from './remote-studio-commands';
import { channelStates } from './remote-studio-state';
import { useRemoteStudioSource, type RemoteStudioSourceValue } from './remote-studio-source';

/** What the studio is doing, for whoever acts on it changing. */
export interface StudioLiveState {
  /** Changes when another scene collection is opened. Its scenes are other scenes, whatever they are called. */
  collectionId: string;
  programSceneId: string;
  channels: Record<RemoteChannelId, RemoteStudioChannel['state']>;
  /** The account and server settings have loaded, so a stream can be started. */
  destinationsReady: boolean;
}

export interface StudioControlProps {
  /** Receives the function that runs commands, and null while there is no project to run them on. */
  onRunner: (run: RemoteCommandRunner | null) => void;
  /** Null when the studio goes away. */
  onLive: (state: StudioLiveState | null) => void;
}

function liveStateOf(source: RemoteStudioSourceValue): StudioLiveState {
  const { features: { program, streaming, workspace }, runtime: { project } } = source;
  return {
    collectionId: workspace.activeCollectionId ?? '',
    programSceneId: program.programSceneId ?? project.liveSceneId,
    channels: Object.fromEntries(channelStates(source, (text) => text).map(({ id, state }) => [id, state])) as StudioLiveState['channels'],
    destinationsReady: streaming.streamServiceSettingsLoaded,
  };
}

/**
 * Lets something other than the page drive this studio: this machine's automations, and other operators in a session.
 * Render it once, inside `StreamStudioProvider`. Commands pass the lock that `lockedReason` puts on this machine's own
 * operator, so whoever sends them says with `refusal` who may.
 */
export function StudioControl({ onRunner, onLive }: StudioControlProps) {
  const source = useRemoteStudioSource();
  const latest = useRef(source);
  const callbacks = useRef({ onRunner, onLive });
  const waiting = useRef<Array<{ pass: number; resolve: () => void }>>([]);
  const lastPass = useRef(0);
  const mounted = useRef(false);
  const [pass, setPass] = useState(0);
  const [runner] = useState(() => createRemoteCommandRunner({
    current: () => mounted.current ? latest.current : null,
    settle: () => mounted.current ? new Promise((resolve) => {
      lastPass.current += 1;
      waiting.current.push({ pass: lastPass.current, resolve });
      setPass(lastPass.current);
    }) : Promise.resolve(),
  }));

  useLayoutEffect(() => {
    latest.current = source;
    callbacks.current = { onRunner, onLive };
  });
  // The studio's own updates were set first, so the render that shows this pass shows them too.
  useEffect(() => {
    const done = waiting.current.filter((entry) => entry.pass <= pass);
    waiting.current = waiting.current.filter((entry) => entry.pass > pass);
    for (const { resolve } of done) resolve();
  }, [pass]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const { resolve } of waiting.current.splice(0)) resolve();
    };
  }, []);

  const reported = useRef<string | null>(null);
  useEffect(() => {
    if (!source) return;
    const state = liveStateOf(source);
    const text = JSON.stringify(state);
    if (text === reported.current) return;
    reported.current = text;
    callbacks.current.onLive(state);
  });
  const ready = source !== null;
  useEffect(() => {
    if (!ready) return;
    callbacks.current.onRunner(runner);
    return () => {
      reported.current = null;
      callbacks.current.onRunner(null);
      callbacks.current.onLive(null);
    };
  }, [ready, runner]);

  return null;
}
