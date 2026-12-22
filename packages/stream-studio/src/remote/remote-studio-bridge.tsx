import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RemoteStudioState } from '@lumacast/stream-model';
import { CanvasComposition } from '../canvas/canvas-composition';
import { buildRemoteStudioState } from './remote-studio-state';
import { createRemoteCommandRunner, type RemoteCommandRunner } from './remote-studio-commands';
import { REMOTE_PICTURE, useRemotePictures, type RemoteStudioFrame } from './remote-studio-pictures';
import { useRemoteStudioSource, type RemoteStudioSourceValue } from './remote-studio-source';

/** How long changes gather before they are sent, so a dragged fader is a handful of updates a second. */
const PUBLISH_MS = 50;

// Starts at the clock so a studio that restarts is still newer than what a client last saw.
let lastRevision = 0;
const nextRevision = () => { lastRevision = Math.max(lastRevision + 1, Date.now()); return lastRevision; };

export interface RemoteStudioBridgeProps {
  /** Another machine shows the Stream page. Pictures are made only while this is true. */
  watched: boolean;
  /** The studio changed; null when it goes away. */
  onState: (state: RemoteStudioState | null) => void;
  onFrame: (frame: RemoteStudioFrame) => void;
  /** Receives the function that runs another operator's command, and null when the studio goes away. */
  onPerformer: (perform: RemoteCommandRunner | null) => void;
}

/**
 * Lets another machine watch and drive this studio. Render it inside `StreamStudioProvider`. Commands pass
 * the lock that `lockedReason` puts on this machine's own operator, so the caller says with `refusal` who may send them.
 */
export function RemoteStudioBridge({ watched, onState, onFrame, onPerformer }: RemoteStudioBridgeProps) {
  const source = useRemoteStudioSource();
  const latest = useRef(source);
  const callbacks = useRef({ onState, onFrame, onPerformer });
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
    callbacks.current = { onState, onFrame, onPerformer };
  });
  // The studio's own updates were set first, so the render that shows this pass shows them too.
  useEffect(() => {
    const done = waiting.current.filter((entry) => entry.pass <= pass);
    waiting.current = waiting.current.filter((entry) => entry.pass > pass);
    for (const { resolve } of done) resolve();
  }, [pass]);
  useEffect(() => {
    mounted.current = true;
    callbacks.current.onPerformer(runner);
    return () => {
      mounted.current = false;
      callbacks.current.onPerformer(null);
      for (const { resolve } of waiting.current.splice(0)) resolve();
    };
  }, [runner]);

  const published = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!source || timer.current !== null) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      if (!latest.current) return;
      const state = buildRemoteStudioState(latest.current);
      const text = JSON.stringify(state);
      if (text === published.current) return;
      published.current = text;
      callbacks.current.onState({ revision: nextRevision(), ...state });
    }, PUBLISH_MS);
  });
  const ready = source !== null;
  useEffect(() => {
    if (!ready) return;
    return () => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
      published.current = null;
      callbacks.current.onState(null);
    };
  }, [ready]);
  // Whoever starts watching may have joined after the last change.
  useEffect(() => {
    if (watched && published.current !== null) callbacks.current.onState({ revision: nextRevision(), ...JSON.parse(published.current) as Omit<RemoteStudioState, 'revision'> });
  }, [watched]);

  return source && watched ? <Pictures source={source} onFrame={onFrame} /> : null;
}

function Pictures({ source, onFrame }: { source: RemoteStudioSourceValue; onFrame: (frame: RemoteStudioFrame) => void }) {
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  useRemotePictures({ watched: true, programCanvasRef: source.programCanvasRef, previewCanvasRef, onFrame });
  const { project, activeScene, runtimeDraftProject, videoElements, previewVideoElements, imageElements } = source.runtime;
  const scene = runtimeDraftProject.scenes.find(({ id }) => id === activeScene.id);
  if (!project.studioMode || !scene) return null;
  // Drawn small and slowly, apart from the monitor: that one is only mounted while the host shows the Stream page.
  return (
    <div className="multiview-offscreen" aria-hidden="true">
      <CanvasComposition ref={previewCanvasRef} project={runtimeDraftProject} scene={scene} maxFrameRate={1000 / REMOTE_PICTURE.intervalMs}
        renderScale={Math.min(1, REMOTE_PICTURE.width / project.output.width)}
        videoElements={videoElements} overlayVideoElements={previewVideoElements} imageElements={imageElements} />
    </div>
  );
}
