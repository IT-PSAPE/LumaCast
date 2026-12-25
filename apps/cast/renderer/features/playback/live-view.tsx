import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getVideoPoolStats } from '@lumacast/canvas';
import { isStreamInput, useOutputChannels, useOutputChannelsStore, type OutputChannelEntry } from '../../contexts/output-channels';
import { useStreamControl } from '../../contexts/stream-control';
import { hasProgramSceneVideo } from '../../rendering/scene-video-playback';
import { registerLiveView, type LiveViewAnswer } from '../../rendering/live-view';
import { useProgramOutput } from './use-program-output';
import { useProgramBindingValue, useStageBindingValue, useStageScene } from './use-stage-scene';

// What is on air at one moment, for an agent that asks. The reader is mounted
// for one read and gone again, so following Program costs nothing in between.

interface Question { id: number; answer: LiveViewAnswer }

const INPUT_NAMES: Readonly<Record<OutputChannelEntry['channel']['input'], string>> = {
  'show-program': 'Program', 'show-preview': 'Preview', 'show-stage': 'Stage', 'stream-program': 'Stream Program', 'stream-preview': 'Stream Preview',
};

let questions = 0;

function describeOutput({ channel, status }: OutputChannelEntry): object {
  const { id, name, input, destination, hiddenLayers } = channel;
  return {
    id, name, shows: INPUT_NAMES[input],
    ...(hiddenLayers.length > 0 && { leavesOut: hiddenLayers }),
    goesTo: destination.kind === 'display' ? { kind: 'display', name: destination.displayName } : { kind: destination.kind },
    on: status.kind !== 'off', status: status.kind,
    ...(status.kind === 'unavailable' && { error: status.message ?? status.reason }),
    ...(status.missedFrames && { missedFrames: status.missedFrames }),
  };
}

/** A video on Program counts, playing or not: it can go on any moment. So does any player that runs, and a Stream that is on, with or without a video. */
function isVideoLive(): boolean {
  const { layerHeldCount, layerPlayingCount, detachedPlayingCount } = getVideoPoolStats();
  if (hasProgramSceneVideo() || layerHeldCount + layerPlayingCount + detachedPlayingCount > 0) return true;
  if (Object.values(useStreamControl.getState().live?.channels ?? {}).some((state) => state !== 'off')) return true;
  const { channels, activeIds } = useOutputChannelsStore.getState();
  return channels.some(({ id, input }) => activeIds.has(id) && isStreamInput(input));
}

function LiveViewReader({ onRead }: { onRead: LiveViewAnswer }) {
  const program = useProgramOutput().scene;
  const programBinding = useProgramBindingValue(program);
  const stage = useStageScene();
  const stageBinding = useStageBindingValue(stage);
  const outputs = useOutputChannels();
  const read = useRef(false);
  useEffect(() => {
    if (read.current) return;
    read.current = true;
    onRead({
      program: { scene: program, binding: programBinding },
      stage: { scene: stage, binding: stageBinding },
      outputs: outputs.map(describeOutput),
    });
  }, [onRead, outputs, program, programBinding, stage, stageBinding]);
  return null;
}

export function LiveViewHost() {
  const [waiting, setWaiting] = useState<readonly Question[]>([]);
  useLayoutEffect(() => registerLiveView({
    isVideoLive,
    ask: (answer) => {
      questions += 1;
      const question = { id: questions, answer };
      setWaiting((current) => [...current, question]);
    },
  }), []);
  const [next] = waiting;
  if (!next) return null;
  return <LiveViewReader key={next.id} onRead={(view) => {
    setWaiting((current) => current.filter(({ id }) => id !== next.id));
    next.answer(view);
  }} />;
}
