// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { WorkbenchProvider, useWorkbench } from '../../../apps/cast/renderer/contexts/workbench-context';

function Wrapper({ children }: { children: ReactNode }) { return <WorkbenchProvider>{children}</WorkbenchProvider>; }

beforeEach(() => window.localStorage.clear());
afterEach(() => { cleanup(); window.localStorage.clear(); });

it('opens Show on first launch and on relaunch after visiting Settings', () => {
  const first = renderHook(useWorkbench, { wrapper: Wrapper });
  expect(first.result.current.state.workbenchMode).toBe('show');
  act(() => first.result.current.actions.setWorkbenchMode('settings'));
  expect(first.result.current.state.workbenchMode).toBe('settings');
  expect(localStorage.getItem('lumacast.workbench-mode.v1')).toBeNull();
  first.unmount();
  const reopened = renderHook(useWorkbench, { wrapper: Wrapper });
  expect(reopened.result.current.state.workbenchMode).toBe('show');
});

it('migrates legacy preferences and never restores Stream on launch', () => {
  localStorage.setItem('lumacast.workbench-mode.v1', 'stream');
  localStorage.setItem('lumacast.deck-browser-preferences.v1', JSON.stringify({ slideBrowserMode: 'list' }));
  localStorage.setItem('lumacast.program-single-surface.v1', 'preview');
  localStorage.setItem('lumacast.grid-size.slide-browser', '99');
  const { result, unmount } = renderHook(useWorkbench, { wrapper: Wrapper });
  expect(result.current.state.workbenchMode).toBe('show');
  expect(result.current.state.slideBrowserMode).toBe('list');
  expect(result.current.state.programSingleSurface).toBe('program');
  expect(result.current.state.deckBrowserGridItemSize).toBe(8);
  expect(localStorage.getItem('lumacast.deck-browser-preferences.v1')).toBeNull();
  expect(localStorage.getItem('lumacast.slide-browser-mode.v1')).toBe('list');
  act(() => {
    result.current.actions.setWorkbenchMode('stream');
    result.current.actions.setSlideBrowserMode('grid');
    result.current.actions.setDeckBrowserGridItemSize(1);
    result.current.actions.setDrawerTab('audio');
    result.current.actions.setProgramMode('all');
    result.current.actions.setProgramSingleSurface('stage');
    result.current.actions.setProgramGridDensity(2);
  });
  expect(result.current.state.workbenchMode).toBe('stream');
  expect(result.current.state.deckBrowserGridItemSize).toBe(4);
  expect(result.current.state.drawerTab).toBe('audio');
  expect(result.current.state.programMode).toBe('all');
  expect(localStorage.getItem('lumacast.program-grid-density.v1')).toBe('2');
  unmount();
  const reopened = renderHook(useWorkbench, { wrapper: Wrapper });
  expect(reopened.result.current.state.workbenchMode).toBe('show');
  expect(reopened.result.current.state.programSingleSurface).toBe('stage');
  expect(reopened.result.current.state.slideBrowserMode).toBe('grid');
  expect(reopened.result.current.state.deckBrowserGridItemSize).toBe(4);
});

it('recovers invalid preferences and sanitizes updated overlay defaults', () => {
  localStorage.setItem('lumacast.workbench-mode.v1', 'macro-editor');
  localStorage.setItem('lumacast.drawer-view-modes.v1', '{broken');
  localStorage.setItem('lumacast.overlay-defaults.v1', 'null');
  localStorage.setItem('lumacast.program-mode.v1', 'unknown');
  localStorage.setItem('lumacast.program-grid-density.v1', '3');
  localStorage.setItem('lumacast.deck-browser-preferences.v1', 'null');
  localStorage.setItem('lumacast.slide-browser-mode.v1', 'bad');
  const { result } = renderHook(useWorkbench, { wrapper: Wrapper });
  expect(result.current.state.workbenchMode).toBe('show');
  expect(result.current.state.slideBrowserMode).toBe('grid');
  expect(result.current.state.programMode).toBe('single');
  expect(result.current.state.programGridDensity).toBe(1);
  expect(result.current.state.drawerViewModes.audio).toBe('list');
  expect(result.current.state.overlayDefaults).toEqual({ animationKind: 'dissolve', durationMs: 400, autoClearDurationMs: null });
  act(() => result.current.actions.setDrawerViewMode('deck', 'list'));
  act(() => result.current.actions.setDrawerViewMode('image', 'list'));
  expect(result.current.state.drawerViewModes).toMatchObject({ deck: 'list', image: 'list', audio: 'list' });
  act(() => result.current.actions.updateOverlayDefaults({ animationKind: 'fade', durationMs: -3, autoClearDurationMs: 8.6 }));
  expect(result.current.state.overlayDefaults).toEqual({ animationKind: 'fade', durationMs: 0, autoClearDurationMs: 9 });
  act(() => result.current.actions.updateOverlayDefaults({ durationMs: Number.NaN, autoClearDurationMs: null }));
  expect(result.current.state.overlayDefaults).toEqual({ animationKind: 'fade', durationMs: 400, autoClearDurationMs: null });
  expect(JSON.parse(localStorage.getItem('lumacast.overlay-defaults.v1')!)).toEqual(result.current.state.overlayDefaults);
});

it('loads valid stored values and rejects incomplete drawer modes', () => {
  localStorage.setItem('lumacast.workbench-mode.v1', 'settings');
  localStorage.setItem('lumacast.drawer-view-modes.v1', JSON.stringify({ deck: 'list' }));
  localStorage.setItem('lumacast.overlay-defaults.v1', JSON.stringify({ animationKind: 'invalid', durationMs: 25.4, autoClearDurationMs: -1 }));
  localStorage.setItem('lumacast.slide-browser-mode.v1', 'list');
  localStorage.setItem('lumacast.program-mode.v1', 'all');
  localStorage.setItem('lumacast.program-grid-density.v1', '2');
  const { result } = renderHook(useWorkbench, { wrapper: Wrapper });
  expect(result.current.state).toMatchObject({
    workbenchMode: 'show', slideBrowserMode: 'list', programMode: 'all', programGridDensity: 2,
    overlayDefaults: { animationKind: 'dissolve', durationMs: 25, autoClearDurationMs: 0 },
    drawerViewModes: { deck: 'grid', image: 'grid', video: 'grid', audio: 'list', themes: 'grid' },
  });
  act(() => result.current.actions.setSettingsTab('appearance'));
});
