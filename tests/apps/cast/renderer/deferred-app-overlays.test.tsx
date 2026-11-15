import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const state = vi.hoisted(() => ({
  commandPaletteOpen: false,
  agentChatOpen: false,
  commandPaletteImports: 0,
  agentChatPopupImports: 0,
  agentChatPopupThrows: false,
}));

vi.mock('../../../../apps/cast/renderer/contexts/command-palette-context', () => ({
  useCommandPalette: () => ({ isOpen: state.commandPaletteOpen }),
}));

vi.mock('../../../../apps/cast/renderer/features/agent/chat/agent-chat-context', () => ({
  useAgentChat: () => ({ state: { open: state.agentChatOpen } }),
}));

vi.mock('../../../../apps/cast/renderer/application/command-palette', () => {
  state.commandPaletteImports += 1;
  return {
    CommandPalette: () => createElement('div', { 'data-testid': 'lazy-command-palette' }, 'Commands ready'),
  };
});

vi.mock('../../../../apps/cast/renderer/features/agent/chat/agent-chat-popup', () => {
  state.agentChatPopupImports += 1;
  return {
    AgentChatPopup: {
      Root: () => {
        if (state.agentChatPopupThrows) throw new Error('chat popup failed');
        return createElement('div', { 'data-testid': 'lazy-agent-chat-popup' }, 'Chat ready');
      },
    },
  };
});

const { DeferredAppOverlays } = await import('../../../../apps/cast/renderer/application/deferred-app-overlays');

beforeEach(() => {
  state.commandPaletteOpen = false;
  state.agentChatOpen = false;
  state.commandPaletteImports = 0;
  state.agentChatPopupImports = 0;
  state.agentChatPopupThrows = false;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('DeferredAppOverlays', () => {
  it('does not import closed overlays and loads each on its first open', async () => {
    const view = render(<DeferredAppOverlays />);

    expect(state.commandPaletteImports).toBe(0);
    expect(state.agentChatPopupImports).toBe(0);

    state.commandPaletteOpen = true;
    state.agentChatOpen = true;
    view.rerender(<DeferredAppOverlays />);

    expect(await screen.findByTestId('lazy-command-palette')).toBeTruthy();
    expect(await screen.findByTestId('lazy-agent-chat-popup')).toBeTruthy();
    expect(state.commandPaletteImports).toBe(1);
    expect(state.agentChatPopupImports).toBe(1);
  });

  it('loads chat on the initial render when its saved state is already open', async () => {
    state.agentChatOpen = true;

    render(<DeferredAppOverlays />);

    expect(await screen.findByTestId('lazy-agent-chat-popup')).toBeTruthy();
  });

  it('keeps the Chat panel error boundary around the lazy popup', async () => {
    state.agentChatOpen = true;
    state.agentChatPopupThrows = true;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(<DeferredAppOverlays />);

    const alert = await screen.findByRole('alert');
    expect(alert.getAttribute('data-panel-region')).toBe('Chat');
    expect(alert.textContent).toContain('This panel hit an error');
  });
});
