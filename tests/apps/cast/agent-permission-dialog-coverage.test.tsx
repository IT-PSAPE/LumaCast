// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentPermissionDialog } from '@renderer/features/agent/agent-permission-dialog';
import {
  cancelAgentPermissionPrompt, denyAllAgentPermissionPrompts, getQueue, popAgentPermission,
  requestAgentPermission, subscribe, type AgentPermissionPrompt,
} from '@renderer/features/agent/permission-queue';

function prompt(overrides: Partial<AgentPermissionPrompt> = {}): AgentPermissionPrompt {
  return {
    principal: { kind: 'in-app', threadId: 'thread' }, actionId: 'playlist.delete', title: 'Delete playlist',
    risk: 'destructive', params: { name: 'Sunday', options: { permanent: true } }, interlock: false, ...overrides,
  };
}

afterEach(() => {
  cleanup();
  denyAllAgentPermissionPrompts();
});

describe('agent permission dialog', () => {
  it('shows the requester and parameters, then answers queued requests in order', async () => {
    render(<AgentPermissionDialog />);
    expect(screen.queryByRole('dialog')).toBeNull();
    const long = 'x'.repeat(180);
    let first!: ReturnType<typeof requestAgentPermission>;
    let second!: ReturnType<typeof requestAgentPermission>;
    act(() => {
      first = requestAgentPermission(prompt({ params: { name: long, options: { permanent: true }, missing: undefined } }));
      second = requestAgentPermission(prompt({ title: 'Write title', risk: 'write', principal: { kind: 'mcp', clientId: 'id', clientName: 'Controller' } }));
    });
    expect(screen.getByRole('dialog', { name: 'Delete playlist' })).toBeTruthy();
    expect(screen.getByText('Assistant')).toBeTruthy();
    expect(screen.getByText('Destructive')).toBeTruthy();
    expect(screen.getByTitle(long).textContent).toBe('x'.repeat(160) + '…');
    expect(screen.getByText('{"permanent":true}')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Always allow destructive' }));
    await expect(first).resolves.toBe('always-allow');
    expect(screen.getByRole('dialog', { name: 'Write title' })).toBeTruthy();
    expect(screen.getByText('Controller')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await expect(second).resolves.toBe('deny');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('requires a per-action decision during a live interlock and supports keyboard decisions', async () => {
    render(<AgentPermissionDialog />);
    let first!: ReturnType<typeof requestAgentPermission>;
    let second!: ReturnType<typeof requestAgentPermission>;
    act(() => {
      first = requestAgentPermission(prompt({ interlock: true, risk: 'broadcast', params: null }));
      second = requestAgentPermission(prompt({ allowAlways: false, params: [] }));
    });
    expect(screen.getByRole('alert').textContent).toContain('output is live');
    expect(screen.queryByRole('button', { name: /always allow/i })).toBeNull();
    const deny = screen.getByRole('button', { name: 'Deny' });
    await waitFor(() => expect(document.activeElement).toBe(deny));
    fireEvent.keyDown(deny, { key: 'Enter' });
    expect(getQueue()).toHaveLength(2);
    fireEvent.keyDown(document, { key: 'Enter' });
    expect(getQueue()).toHaveLength(2);
    const allow = screen.getByRole('button', { name: 'Allow once' });
    act(() => allow.focus());
    expect(fireEvent.keyDown(allow, { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(allow, { key: 'Enter', ctrlKey: true })).toBe(false);
    expect(getQueue()).toHaveLength(2);
    fireEvent.keyDown(allow, { key: ' ' });
    fireEvent.keyUp(allow, { key: ' ' });
    await expect(first).resolves.toBe('allow-once');
    expect(screen.queryByRole('button', { name: /always allow/i })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Deny' })));
    fireEvent.keyDown(document, { key: 'Escape', shiftKey: true });
    expect(getQueue()).toHaveLength(1);
    fireEvent.keyDown(document, { key: 'Escape' });
    await expect(second).resolves.toBe('deny');
  });

  it('activates only a fresh confirmed Space through the workbench keyboard preflight', async () => {
    const { installShortcutPreflight } = await import('@renderer/application/shortcut-preflight');
    const dispose = installShortcutPreflight();
    try {
      render(<AgentPermissionDialog />);
      let result!: ReturnType<typeof requestAgentPermission>;
      act(() => { result = requestAgentPermission(prompt({ requestId: 'space' })); });
      const allow = screen.getByRole('button', { name: 'Allow once' });
      act(() => allow.focus());
      fireEvent.keyDown(allow, { key: ' ' });
      fireEvent.keyDown(allow, { key: 'Shift', shiftKey: true });
      fireEvent.keyUp(allow, { key: 'Shift' });
      fireEvent.keyUp(allow, { key: ' ' });
      expect(getQueue()).toHaveLength(1);
      fireEvent.keyDown(allow, { key: ' ' });
      expect(getQueue()).toHaveLength(1);
      fireEvent.keyUp(allow, { key: ' ' });
      await expect(result).resolves.toBe('allow-once');
    } finally { dispose(); }
  });

  it('cancels a Space activation when the focused button or prompt changes', async () => {
    render(<AgentPermissionDialog />);
    let first!: ReturnType<typeof requestAgentPermission>;
    let second!: ReturnType<typeof requestAgentPermission>;
    act(() => {
      first = requestAgentPermission(prompt({ requestId: 'first' }));
      second = requestAgentPermission(prompt({ requestId: 'second' }));
    });
    const allow = screen.getByRole('button', { name: 'Allow once' });
    act(() => allow.focus());
    fireEvent.keyDown(allow, { key: ' ' });
    act(() => screen.getByRole('button', { name: 'Deny' }).focus());
    fireEvent.keyUp(screen.getByRole('button', { name: 'Deny' }), { key: ' ' });
    expect(getQueue()).toHaveLength(2);
    act(() => allow.focus());
    fireEvent.keyDown(allow, { key: ' ' });
    act(() => cancelAgentPermissionPrompt('first'));
    fireEvent.keyUp(screen.getByRole('button', { name: 'Allow once' }), { key: ' ' });
    await expect(first).resolves.toBe('deny');
    expect(getQueue()).toHaveLength(1);
    fireEvent.keyDown(document, { key: 'Escape' });
    await expect(second).resolves.toBe('deny');
  });

  it('ignores stale answers and cancels individual or all requests', async () => {
    const notify = () => { calls++; };
    let calls = 0;
    const unsubscribe = subscribe(notify);
    const firstPrompt = prompt({ requestId: 'first' });
    const first = requestAgentPermission(firstPrompt);
    const second = requestAgentPermission(prompt({ requestId: 'second' }));
    cancelAgentPermissionPrompt('first');
    await expect(first).resolves.toBe('deny');
    popAgentPermission('allow-once', firstPrompt);
    cancelAgentPermissionPrompt('missing');
    expect(getQueue()).toHaveLength(1);
    expect(calls).toBe(3);
    unsubscribe();
    denyAllAgentPermissionPrompts();
    await expect(second).resolves.toBe('deny');
    expect(calls).toBe(3);
    popAgentPermission('deny');
  });
});
