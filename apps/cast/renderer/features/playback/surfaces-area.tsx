import { Badge } from '@lumacast/ui';
import { useWorkbench } from '../../contexts/workbench-context';
import { ThumbnailGrid } from '../../components/layout/thumbnail-grid';
import { SURFACE_LABELS, SURFACE_ORDER, SURFACE_TONES } from './surface-constants';
import { Surface } from './surface';

export function SurfacesArea() {
  const {
    state: { programMode, programSingleSurface, programGridDensity },
  } = useWorkbench();

  if (programMode === 'single') {
    // Single mode names the surface in the header dropdown, so the cell
    // composes no label badge.
    return (
      <div className="flex w-full justify-center">
        <Surface kind={programSingleSurface} />
      </div>
    );
  }

  // Every cell is a 16:9 frame, so the rows of a layout are equally tall whichever feed lands in them. The grid gives
  // Program the full width and pairs the other two below it.
  const columnCount = programGridDensity;
  return (
    <ThumbnailGrid columns={columnCount} className="w-full">
      {SURFACE_ORDER.map((kind) => (
        <div key={kind} className={columnCount === 2 && kind === 'program' ? 'col-span-2' : undefined}>
          <Surface kind={kind} label={<Badge tone={SURFACE_TONES[kind]} variant="solid" size="sm" className="shadow-sm">{SURFACE_LABELS[kind]}</Badge>} />
        </div>
      ))}
    </ThumbnailGrid>
  );
}
