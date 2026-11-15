import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const state = vi.hoisted(() => ({
  commandPaletteOpen: false,
  commandPaletteImports: 0,
}));

vi.mock('../../../../apps/cast/renderer/contexts/command-palette-context', () => ({
  useCommandPalette: () => ({ isOpen: state.commandPaletteOpen }),
}));

vi.mock('../../../../apps/cast/renderer/features/agent/chat/agent-chat-context', () => ({
  AgentChatProvider: () => null,
  useAgentChat: () => ({ state: { open: false } }),
}));

vi.mock('../../../../apps/cast/renderer/application/command-palette', () => {
  state.commandPaletteImports += 1;
  return {
    CommandPalette: () => createElement('div', { 'data-testid': 'lazy-command-palette' }, 'Commands ready'),
  };
});

const { DeferredAppOverlays } = await import('../../../../apps/cast/renderer/application/deferred-app-overlays');

beforeEach(() => {
  state.commandPaletteOpen = false;
  state.commandPaletteImports = 0;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('DeferredAppOverlays', () => {
  it('does not import the closed command palette and loads it on first open', async () => {
    const view = render(<DeferredAppOverlays />);

    expect(state.commandPaletteImports).toBe(0);

    state.commandPaletteOpen = true;
    view.rerender(<DeferredAppOverlays />);

    expect(await screen.findByTestId('lazy-command-palette')).toBeTruthy();
    expect(state.commandPaletteImports).toBe(1);
  });
});
