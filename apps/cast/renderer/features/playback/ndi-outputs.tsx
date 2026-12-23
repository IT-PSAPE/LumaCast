import { useMemo } from 'react';
import type { NdiOutputName } from '@lumacast/protocol';
import { useShowScene } from '../../contexts/canvas/canvas-context';
import { withoutLayers, type OutputChannel } from '../../contexts/output-channels';
import { useNavigation } from '../../contexts/navigation-context';
import { useOverlayStandbyStore } from '../../contexts/overlay-standby-store';
import { useNdiGpuScenePublisher } from './ndi-gpu-scene-publisher';
import { useProgramOutput } from './use-program-output';
import { useLiveBindingValue, useProgramBindingValue, useStageBindingValue, useStageScene } from './use-stage-scene';
import { buildNdiTakeScopeKey } from '../../utils/ndi-take-correlation';

export interface NdiChannel extends OutputChannel {
  destination: { kind: 'ndi'; sender: NdiOutputName };
}

/** Publishes each channel's feed to its NDI sender. */
export function NdiOutputs({ channels }: { channels: readonly NdiChannel[] }) {
  return channels.map((channel) => {
    const key = `${channel.id}:${channel.input}`;
    if (channel.input === 'show-preview') return <PreviewSender key={key} channel={channel} />;
    if (channel.input === 'show-stage') return <StageSender key={key} channel={channel} />;
    return <ProgramSender key={key} channel={channel} />;
  });
}

function ProgramSender({ channel }: { channel: NdiChannel }) {
  const { currentOutputPlaylistEntryId, currentOutputItemRef } = useNavigation();
  const { scene } = useProgramOutput();
  const visible = useMemo(() => withoutLayers(scene, channel.hiddenLayers), [channel.hiddenLayers, scene]);
  const outputScopeKey = buildNdiTakeScopeKey(currentOutputPlaylistEntryId, currentOutputItemRef);
  const standbyImages = useOverlayStandbyStore((state) => state.images);
  useNdiGpuScenePublisher(channel.destination.sender, 'program', true, visible, useProgramBindingValue(visible), outputScopeKey, standbyImages);
  return null;
}

function PreviewSender({ channel }: { channel: NdiChannel }) {
  const scene = useShowScene();
  useNdiGpuScenePublisher(channel.destination.sender, 'stage', true, scene, useLiveBindingValue(scene), null);
  return null;
}

function StageSender({ channel }: { channel: NdiChannel }) {
  const scene = useStageScene();
  useNdiGpuScenePublisher(channel.destination.sender, 'stage', true, scene, useStageBindingValue(scene), null);
  return null;
}
