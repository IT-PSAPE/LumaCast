import { pluralize } from './import-export-shared';
import { Button } from '@lumacast/ui';

export function WorkspaceCard({
  itemCount,
  playlistCount,
  onExport,
  disabled,
  inFlight,
}: {
  itemCount: number;
  playlistCount: number;
  onExport: () => void;
  disabled: boolean;
  inFlight: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-control border border-primary bg-secondary p-3">
      <div className="flex flex-col gap-0.5">
        <div className="text-label-sm text-primary">Export entire workspace</div>
        <div className="text-body-sm text-tertiary">
          {pluralize(itemCount, 'item', 'items')}
          {playlistCount > 0 && <> · {pluralize(playlistCount, 'playlist', 'playlists')}</>}
          {' · includes themes, overlays, and page layouts. Media files are linked and may need relinking on another computer.'}
        </div>
      </div>
      <Button onClick={onExport} disabled={disabled}>
        {inFlight ? 'Exporting…' : 'Export workspace'}
      </Button>
    </div>
  );
}
