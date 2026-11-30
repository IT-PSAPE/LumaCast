import { FilmStrip, FlowArrow, Image, Prohibit, Rectangle, SpeakerHigh, Stack, XCircle } from '@phosphor-icons/react';
import type { ComponentProps } from 'react';
import type { Id } from '@lumacast/kernel';
import type { MediaAsset } from '@lumacast/composition';
import type { Cue } from '@lumacast/automation';

type IconProps = Omit<ComponentProps<typeof XCircle>, 'ref'>;

export function MacroIcon(props: IconProps) {
  return <FlowArrow {...props} />;
}

export function CueIcon({
  cue,
  mediaAssets,
  ...props
}: IconProps & {
  cue: Cue;
  mediaAssets: Pick<MediaAsset, 'id' | 'type'>[];
}) {
  switch (cue.kind) {
    case 'overlay.activate':
      return <Stack {...props} />;
    case 'stage.set':
      return <Rectangle {...props} />;
    case 'audio.arm':
      return <SpeakerHigh {...props} />;
    case 'video.arm':
      return <FilmStrip {...props} />;
    case 'mediaLayer.set': {
      const id = (cue.payload as { assetId?: Id }).assetId;
      const asset = mediaAssets.find((entry) => entry.id === id);
      return asset?.type === 'video' ? <FilmStrip {...props} /> : <Image {...props} />;
    }
    case 'flow.lifecycle':
      return <Prohibit {...props} />;
    case 'overlay.clear':
    case 'overlay.clearAll':
    case 'stage.clear':
    case 'video.clear':
    case 'audio.clear':
    case 'layer.clear':
    case 'layer.clearAll':
      return <XCircle {...props} />;
  }

  return renderUnhandledCueIcon(cue.kind, props);
}

function renderUnhandledCueIcon(_kind: never, props: IconProps) {
  return <XCircle {...props} />;
}
