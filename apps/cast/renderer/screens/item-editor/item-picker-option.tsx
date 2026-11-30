import type { ItemRef } from '@lumacast/composition';
import { Label, ListRow } from '@lumacast/ui';
import { ItemIcon } from '../../components/display/entity-icon';
import { useItemEditorScreen } from './screen-context';

export function ItemPickerOption({
  item,
  isCurrent,
  isHighlighted,
  onSelect,
  onHighlight,
}: {
  item: ReturnType<typeof useItemEditorScreen>['state']['pickerItems'][number];
  isCurrent: boolean;
  isHighlighted: boolean;
  onSelect: (itemRef: ItemRef) => void;
  onHighlight: () => void;
}) {
  function handleSelect() {
    onSelect(item.itemRef);
  }

  return (
    <ListRow
      as="button"
      density="compact"
      selected={isHighlighted}
      onClick={handleSelect}
      surfaceProps={{
        role: 'option',
        id: `item-editor-item-option-${item.itemRef.id}`,
        'aria-selected': isHighlighted,
        onMouseEnter: onHighlight,
      }}
    >
      <ListRow.Leading><ItemIcon entity={item.itemRef} /></ListRow.Leading>
      <ListRow.Content><Label.sm className="truncate">{item.title}</Label.sm></ListRow.Content>
      {isCurrent ? <ListRow.Trailing><Label.xs tone="muted">current</Label.xs></ListRow.Trailing> : null}
    </ListRow>
  );
}
