import type { Id } from '@lumacast/kernel';
import type { ItemRef, Slide } from '@lumacast/composition';

export interface ItemLike {
  id: Id;
  title: string;
  order?: number;
}

export interface ItemProps<T extends ItemLike> {
  item: T;
  itemRef: ItemRef;
  slides: Slide[];
  isSelected: boolean;
  isEditing: boolean;
  onRenameStarted?: () => void;
  isFirst: boolean;
  isLast: boolean;
  onOpen: (itemRef: ItemRef, event?: React.MouseEvent<HTMLElement>) => void;
  onRename: (itemRef: ItemRef, title: string) => void;
  onMove: (itemRef: ItemRef, direction: 'up' | 'down') => void;
  isMultiSelected?: boolean;
  actionItemRefs?: ItemRef[];
  onDeleteItems?: (itemRefs: readonly ItemRef[]) => void | Promise<void>;
  onMoveItems?: (itemRefs: readonly ItemRef[], direction: 'up' | 'down') => void | Promise<void>;
}
