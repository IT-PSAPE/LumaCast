import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { ElementContextValue } from '../../types/element-context.types';

// The element value is published through three narrow contexts so consumers
// subscribe only to what they read:
//  - data:      element lists, drafts and the selected element (changes while dragging)
//  - selection: selected ids only (changes on click, not on drafts)
//  - actions:   stable callbacks (never changes identity)
// `useElements` re-merges all three for consumers that need the full shape.

export type ElementDataValue = Pick<ElementContextValue,
  | 'selectedElement' | 'effectiveElements' | 'baseElements' | 'draftElements'
  | 'elementDraft' | 'elementPayloadDraft' | 'lockAspectRatio' | 'isCanvasInteracting'
  | 'canUndo' | 'canRedo' | 'undoLabel' | 'redoLabel'>;

export type ElementSelectionIdsValue = Pick<ElementContextValue,
  'selectedElementId' | 'selectedElementIds' | 'primarySelectedElementId'>;

export type ElementActionsValue = Omit<ElementContextValue, keyof ElementDataValue | keyof ElementSelectionIdsValue>;

const ElementDataContext = createContext<ElementDataValue | null>(null);
const ElementSelectionIdsContext = createContext<ElementSelectionIdsValue | null>(null);
const ElementActionsContext = createContext<ElementActionsValue | null>(null);

export function ElementContextsProvider({ data, selectionIds, actions, children }: {
  data: ElementDataValue;
  selectionIds: ElementSelectionIdsValue;
  actions: ElementActionsValue;
  children: ReactNode;
}) {
  return (
    <ElementDataContext.Provider value={data}>
      <ElementSelectionIdsContext.Provider value={selectionIds}>
        <ElementActionsContext.Provider value={actions}>
          {children}
        </ElementActionsContext.Provider>
      </ElementSelectionIdsContext.Provider>
    </ElementDataContext.Provider>
  );
}

/** Element lists, drafts, inspector drafts and interaction state. Re-renders on every draft change. */
export function useElementData(): ElementDataValue {
  const ctx = useContext(ElementDataContext);
  if (!ctx) throw new Error('useElementData must be used within CanvasProvider');
  return ctx;
}

/** Selected element ids only. Does not re-render on draft or element-list changes. */
export function useSelectedElementIds(): ElementSelectionIdsValue {
  const ctx = useContext(ElementSelectionIdsContext);
  if (!ctx) throw new Error('useSelectedElementIds must be used within CanvasProvider');
  return ctx;
}

/** Stable element commands (identity never changes; each call uses the latest state). */
export function useElementActions(): ElementActionsValue {
  const ctx = useContext(ElementActionsContext);
  if (!ctx) throw new Error('useElementActions must be used within CanvasProvider');
  return ctx;
}

/** Full merged element value; re-renders when any slice changes. */
export function useElements(): ElementContextValue {
  const data = useContext(ElementDataContext);
  const selectionIds = useContext(ElementSelectionIdsContext);
  const actions = useContext(ElementActionsContext);
  if (!data || !selectionIds || !actions) throw new Error('useElements must be used within CanvasProvider');
  return useMemo(() => ({ ...data, ...selectionIds, ...actions }), [data, selectionIds, actions]);
}
