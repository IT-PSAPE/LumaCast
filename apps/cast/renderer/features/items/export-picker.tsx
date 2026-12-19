import { useState } from 'react';
import type { Id } from '@lumacast/kernel';
import { Accordion, Button, Checkbox } from '@lumacast/ui';
import type { ExportGroup, ExportKind, ExportPicks } from './bundle-export';

const FIRST_PAGE = 10;

/**
 * One row per kind: its checkbox picks the whole kind, the row opens it to
 * pick single items. On a page the rows sit in a card; in a dialog they run
 * edge to edge on the dialog's own 16 px sides.
 */
export function ExportPicker({ groups, picks, onToggleItem, onSetKind, placement, defaultOpen = [] }: {
  groups: readonly ExportGroup[];
  picks: ExportPicks;
  onToggleItem: (kind: ExportKind, id: Id) => void;
  onSetKind: (group: ExportGroup, picked: boolean) => void;
  placement: 'page' | 'dialog';
  defaultOpen?: ExportKind[];
}) {
  const accordion = (
    <Accordion
      variant="bordered"
      size="md"
      chevron="trailing"
      inset={placement === 'dialog' ? 'dialog' : 'default'}
      defaultValue={defaultOpen}
    >
      {groups.map((group) => (
        <KindRow
          key={group.kind}
          group={group}
          picked={picks[group.kind]}
          onToggleItem={onToggleItem}
          onSetKind={onSetKind}
          className={placement === 'page' ? 'first:border-t-0 last:border-b-0' : 'first:border-t-0'}
        />
      ))}
    </Accordion>
  );
  if (placement === 'dialog') return accordion;
  return <div className="overflow-hidden rounded-container border border-primary">{accordion}</div>;
}

function KindRow({ group, picked, onToggleItem, onSetKind, className }: {
  group: ExportGroup;
  picked: ReadonlySet<Id>;
  onToggleItem: (kind: ExportKind, id: Id) => void;
  onSetKind: (group: ExportGroup, picked: boolean) => void;
  className?: string;
}) {
  const [shown, setShown] = useState(FIRST_PAGE);
  const all = group.items.length > 0 && group.items.every((item) => picked.has(item.id));
  const some = !all && group.items.some((item) => picked.has(item.id));
  const hidden = group.items.length - shown;
  return (
    <Accordion.Item value={group.kind} className={className}>
      <Accordion.Header>
        <Accordion.Leading>
          <Checkbox
            checked={all}
            indeterminate={some}
            onCheckedChange={() => onSetKind(group, !all)}
            aria-label={`All ${group.label.toLowerCase()}`}
          />
        </Accordion.Leading>
        <span className="text-label-md text-primary">{group.label}</span>
      </Accordion.Header>
      <Accordion.Panel>
        <div className="flex flex-col items-start gap-3">
          {group.items.slice(0, shown).map((item) => (
            <Checkbox
              key={item.id}
              checked={picked.has(item.id)}
              onCheckedChange={() => onToggleItem(group.kind, item.id)}
              label={item.name || 'Untitled'}
            />
          ))}
          {hidden > 0 ? (
            <Button size="sm" onClick={() => setShown(group.items.length)}>Show {hidden} more</Button>
          ) : null}
        </div>
      </Accordion.Panel>
    </Accordion.Item>
  );
}
