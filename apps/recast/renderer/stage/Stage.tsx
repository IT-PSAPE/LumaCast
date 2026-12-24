import { CircleNotch } from '@lumacast/ui';
import type { StageProps } from '../stage-contract';
import { DataTable } from './DataTable';
import { MediaStage } from './MediaStage';
import { PdfPages } from './PdfPages';
import { PictureStage } from './PictureStage';
import { Problem } from './Problem';

/**
 * The middle of the window. It owns the space at the sides and below the picture; the space above, under the row
 * of open files, belongs to the window. Pages and tables run to the bottom edge and scroll there.
 */
export function Stage(props: StageProps) {
  return <div className="flex size-full min-h-0 min-w-0 flex-col overflow-hidden px-6 max-[899px]:px-4"><Contents {...props} /></div>;
}

function Contents(props: StageProps) {
  const { file, opening, choices } = props;
  if (opening) return <div role="status" className="flex flex-1 flex-col items-center justify-center gap-3 pb-5 text-body-md text-tertiary">
    <CircleNotch aria-hidden className="size-6 motion-safe:animate-spin" />Opening
  </div>;
  if (file.problem || file.kind === 'other') return <div className="flex min-h-0 flex-1 flex-col pb-5"><Problem {...props} /></div>;
  // A file found again in another place can keep its id and be different inside.
  const key = [file.id, file.bytes, file.duration, file.width, file.pages].join(':');
  const shown = choices.kind === 'archive' ? { ...props, locked: true } : props;
  if (file.kind === 'picture') return <PictureStage key={key} {...shown} />;
  if (file.kind === 'pdf') return <PdfPages key={key} {...shown} />;
  if (file.kind === 'data') return <DataTable key={key} {...shown} />;
  return <MediaStage key={key} {...shown} />;
}
