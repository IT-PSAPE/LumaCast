import type { ItemRef } from '@lumacast/composition';
import { useCast } from '../../contexts/app-context';
import { useNavigationActions } from '../../contexts/navigation-context';
import { castApi, reportCastError } from '@renderer/runtime/cast-gateway';

export function useDuplicateItem(itemRef: ItemRef, title: string) {
  const { mutatePatch, setStatusText } = useCast();
  const { browseItem } = useNavigationActions();

  const duplicableType = itemRef.type;

  return async function handleDuplicate() {
    try {
      const result = await castApi.duplicateItem({ type: duplicableType, id: itemRef.id });
      await mutatePatch(async () => result.patch);
      browseItem({ type: duplicableType, id: result.itemId });
      setStatusText(`Duplicated "${title}"`);
    } catch (error) {
      reportCastError(`Duplicate "${title}"`, error);
    }
  };
}
