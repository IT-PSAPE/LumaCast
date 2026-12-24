import type { Id } from '@lumacast/kernel';
import { ChoiceField } from './choice-field';
import type { SlideItem } from './use-slide-items';

/** An item and one of its slides. Picking an item picks its first slide. */
export function SlideFields({ items, itemId, slideId, onChange }: { items: readonly SlideItem[]; itemId: Id | null; slideId: Id | null; onChange: (itemId: Id, slideId: Id | null) => void }) {
  const item = items.find(({ id }) => id === itemId);
  return (
    <>
      <ChoiceField
        label="Item"
        value={item?.id}
        choices={items.map(({ id, name }) => ({ value: id, label: name }))}
        prompt="Choose an item"
        onChange={(id) => onChange(id, items.find((candidate) => candidate.id === id)?.slideIds[0] ?? null)}
      />
      {item && (
        <ChoiceField
          label="Slide"
          value={slideId}
          choices={item.slideIds.map((id, index) => ({ value: id, label: `Slide ${index + 1}` }))}
          onChange={(id) => onChange(item.id, id)}
        />
      )}
    </>
  );
}
