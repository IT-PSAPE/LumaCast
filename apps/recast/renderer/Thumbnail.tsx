import { cn } from '@lumacast/ui';
import { FileCsv, FileArchive, ImageSquare } from '@phosphor-icons/react';
import type { FileInfo, RecastApi } from '../shared/api';
import { useThumbnail } from './use-thumbnail';

/** What a file looks like, small. The caller gives it its size. */
export function Thumbnail({ api, file, version, className }: { api: RecastApi; file: FileInfo; version: number; className?: string }) {
  const found = useThumbnail(api, file, version);
  const sound = file.kind === 'sound' && !file.problem;
  return <span aria-hidden="true" className={cn('flex items-center justify-center overflow-hidden rounded-container bg-tertiary text-tertiary', sound && 'bg-brand-soft', className)}>
    {found && 'picture' in found
      ? <img src={found.picture} alt="" draggable={false} className={file.kind === 'pdf' ? 'h-5/6 object-contain' : 'size-full object-cover'} />
      : found ? <Peaks peaks={found.peaks} /> : <Glyph file={file} />}
  </span>;
}

function Peaks({ peaks }: { peaks: number[] }) {
  const loudest = Math.max(0.05, ...peaks);
  return <svg viewBox={`0 0 ${peaks.length * 4} 40`} preserveAspectRatio="none" className="h-3/5 w-11/12 fill-(--color-brand)">
    {peaks.map((peak, index) => {
      const height = Math.max(2, peak / loudest * 40);
      return <rect key={index} x={index * 4 + 1} y={(40 - height) / 2} width={2} height={height} />;
    })}
  </svg>;
}

function Glyph({ file }: { file: FileInfo }) {
  const className = 'size-icon-lg';
  if (file.kind === 'data') return <FileCsv className={className} />;
  if (file.problem?.code === 'damaged-picture' || file.problem?.code === 'picture-too-large') return <ImageSquare className={className} />;
  // While a picture is on its way the plain ground is enough.
  return file.problem || file.kind === 'other' || file.id === 'opening' ? <FileArchive className={className} /> : null;
}
