import type { ItemRef, ItemType } from '@lumacast/composition';
import { MusicNote, PresentationChart } from '@phosphor-icons/react';
import { cn } from '@lumacast/ui';

interface ItemIconProps {
  entity: Pick<ItemRef, 'type'> | ItemType;
  className?: string;
}

export function ItemIcon({ entity, className }: ItemIconProps) {
  const entityType = typeof entity === 'string' ? entity : entity.type;
  const iconClassName = cn('size-icon-sm', className);

  if (entityType === 'lyric') {
    return <MusicNote className={iconClassName} />;
  }
  return <PresentationChart className={iconClassName} />;
}
