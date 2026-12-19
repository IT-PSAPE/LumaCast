// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchPanelLayout } from '../../../apps/cast/renderer/components/layout/panel-split/use-workbench-panel-layout';
import { SplitPanel, usePanelRoute } from '../../../apps/cast/renderer/components/layout/panel-split/split-panel';
import { fromSplitLayout, toSplitLayout, toSplitPanes, type SplitDefinition } from '../../../apps/cast/renderer/components/layout/panel-split/workbench-panel-layout';

const key = 'lumacast.workbench-layout.v1';
const definition: SplitDefinition = {
  id: 'editor',
  orientation: 'horizontal',
  paneOrder: ['tools', 'main'],
  fillPaneId: 'main',
  panes: {
    tools: { id: 'tools', defaultSize: 240, minSize: 160, maxSize: 360, collapsible: true, snap: true },
    main: { id: 'main', defaultSize: 600, minSize: 300, maxSize: 1200, collapsible: false, snap: false },
  },
};
const other = { ...definition, id: 'other' };
const initial = {
  tools: { size: 240, collapsed: false, restoreSize: 240 },
  main: { size: 600, collapsed: false, restoreSize: 600 },
};

beforeEach(() => window.localStorage.clear());
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.localStorage.clear(); });

describe('workbench panel layout', () => {
  it('adapts pane definitions and persisted layout without retaining obsolete panes', () => {
    expect(toSplitPanes(definition)).toEqual([
      expect.objectContaining({ id: 'tools', snap: true, unmountWhenCollapsed: true, fill: false }),
      expect.objectContaining({ id: 'main', snap: false, unmountWhenCollapsed: true, fill: true }),
    ]);
    const state = fromSplitLayout({ ...initial, old: initial.tools }, definition);
    expect(state).toEqual({ panes: {
      tools: { size: 240, visible: true, lastVisibleSize: 240 },
      main: { size: 600, visible: true, lastVisibleSize: 600 },
    } });
    expect(toSplitLayout(state)).toEqual(initial);
    expect(fromSplitLayout({ tools: initial.tools }, definition).panes).not.toHaveProperty('main');
  });

  it('collapses and restores a registered pane and hydrates committed changes', () => {
    const { result, unmount } = renderHook(() => useWorkbenchPanelLayout());
    expect(result.current.isPanelVisible('unknown', 'tools')).toBe(true);
    expect(toSplitLayout(result.current.getSplitLayout(definition))).toEqual(initial);
    act(() => { result.current.togglePanel('unknown', 'tools'); result.current.registerSplit(definition); result.current.togglePanel('editor', 'missing'); });
    expect(window.localStorage.getItem(key)).toBeNull();
    act(() => result.current.togglePanel('editor', 'tools'));
    expect(result.current.isPanelVisible('editor', 'tools')).toBe(false);
    expect(JSON.parse(window.localStorage.getItem(key)!).version).toBe(3);
    unmount();
    const restored = renderHook(() => useWorkbenchPanelLayout());
    expect(restored.result.current.isPanelVisible('editor', 'tools')).toBe(false);
    act(() => { restored.result.current.registerSplit(definition); restored.result.current.togglePanel('editor', 'tools'); });
    expect(toSplitLayout(restored.result.current.getSplitLayout(definition))).toEqual(initial);
    act(() => restored.result.current.togglePanel('editor', 'main'));
    expect(restored.result.current.isPanelVisible('editor', 'main')).toBe(true);
  });

  it.each(['not json', 'null', '{"version":2,"layouts":{}}', '{"version":3,"layouts":null}', '{"version":3,"layouts":{"editor":null}}', '{"version":3,"layouts":{"editor":{"panes":null}}}', '{"version":3,"layouts":{"editor":{"panes":{"tools":null}}}}', '{"version":3,"layouts":{"editor":{"panes":{"tools":{"size":1}}}}}'])(
    'recovers from invalid stored layout %s', (raw) => {
      window.localStorage.setItem(key, raw);
      const { result } = renderHook(() => useWorkbenchPanelLayout());
      expect(toSplitLayout(result.current.getSplitLayout(definition))).toEqual(initial);
    },
  );

  it('continues using the layout when browser storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('storage denied'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota exceeded'); });
    const { result } = renderHook(() => useWorkbenchPanelLayout());
    act(() => { result.current.registerSplit(definition); result.current.togglePanel('editor', 'tools'); });
    expect(result.current.isPanelVisible('editor', 'tools')).toBe(false);
    act(() => result.current.togglePanel('editor', 'tools'));
    expect(result.current.isPanelVisible('editor', 'tools')).toBe(true);
  });

  it('keeps live changes in memory and persists only the final split change', () => {
    const { result } = renderHook(() => useWorkbenchPanelLayout());
    const resized = { ...initial, tools: { ...initial.tools, size: 300, restoreSize: 300 } };
    act(() => result.current.applySplitLayout({ definition, layout: resized, meta: { phase: 'live', reason: 'drag' } }));
    expect(toSplitLayout(result.current.getSplitLayout(definition))).toEqual(resized);
    expect(result.current.committedLayouts).toEqual({});
    expect(window.localStorage.getItem(key)).toBeNull();
    act(() => result.current.applySplitLayout({ definition, layout: resized, meta: { phase: 'commit', reason: 'drag' } }));
    expect(result.current.committedLayouts).toEqual(result.current.liveLayouts);
    expect(JSON.parse(window.localStorage.getItem(key)!).layouts.editor.panes.tools.size).toBe(300);
  });

  it('resizes from measured sizes, ignores unrelated gestures and commits at drag end', () => {
    const { result } = renderHook(() => useWorkbenchPanelLayout());
    act(() => {
      result.current.updateDrag({ definition, pointerPosition: 100 });
      result.current.endDrag({ splitId: 'editor' });
      result.current.startDrag({ definition, handleIndex: 0, pointerPosition: 100, paneSizes: { tools: 260, main: 580 } });
    });
    expect(toSplitLayout(result.current.getSplitLayout(definition)).tools.size).toBe(260);
    act(() => {
      result.current.updateDrag({ definition: other, pointerPosition: 150 });
      result.current.endDrag({ splitId: 'other' });
    });
    expect(window.localStorage.getItem(key)).toBeNull();
    act(() => result.current.updateDrag({ definition, pointerPosition: 130 }));
    expect(toSplitLayout(result.current.getSplitLayout(definition)).tools.size).toBe(290);
    act(() => result.current.endDrag({ splitId: 'editor' }));
    expect(JSON.parse(window.localStorage.getItem(key)!).layouts.editor.panes.tools.size).toBe(290);
    act(() => result.current.startDrag({ definition, handleIndex: 0, pointerPosition: 0, paneSizes: { tools: 900, main: NaN } }));
    expect(toSplitLayout(result.current.getSplitLayout(definition)).tools.size).toBe(360);
    act(() => result.current.togglePanel('editor', 'tools'));
    act(() => result.current.endDrag({ splitId: 'editor' }));
    expect(result.current.isPanelVisible('editor', 'tools')).toBe(false);
  });

  it('fits the fill pane to its container and avoids redundant writes', () => {
    const write = vi.spyOn(Storage.prototype, 'setItem');
    const { result } = renderHook(() => useWorkbenchPanelLayout());
    act(() => result.current.syncToContainer({ definition, size: 1000 }));
    expect(toSplitLayout(result.current.getSplitLayout(definition)).main.size).toBe(760);
    expect(write).toHaveBeenCalledTimes(1);
    act(() => result.current.syncToContainer({ definition, size: 1000 }));
    expect(write).toHaveBeenCalledTimes(1);
    act(() => result.current.syncToContainer({ definition, size: 500 }));
    expect(toSplitLayout(result.current.getSplitLayout(definition)).main.size).toBe(300);
  });
});

describe('panel route', () => {
  it('requires a root and validates split children and fill declarations', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    function Outside() { usePanelRoute(); return null; }
    expect(() => render(<Outside />)).toThrow('within PanelRoute.Root');
    expect(() => render(<SplitPanel><SplitPanel.Panel splitId="s" orientation="horizontal"><span /></SplitPanel.Panel></SplitPanel>)).toThrow('at least two');
    expect(() => render(<SplitPanel><SplitPanel.Panel splitId="s" orientation="horizontal">
      <SplitPanel.Segment id="a" defaultSize={100} minSize={50} fill>A</SplitPanel.Segment>
      <SplitPanel.Segment id="b" defaultSize={100} minSize={50} fill>B</SplitPanel.Segment>
    </SplitPanel.Panel></SplitPanel>)).toThrow('at most one fill');
  });

  it('renders panel contents and allows panel actions through context', () => {
    function Toggle() {
      const { actions, meta } = usePanelRoute();
      return <button onClick={() => actions.togglePanel('editor', 'tools')}>{String(meta.isPanelVisible('editor', 'tools'))}</button>;
    }
    const { getByRole, getByText, container } = render(<SplitPanel>
      <SplitPanel.Panel splitId="editor" orientation="horizontal">
        <SplitPanel.Segment id="tools" defaultSize={240} minSize={160} collapsible>Tools</SplitPanel.Segment>
        <SplitPanel.Segment id="main" defaultSize={600} minSize={300}>Main</SplitPanel.Segment>
      </SplitPanel.Panel>
      <Toggle />
    </SplitPanel>);
    expect(getByText('Tools')).toBeTruthy();
    expect(getByText('Main')).toBeTruthy();
    expect(container.querySelector('[data-pane-id="main"]')?.getAttribute('style')).toContain('flex: 1 1 0%');
    fireEvent.keyDown(getByRole('separator', { name: 'Resize tools' }), { key: 'ArrowRight' });
    expect(JSON.parse(window.localStorage.getItem(key)!).layouts.editor.panes.tools.size).toBe(250);
    act(() => getByRole('button', { name: 'true' }).click());
    expect(getByRole('button', { name: 'false' })).toBeTruthy();
  });
  it('honors an explicit fill pane and falls back to the last when all panes collapse', () => {
    const view = render(<SplitPanel>
      <SplitPanel.Panel splitId="explicit" orientation="vertical">
        <SplitPanel.Segment id="top" defaultSize={100} minSize={50} fill>Top</SplitPanel.Segment>
        <SplitPanel.Segment id="bottom" defaultSize={100} minSize={50}>Bottom</SplitPanel.Segment>
      </SplitPanel.Panel>
      <SplitPanel.Panel splitId="fallback" orientation="horizontal">
        <SplitPanel.Segment id="left" defaultSize={100} minSize={50} collapsible>Left</SplitPanel.Segment>
        <SplitPanel.Segment id="right" defaultSize={100} minSize={50} collapsible>Right</SplitPanel.Segment>
      </SplitPanel.Panel>
    </SplitPanel>);
    expect(view.container.querySelector('[data-pane-id="top"]')?.getAttribute('style')).toContain('flex: 1 1 0%');
    expect(view.container.querySelector('[data-pane-id="right"]')?.getAttribute('style')).toContain('flex: 1 1 0%');
  });
});
