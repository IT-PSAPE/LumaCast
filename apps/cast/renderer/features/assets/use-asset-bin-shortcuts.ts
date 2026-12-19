import type { KeyboardEvent } from 'react';
import { useBinControls } from '@renderer/components/controls/bin-controls';
import { allowCollectionSelectionShortcut, consumeCollectionShortcut, getCollectionShortcut } from '@renderer/utils/collection-shortcuts';
import { useCollectionPanelShortcuts } from '@renderer/utils/use-collection-panel-shortcuts';

type PanelOptions = Parameters<typeof useCollectionPanelShortcuts>[0];

export function useAssetBinShortcuts(onSelectionKeyDown: (event: KeyboardEvent<HTMLElement>) => void, options: PanelOptions) {
  const { actions: { searchRef, onImport } } = useBinControls();
  const { handlePanelShortcut, ...panelProps } = useCollectionPanelShortcuts(options);

  function handleBinKeys(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target;
    if (event.defaultPrevented || !(target instanceof HTMLElement)
      || target.closest('input, textarea, select, button, [contenteditable="true"], [role="menu"], [role="menuitem"]')) return;

    if (handlePanelShortcut(event)) return;
    const shortcut = getCollectionShortcut(event);
    if (shortcut === 'search' || shortcut === 'import') {
      consumeCollectionShortcut(event, shortcut);
      if (event.repeat) return;
      if (shortcut === 'search') {
        searchRef.current?.focus();
        searchRef.current?.select();
      } else {
        onImport?.();
      }
      return;
    }
    if (allowCollectionSelectionShortcut(event)) onSelectionKeyDown(event);
  }
  return { handleBinKeys, panelProps };
}
