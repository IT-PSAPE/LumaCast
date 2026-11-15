import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const state = vi.hoisted(() => ({
  open: false,
  popupImports: 0,
  popupThrows: false,
}));

vi.mock('@renderer/features/agent/chat/agent-chat-context', () => ({
  useAgentChat: () => ({ state: { open: state.open } }),
}));

vi.mock('@renderer/features/agent/chat/agent-chat-popup', () => {
  state.popupImports += 1;
  return {
    AgentChatPopup: {
      Root: () => {
        if (state.popupThrows) throw new Error('chat popup failed');
        return createElement('div', { 'data-testid': 'lazy-agent-chat-popup' }, 'Chat ready');
      },
    },
  };
});

const { AgentChatPopupGate } = await import('@renderer/features/agent');

beforeEach(() => {
  state.open = false;
  state.popupImports = 0;
  state.popupThrows = false;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('AgentChatPopupGate', () => {
  it('leaves the popup module unloaded while closed and loads it when opened', async () => {
    const view = render(<AgentChatPopupGate />);

    expect(state.popupImports).toBe(0);

    state.open = true;
    view.rerender(<AgentChatPopupGate />);

    expect(await screen.findByTestId('lazy-agent-chat-popup')).toBeTruthy();
    expect(state.popupImports).toBe(1);
  });

  it('loads on the initial render when the saved chat state is already open', async () => {
    state.open = true;

    render(<AgentChatPopupGate />);

    expect(await screen.findByTestId('lazy-agent-chat-popup')).toBeTruthy();
  });

  it('retains the Chat panel error boundary around the deferred popup', async () => {
    state.open = true;
    state.popupThrows = true;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(<AgentChatPopupGate />);

    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-panel-region')).toBe('Chat');
    expect(alert.textContent).toContain('This panel hit an error');
  });
});
