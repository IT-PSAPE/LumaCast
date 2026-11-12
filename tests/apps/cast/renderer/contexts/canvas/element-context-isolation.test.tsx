import { act, cleanup, render } from '@testing-library/react';
import { useMemo, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SlideElement } from '@lumacast/composition';
import type { ElementContextValue } from '../../../../../../apps/cast/renderer/types/element-context.types';
import {
  ElementContextsProvider, useElementActions, useElementData, useElements, useSelectedElementIds,
  type ElementActionsValue, type ElementDataValue, type ElementSelectionIdsValue,
} from '../../../../../../apps/cast/renderer/contexts/canvas/element-contexts';
import { useStableActions } from '../../../../../../apps/cast/renderer/contexts/use-stable-actions';

// Element data, selected ids and actions are published through separate
// contexts: a draft change must not re-render actions/selection consumers and a
// selection change must not re-render data consumers.

const renders = { actions: 0, ids: 0, data: 0, merged: 0 };
let latestActions: ElementActionsValue | null = null;
let latestMerged: ElementContextValue | null = null;
let controls: { setDraftX: (x: number) => void; setSelected: (ids: string[]) => void } | null = null;
const onDelete = vi.fn();

function el(x: number): SlideElement {
  return { id: 'a', x } as unknown as SlideElement;
}

function Provider({ children }: { children: React.ReactNode }) {
  const [x, setX] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  controls = { setDraftX: setX, setSelected };
  // Memoised per slice, like the real provider.
  const data = useMemo(() => ({ effectiveElements: [el(x)], baseElements: [], draftElements: {}, selectedElement: null, elementDraft: null, elementPayloadDraft: null, lockAspectRatio: false, isCanvasInteracting: false }) as ElementDataValue, [x]);
  const ids = useMemo(() => ({ selectedElementIds: selected, selectedElementId: selected[0] ?? null, primarySelectedElementId: selected[0] ?? null }) as ElementSelectionIdsValue, [selected]);
  // Closure reads the current x, like the real provider's operations do.
  const actions = useStableActions({ deleteSelected: () => onDelete(x), undo: vi.fn() } as unknown as ElementActionsValue);
  return <ElementContextsProvider data={data} selectionIds={ids} actions={actions}>{children}</ElementContextsProvider>;
}

function ActionsConsumer() { latestActions = useElementActions(); renders.actions += 1; return null; }
function IdsConsumer() { useSelectedElementIds(); renders.ids += 1; return null; }
function DataConsumer() { useElementData(); renders.data += 1; return null; }
function MergedConsumer() { latestMerged = useElements(); renders.merged += 1; return null; }

function mount() {
  for (const key of Object.keys(renders) as (keyof typeof renders)[]) renders[key] = 0;
  onDelete.mockClear();
  return render(
    <Provider>
      <ActionsConsumer />
      <IdsConsumer />
      <DataConsumer />
      <MergedConsumer />
    </Provider>,
  );
}

afterEach(cleanup);

describe('element context isolation', () => {
  it('does not re-render actions or selection consumers when element data changes', () => {
    mount();
    const before = { ...renders };
    act(() => controls!.setDraftX(40));
    expect(renders.data).toBeGreaterThan(before.data);
    expect(renders.merged).toBeGreaterThan(before.merged);
    expect(renders.actions).toBe(before.actions);
    expect(renders.ids).toBe(before.ids);
    expect(latestMerged!.effectiveElements[0].x).toBe(40);
  });

  it('does not re-render data or actions consumers when only the selection changes', () => {
    mount();
    const before = { ...renders };
    act(() => controls!.setSelected(['a']));
    expect(renders.ids).toBeGreaterThan(before.ids);
    expect(renders.merged).toBeGreaterThan(before.merged);
    expect(renders.data).toBe(before.data);
    expect(renders.actions).toBe(before.actions);
    expect(latestMerged!.selectedElementIds).toEqual(['a']);
    expect(latestMerged!.primarySelectedElementId).toBe('a');
  });

  it('keeps action identity stable and calls the latest closure', () => {
    mount();
    const first = latestActions!;
    const firstDelete = first.deleteSelected;
    act(() => controls!.setDraftX(7));
    expect(latestActions).toBe(first);
    expect(latestActions!.deleteSelected).toBe(firstDelete);
    firstDelete();
    expect(onDelete).toHaveBeenCalledWith(7);
  });

  it('merges all slices for useElements consumers', () => {
    mount();
    expect(latestMerged).toMatchObject({ lockAspectRatio: false, selectedElementIds: [] });
    expect(typeof latestMerged!.deleteSelected).toBe('function');
    expect(latestMerged!.undo).toBe(latestActions!.undo);
  });

  it('throws outside a provider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<ActionsConsumer />)).toThrow('useElementActions must be used within CanvasProvider');
    expect(() => render(<MergedConsumer />)).toThrow('useElements must be used within CanvasProvider');
    spy.mockRestore();
  });
});
