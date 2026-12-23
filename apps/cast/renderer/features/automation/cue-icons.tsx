import {
  Broadcast, Eraser, Eye, EyeSlash, FilmSlate, FilmStrip, FlowArrow, Image, Monitor, Prohibit,
  SkipBack, SkipForward, SpeakerHigh, SpeakerSlash, Stack, StopCircle, Timer,
} from '@phosphor-icons/react';
import type { ComponentProps } from 'react';
import type { Id } from '@lumacast/kernel';
import type { MediaAsset } from '@lumacast/composition';
import type { Cue } from '@lumacast/automation';
import { ArrowRight, ClockCounterClockwise } from '@lumacast/ui';

type IconProps = Omit<ComponentProps<typeof FlowArrow>, 'ref'>;

export function AutomationIcon(props: IconProps) {
  return <FlowArrow {...props} />;
}

export function CueIcon({
  cue,
  mediaAssets,
  ...props
}: IconProps & {
  cue: Pick<Cue, 'kind' | 'payload'>;
  mediaAssets: Pick<MediaAsset, 'id' | 'type'>[];
}) {
  switch (cue.kind) {
    case 'overlay.activate':
      return <Stack {...props} />;
    case 'stage.set':
      return <Monitor {...props} />;
    case 'audio.arm':
    case 'source.unmute':
      return <SpeakerHigh {...props} />;
    case 'video.arm':
      return <FilmStrip {...props} />;
    case 'mediaLayer.set': {
      const id = (cue.payload as { assetId?: Id }).assetId;
      const asset = mediaAssets.find((entry) => entry.id === id);
      return asset?.type === 'video' ? <FilmStrip {...props} /> : <Image {...props} />;
    }
    case 'slide.next':
      return <SkipForward {...props} />;
    case 'slide.previous':
      return <SkipBack {...props} />;
    case 'slide.show':
      return <ArrowRight {...props} />;
    case 'timer.start':
    case 'timer.pause':
    case 'timer.reset':
      return <Timer {...props} />;
    case 'scene.show':
      return <FilmSlate {...props} />;
    case 'source.show':
      return <Eye {...props} />;
    case 'source.hide':
      return <EyeSlash {...props} />;
    case 'source.mute':
      return <SpeakerSlash {...props} />;
    case 'output.start':
      return <Broadcast {...props} />;
    case 'output.stop':
      return <StopCircle {...props} />;
    case 'replay.save':
      return <ClockCounterClockwise {...props} />;
    case 'flow.lifecycle':
      return <Prohibit {...props} />;
    case 'overlay.clear':
    case 'overlay.clearAll':
    case 'stage.clear':
    case 'video.clear':
    case 'audio.clear':
    case 'layer.clear':
    case 'layer.clearAll':
      return <Eraser {...props} />;
  }

  return renderUnhandledCueIcon(cue.kind, props);
}

function renderUnhandledCueIcon(_kind: never, props: IconProps) {
  return <Eraser {...props} />;
}
