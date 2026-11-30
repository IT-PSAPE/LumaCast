import { CaretDown } from '@phosphor-icons/react';
import { Checkbox, Label, ListRow, Paragraph } from '@lumacast/ui';

export function AdvancedDisclosure({
  open,
  onToggle,
  extras,
  onChange,
}: {
  open: boolean;
  onToggle: () => void;
  extras: { includeAllThemes: boolean; includeOverlays: boolean; includeStages: boolean };
  onChange: (flag: 'includeAllThemes' | 'includeOverlays' | 'includeStages', value: boolean) => void;
}) {
  return (
    <div className="rounded-control border border-primary bg-secondary">
      <ListRow as="button" aria-expanded={open} onClick={onToggle}>
        <ListRow.Content><Label.xs tone="muted" className="uppercase">Advanced</Label.xs></ListRow.Content>
        <ListRow.Trailing><CaretDown className={`size-icon-sm transition-transform ${open ? 'rotate-180' : ''}`} /></ListRow.Trailing>
      </ListRow>
      {open ? (
        <div className="flex flex-col gap-2 border-t border-secondary px-3 py-2">
          <Paragraph.xs tone="muted">
            By default, only themes used by selected items are bundled. Toggle on to include unused workspace assets.
          </Paragraph.xs>
          <Checkbox checked={extras.includeAllThemes} onCheckedChange={(v) => onChange('includeAllThemes', v)} label="Include all themes" />
          <Checkbox checked={extras.includeOverlays} onCheckedChange={(v) => onChange('includeOverlays', v)} label="Include overlays" />
          <Checkbox checked={extras.includeStages} onCheckedChange={(v) => onChange('includeStages', v)} label="Include page layouts (stages)" />
        </div>
      ) : null}
    </div>
  );
}
