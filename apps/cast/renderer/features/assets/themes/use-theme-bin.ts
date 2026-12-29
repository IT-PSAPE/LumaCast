import { useCallback, useMemo } from 'react';
import type { EditorThemeSource } from '@lumacast/canvas';
import type { ThemeOwnerType } from '@lumacast/composition';
import { useThemeEditor } from '../../../contexts/asset-editor/asset-editor-context';
import { useCast } from '../../../contexts/app-context';
import { useNavigation } from '../../../contexts/navigation-context';
import { filterByText } from '../../../utils/filter-by-text';
import { compareByKey, useThemeBinSort, type BinSort, type BinTabSortKey } from '../../../hooks/use-bin-sort';
import { useBinControls } from '@renderer/components/controls/bin-controls';
import { readableError, wasErrorShown } from '@renderer/runtime/readable-error';

export interface ThemeBinSection {
  type: ThemeOwnerType;
  label: string;
  themes: EditorThemeSource[];
}

// #219 item-model refactor decision D2: theme/item compatibility is now
// structural — a theme applied via the bin's quick-apply click only ever
// targets the current item when its type matches the family of the section
// the clicked theme lives in. Because the bin renders every family at once,
// the owning family is resolved from the theme id (ids are unique across
// families), never from a single active family.
export function useThemeBin() {
  const { themesByType, applyThemeToTarget } = useThemeEditor();
  const { setStatusText } = useCast();
  const { currentItemRef } = useNavigation();
  const { sort } = useThemeBinSort();
  const { state: { searchValue } } = useBinControls();

  const sections = useMemo<ThemeBinSection[]>(() => (
    // Lyrics lead every grouped listing; presentations follow.
    [
      {
        type: 'lyric',
        label: 'Lyrics',
        themes: filterAndSortThemes(themesByType.lyric, searchValue, sort),
      },
      {
        type: 'presentation',
        label: 'Presentations',
        themes: filterAndSortThemes(themesByType.presentation, searchValue, sort),
      },
    ]
  ), [searchValue, sort, themesByType]);

  const handleApplyTheme = useCallback(async (theme: EditorThemeSource) => {
    const owningType = themesByType.presentation.some((candidate) => candidate.id === theme.id)
      ? 'presentation'
      : themesByType.lyric.some((candidate) => candidate.id === theme.id) ? 'lyric' : null;
    if (!owningType || !currentItemRef || currentItemRef.type !== owningType) return;
    try {
      await applyThemeToTarget(theme.id, { type: 'item', itemRef: currentItemRef });
    } catch (error) {
      if (!wasErrorShown(error)) setStatusText(`Failed to apply theme: ${readableError(error)}`);
    }
  }, [applyThemeToTarget, currentItemRef, setStatusText, themesByType]);

  return {
    sections,
    handleApplyTheme,
  };
}

function filterAndSortThemes(
  themes: EditorThemeSource[],
  searchValue: string,
  sort: BinSort<BinTabSortKey>,
): EditorThemeSource[] {
  const filtered = filterByText(themes, searchValue, (t) => [t.name]);
  const direction = sort.direction === 'asc' ? 1 : -1;
  return [...filtered].sort((a, b) => direction * compareByKey(a, b, sort.key, (item) => item.name));
}
