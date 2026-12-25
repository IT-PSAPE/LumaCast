// @vitest-environment jsdom
// What the chat and its settings say in LumaFlux.
import type {} from '../../../../apps/flux/renderer/env';
import { createDefaultAgentConfig, type AgentMessagePart, type AgentThread } from '@lumacast/agent-model';
import { ConfirmProvider, OverlayStackProvider, TooltipProvider } from '@lumacast/ui';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { DesktopAPI } from '../../../../apps/flux/shared/desktop-api';
import { SessionContext } from '../../../../apps/flux/renderer/state/context';
import { StoreContext } from '../../../../apps/flux/renderer/state/store';
import { openWindow, photo } from './library';

let thread: AgentThread | null = null, assistant: typeof import('../../../../apps/flux/renderer/assistant');
const openSettings = vi.fn();

// The assistant takes its bridge when its file is read, so that comes after the bridge.
beforeAll(async () => {
  const given: Record<string, unknown> = {
    platform: 'darwin', agentListThreads: async () => (thread ? [thread] : []), agentGetThread: async () => thread, agentGetCredentialStatus: async () => [],
    agentGetConfig: async () => createDefaultAgentConfig(), agentGetMcpStatus: async () => ({ enabled: false, running: false, endpoint: '', apps: [], lastError: null }),
  };
  const bridge = new Proxy(given, { get: (target, name: string) => (name in target ? target[name] : /^on[A-Z]/.test(name) ? () => () => undefined : async () => null) });
  window.lumaflux = { platform: 'darwin', assistant: bridge } as unknown as DesktopAPI;
  assistant = await import('../../../../apps/flux/renderer/assistant');
}, 60_000);
beforeEach(() => {
  const overlay = document.createElement('div');
  overlay.id = 'overlay-root';
  document.body.append(overlay);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.getAnimations ??= () => [];
});
afterEach(() => { cleanup(); document.getElementById('overlay-root')?.remove(); localStorage.clear(); thread = null; vi.unstubAllGlobals(); openSettings.mockReset(); });

async function show(children: ReactNode) {
  const { store, session } = await openWindow([photo('a')]);
  render(<OverlayStackProvider><TooltipProvider><ConfirmProvider>
    <StoreContext.Provider value={store}><SessionContext.Provider value={{ ...session, openSettings }}><assistant.AssistantProvider>{children}</assistant.AssistantProvider></SessionContext.Provider></StoreContext.Provider>
  </ConfirmProvider></TooltipProvider></OverlayStackProvider>);
}
async function openChat() {
  await show(<><assistant.AssistantButton /><assistant.AssistantChat /></>);
  fireEvent.click(screen.getByRole('button', { name: /^Assistant/ }));
}
const SENT = /Photos the assistant looks at are sent to the provider you choose/;

it('says where photos go before the first question, and in Settings', async () => {
  await openChat();
  expect(await screen.findByText(SENT)).toBeTruthy();
  cleanup();
  await show(<assistant.AssistantSettings />);
  expect(await screen.findByText(SENT)).toBeTruthy();
});

it('says that a folder is not allowed, with the way to allow it', async () => {
  const part = (error: string): AgentMessagePart => ({ type: 'tool_call', callId: error, actionId: 'export', arguments: { photos: ['a'], directory: '/Users/a/Client gallery' }, status: 'failed', result: null, error, startedAt: null, finishedAt: null });
  const answered = (error: string): AgentThread => ({ id: 't', title: 'Chat', createdAt: '2026-01-01', updatedAt: '2026-01-01', messageCount: 1, provider: null, model: null, messages: [{ id: 'm', role: 'assistant', createdAt: '2026-01-01', usage: null, parts: [part(error)] }] });
  localStorage.setItem('lumaflux.agent-chat.v1', JSON.stringify({ threadId: 't' }));
  thread = answered('PATH_DENIED: This folder is not open to assistants. The person can add it in LumaFlux under Settings › Assistant › Folders.');
  await openChat();
  expect(await screen.findByText('The assistant isn’t allowed to use this folder.')).toBeTruthy();
  expect(screen.queryByText(/PATH_DENIED/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Allow in Settings' }));
  expect(openSettings).toHaveBeenCalledOnce();
  cleanup();

  // Any other failure stays folded, in its own words.
  localStorage.setItem('lumaflux.agent-chat.v1', JSON.stringify({ threadId: 't' }));
  thread = answered('The disk is full');
  await openChat();
  expect(await screen.findByText('1 step failed')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Allow in Settings' })).toBeNull();
});
