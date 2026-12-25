// @vitest-environment jsdom
// What is drawn again, and how often. A reply arrives word by word and a scroll
// is many small steps, so neither may draw the photos again.
import type {} from '../../../../apps/flux/renderer/env';
import { createDefaultAgentConfig, type AgentThreadEvent } from '@lumacast/agent-model';
import { ConfirmProvider, OverlayStackProvider, TooltipProvider } from '@lumacast/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentType } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { DesktopAPI } from '../../../../apps/flux/shared/desktop-api';
import { Tiles } from '../../../../apps/flux/renderer/photos/Tiles';
import { SessionContext } from '../../../../apps/flux/renderer/state/context';
import { defaultPrefs } from '../../../../apps/flux/renderer/state/prefs';
import { StoreContext } from '../../../../apps/flux/renderer/state/store';
import { openWindow, photo } from './library';

const drawn = vi.hoisted(() => ({ windows: 0, tiles: 0 }));
// Drawn with the window itself, nothing of its own keeps it back.
vi.mock('../../../../apps/flux/renderer/shell/DropOverlay', () => ({ DropOverlay: () => { drawn.windows++; return null; } }));
vi.mock('../../../../apps/flux/renderer/photos/Thumb', () => ({ Thumb: () => { drawn.tiles++; return null; } }));

const listen = () => () => undefined;
/** Answers everything that is not given: `on…` with a way to stop, the rest with nothing. */
const stub = (given: Record<string, unknown>) => new Proxy(given, {
  get: (target, name: string) => (name in target ? target[name] : name === 'then' ? undefined : /^on[A-Z]/.test(name) ? listen : async () => null),
});
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  // The scroll area asks for it, and this page has none.
  Element.prototype.getAnimations ??= () => [];
});
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

let App: ComponentType;
let tell: (event: AgentThreadEvent) => void = () => { throw new Error('The chat does not listen'); };
let command: DesktopAPI['command'];
const onMenuCommand = vi.fn(listen);

// The assistant takes its bridge when its file is read, so that comes after the bridge.
beforeAll(async () => {
  const thread = { id: 't', title: 'Chat', createdAt: '2026-01-01', updatedAt: '2026-01-01', messageCount: 0, provider: null, model: null, messages: [] };
  window.lumaflux = stub({
    platform: 'darwin', onMenuCommand, command: (...args: Parameters<DesktopAPI['command']>) => command(...args),
    assistant: stub({
      onAgentThreadEvent: (listener: typeof tell) => { tell = listener; return () => undefined; },
      agentListThreads: async () => [thread], agentGetThread: async () => thread,
      agentGetConfig: async () => createDefaultAgentConfig(), agentGetCredentialStatus: async () => [],
    }),
  }) as unknown as DesktopAPI;
  ({ App } = await import('../../../../apps/flux/renderer/App'));
}, 60_000);

it('leaves the window alone while a reply arrives', async () => {
  localStorage.setItem('lumaflux.agent-chat.v1', JSON.stringify({ threadId: 't' }));
  command = (await openWindow([photo('a')])).command as unknown as DesktopAPI['command'];
  render(<OverlayStackProvider><TooltipProvider><ConfirmProvider><App /></ConfirmProvider></TooltipProvider></OverlayStackProvider>);
  await settle();
  act(() => tell({ type: 'run_started', threadId: 't', runId: 'r', assistantMessageId: 'm' }));
  const before = { windows: drawn.windows, menu: onMenuCommand.mock.calls.length };
  expect(before.windows).toBeGreaterThan(0);
  for (let count = 0; count < 20; count++) act(() => tell({ type: 'text_delta', threadId: 't', messageId: 'm', text: 'word ' }));
  expect({ windows: drawn.windows, menu: onMenuCommand.mock.calls.length }).toEqual(before);
});

it('draws only the photos that come into sight while the grid scrolls', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
  const { store, session } = await openWindow(Array.from({ length: 60 }, (_, at) => photo(String.fromCharCode(97 + at))));
  store.set({ prefs: { ...defaultPrefs, tileSize: 190 } });
  render(<StoreContext.Provider value={store}><SessionContext.Provider value={session}><Tiles rows list="one" /></SessionContext.Provider></StoreContext.Provider>);
  const box = screen.getByRole('group', { name: 'Photos in this shoot' }), before = drawn.tiles;
  const shown = () => document.querySelectorAll('[data-photo]').length;
  expect(shown()).toBeGreaterThan(6);
  expect(shown()).toBeLessThan(60);
  // Less than a row further: the same photos.
  for (const top of [5, 10, 15]) { box.scrollTop = top; fireEvent.scroll(box); }
  expect(drawn.tiles).toBe(before);
});
