import { useCallback, useMemo, useRef } from 'react';
import { flattenSourceNodes, type StreamProject, type StreamSource } from '@lumacast/stream-model';
import { MIXER_FIELDS } from '../shared/program-state';
import type { WorkbenchDockFeatures } from './workbench-context';

type SetProjectValue = WorkbenchDockFeatures['workspace']['setProjectValue'];

const sourcesById = (project: StreamProject): Map<string, StreamSource> => new Map(
  project.scenes.flatMap((scene) => flattenSourceNodes(scene.sources)).map((source) => [source.id, source]),
);

/**
 * Whether an edit changes something the Stream role owns: the scene in Preview or Program, Studio Mode, the output,
 * the mixer, a source's visibility, or, with Studio Mode off, anything in a scene because that is on air at once.
 */
export function changesLiveControls(current: StreamProject, next: StreamProject): boolean {
  if (current.studioMode !== next.studioMode || current.liveSceneId !== next.liveSceneId
    || current.activeSceneId !== next.activeSceneId || current.output !== next.output) return true;
  if (current.scenes === next.scenes) return false;
  if (!next.studioMode) return true;
  const before = sourcesById(current);
  return [...sourcesById(next)].some(([id, source]) => {
    const previous = before.get(id);
    return previous !== undefined && previous !== source && (previous.visible !== source.visible
      || MIXER_FIELDS.some((field) => JSON.stringify(previous[field]) !== JSON.stringify(source[field])));
  });
}

const SCENE_ACTIONS = [
  'chooseScene', 'transitionScene', 'transitionToScene', 'toggleStudioMode', 'setTransitionType', 'setTransitionColor',
  'setTransitionMs', 'addScene', 'duplicateActiveScene',
] as const;
const WORKSPACE_ACTIONS = [
  'undoSceneEdit', 'redoSceneEdit', 'beginSceneEdit', 'beginNewScene', 'saveSceneEdit', 'activateCollection', 'activateProfile', 'submitCollectionDialog', 'submitProfileDialog',
  'importCollectionFromFile', 'importProfileFromFile',
] as const;
const RECORDING_ACTIONS = ['startRecording', 'stopRecording', 'pauseRecording', 'resumeRecording'] as const;
const STREAMING_ACTIONS = [
  'startStreaming', 'startPreparedStreaming', 'stopStreaming', 'goLive', 'goLiveForService', 'startSelectedDestinations', 'openStreamDialog',
] as const;
const REPLAY_ACTIONS = ['startReplayBuffer', 'stopReplayBuffer', 'saveReplay', 'setReplayBufferDurationSeconds'] as const;
/** These reach the element or the track that Program is using before they touch the project. */
const SOURCE_ACTIONS = ['toggleMediaPlayback', 'restartMediaPlayback', 'stopMediaPlayback', 'updateCaptureCursorMode'] as const;
const CAPTURE_ACTIONS = ['switchInputDevice', 'updateCameraAudioSettings', 'updateCameraCaptureSettings', 'toggleDesktopCaptureAudio'] as const;
/** With Studio Mode off these would stop a capture, or open a picker, before the edit itself is refused. */
const ON_AIR_SCENE_ACTIONS = ['deleteScenes', 'deleteActiveScene'] as const;
const ON_AIR_SOURCE_ACTIONS = [
  'removeSelectedSource', 'cutSelectedSource', 'pasteSource', 'duplicateSelectedSource', 'deleteLibrarySource',
  'addMedia', 'addSlideshow', 'addPresentation', 'addDroppedFiles', 'addSlideshowImage', 'addBrowserSource', 'addOnlineVideo', 'reuseSource', 'handleStageDoubleClick', 'editSelectedSource',
] as const;
const ON_AIR_CAPTURE_ACTIONS = [
  'openCapturePicker', 'openApplicationAudioPicker', 'openInputDevicePicker', 'addSystemAudioCapture', 'addDesktopCapture', 'chooseInputDevice',
] as const;

const REPEAT_MS = 2000;

export interface OperatorLock {
  /** Who holds the role, or null while this operator may use every control. */
  reason: string | null;
  /** `setProjectValue` for everything the operator can reach: refuses edits that would change what is live. */
  setProjectValue: SetProjectValue;
  /** Synchronous writes the studio makes itself, or for the operator who does hold the role. */
  runInternal: <T>(run: () => T) => T;
  /** Tells the operator who holds the role. */
  refuse: () => void;
  /** Whether this operator may use the controls now. Tells who holds the role if not. */
  mayControl: () => boolean;
  /** The features as this operator may use them; the same objects while unlocked. */
  protect: (features: WorkbenchDockFeatures, studioMode: boolean) => WorkbenchDockFeatures;
}

/** Keeps the operator at this machine from changing what is live while somebody else holds the Stream role. */
export function useOperatorLock({ reason, setProjectValue, setActionError }: {
  reason: string | null;
  setProjectValue: SetProjectValue;
  setActionError: (message: string) => void;
}): OperatorLock {
  // Pickers and hotkeys can finish after the role moved, so writes ask for the reason when they land.
  const reasonRef = useRef(reason);
  reasonRef.current = reason;
  const internal = useRef(0);
  const lastRefusal = useRef<{ reason: string; at: number } | null>(null);

  const refuse = useCallback(() => {
    const current = reasonRef.current;
    if (current === null) return;
    const now = Date.now();
    // Every message is a new notification, and a dragged fader would raise one per move.
    if (lastRefusal.current?.reason === current && now - lastRefusal.current.at < REPEAT_MS) return;
    lastRefusal.current = { reason: current, at: now };
    setActionError(current);
  }, [setActionError]);

  const mayControl = useCallback(() => {
    refuse();
    return reasonRef.current === null;
  }, [refuse]);

  const runInternal = useCallback(<T,>(run: () => T): T => {
    internal.current += 1;
    try { return run(); } finally { internal.current -= 1; }
  }, []);

  const gatedSetProjectValue = useCallback<SetProjectValue>((update, options) => {
    let refused = false;
    setProjectValue((current) => {
      const next = update(current);
      refused = next !== current && internal.current === 0 && reasonRef.current !== null && changesLiveControls(current, next);
      return refused ? current : next;
    }, options);
    if (refused) refuse();
  }, [refuse, setProjectValue]);

  const protect = useCallback((features: WorkbenchDockFeatures, studioMode: boolean): WorkbenchDockFeatures => {
    if (reasonRef.current === null) return features;
    const block = <T extends object>(target: T, names: readonly (keyof T)[]): T => ({
      ...target, ...Object.fromEntries(names.map((name) => [name, async () => { refuse(); }])),
    });
    const { sources, ndi } = features;
    return {
      ...features,
      workspace: block(features.workspace, WORKSPACE_ACTIONS),
      scenes: block(features.scenes, studioMode ? SCENE_ACTIONS : [...SCENE_ACTIONS, ...ON_AIR_SCENE_ACTIONS]),
      recording: block(features.recording, RECORDING_ACTIONS),
      streaming: block(features.streaming, STREAMING_ACTIONS),
      replayBuffer: block(features.replayBuffer, REPLAY_ACTIONS),
      capture: block(features.capture, studioMode ? CAPTURE_ACTIONS : [...CAPTURE_ACTIONS, ...ON_AIR_CAPTURE_ACTIONS]),
      sources: studioMode ? block(sources, SOURCE_ACTIONS) : {
        ...block(sources, [...SOURCE_ACTIONS, ...ON_AIR_SOURCE_ACTIONS]),
        // A press still selects; ending the drag at once keeps a later move from editing Program.
        handleStagePointerDown: (event, scene) => {
          sources.handleStagePointerDown(event, scene);
          sources.handleStagePointerUp(event);
        },
        handleStagePointerMove: (event) => { if (event.buttons & 1) refuse(); },
      },
      ndi: {
        ...ndi,
        // An owner is one of the host app's own outputs, which stay with this machine's operator.
        startSending: async (name, track, owner) => { if (owner === undefined) refuse(); else await ndi.startSending(name, track, owner); },
        stopSending: async (owner) => { if (owner === undefined) refuse(); else await ndi.stopSending(owner); },
      },
    };
  }, [refuse]);

  return useMemo(() => ({ reason, setProjectValue: gatedSetProjectValue, runInternal, refuse, mayControl, protect }), [reason, gatedSetProjectValue, runInternal, refuse, mayControl, protect]);
}
