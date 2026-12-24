import { useState } from 'react';
import type { PictureSize } from '@lumacast/media-model';
import type { StageProps } from '../stage-contract';
import { Framed } from './Framed';
import { useSize } from './hooks';
import { useStill } from './useStill';

export function PictureStage({ file, edit, ratio, locked, onEdit, onRatioCleared }: StageProps) {
  const [area, room] = useSize();
  const [natural, setNatural] = useState<PictureSize>({ width: 0, height: 0 });
  const { source } = useStill(file.id, Math.max(room.width, room.height));
  const size = file.width && file.height ? { width: file.width, height: file.height } : natural;
  return <div ref={area} className="flex min-h-0 flex-1 flex-col pb-5">
    <Framed source={size} edit={edit} ratio={ratio} locked={locked} onEdit={onEdit} onRatioCleared={onRatioCleared}>
      {() => source ? <img alt={file.name} src={source} draggable={false} className="size-full" /> : null}
    </Framed>
    {source && !size.width ? <img alt="" hidden src={source} onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} /> : null}
  </div>;
}
