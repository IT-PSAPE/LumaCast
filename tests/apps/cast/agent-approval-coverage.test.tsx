// @vitest-environment jsdom
import { useSyncExternalStore } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppSnapshot } from '@lumacast/protocol';
import { AgentAppProvider } from '@lumacast/agent-chat';
import { castAgentApp } from '@renderer/features/agent/cast-agent-app';
import { ApprovalRequest } from '../../../packages/agent-chat/src/chat/agent-chat-approval';
import {
  answerAgentPermission, cancelAgentPermissionPrompt, denyAllAgentPermissionPrompts, getQueue,
  requestAgentPermission, subscribe, waitingThreadId, type AgentPermissionPrompt,
} from '../../../packages/agent-chat/src/permission-queue';

const snapshot = {
  slides: [{ id: 's9', order: 8, presentationId: 'talk', lyricId: null }], playlists: [{ id: 'sunday', name: 'Sunday' }],
} as unknown as AppSnapshot;
vi.mock('@renderer/contexts/app-context', () => ({ useCast: () => ({ snapshot }) }));
vi.mock('@renderer/contexts/slide-context', () => ({ useSlideData: () => ({ currentSlide: { id: 's9' } }) }));

function prompt(requestId: string, overrides: Partial<AgentPermissionPrompt> = {}): AgentPermissionPrompt {
  return { principal: { kind: 'in-app', threadId: 'thread' }, actionId: 'slide.take', params: {}, requestId, ...overrides };
}
/** The chat's own shape: a text field, and the first question under it. */
function Chat() {
  const first = useSyncExternalStore(subscribe, getQueue)[0]?.prompt;
  return (
    <AgentAppProvider app={castAgentApp}>
      <div data-agent-chat=""><textarea aria-label="Reply" />{first ? <ApprovalRequest key={first.requestId} prompt={first} /> : null}</div>
    </AgentAppProvider>
  );
}
function ask(overrides?: Partial<AgentPermissionPrompt>, requestId = 'one') {
  let answer!: ReturnType<typeof requestAgentPermission>;
  act(() => { answer = requestAgentPermission(prompt(requestId, overrides)); });
  return answer;
}
const button = (name: string) => screen.getByRole('button', { name });

afterEach(() => { cleanup(); denyAllAgentPermissionPrompts(); });

describe('approval line', () => {
  it.each([['Block', 'deny'], ['Always Allow', 'always-allow'], ['Allow Once', 'allow-once']] as const)('asks a plain question and answers with %s', async (name, value) => {
    render(<Chat />);
    const answer = ask();
    expect(screen.getByRole('group', { name: 'Take slide 9 live?' })).toBeTruthy();
    button(name).focus();
    fireEvent.click(button(name));
    await expect(answer).resolves.toBe(value);
    // The question is gone; the keyboard goes back to the text field.
    expect(screen.queryByRole('group')).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('Reply'));
  });

  it('never takes focus from someone typing, and ignores their Enter', () => {
    render(<Chat />);
    const field = screen.getByLabelText('Reply');
    act(() => field.focus());
    void ask();
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.keyDown(field, { key: 'Enter', repeat: true });
    expect(getQueue()).toHaveLength(1);
  });

  it('answers only to a fresh, unmodified key press', async () => {
    render(<Chat />);
    const answer = ask({ actionId: 'playlist.delete', params: { id: 'sunday' } });
    expect(screen.getByRole('group', { name: 'Delete Sunday?' })).toBeTruthy();
    const allow = button('Allow Once');
    act(() => allow.focus());
    expect(fireEvent.keyDown(allow, { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(allow, { key: 'Enter', ctrlKey: true })).toBe(false);
    expect(getQueue()).toHaveLength(1);
    fireEvent.keyDown(allow, { key: ' ' });
    fireEvent.keyUp(allow, { key: ' ' });
    await expect(answer).resolves.toBe('allow-once');
  });

  it('takes Space through the workbench keyboard preflight, once it is pressed and released alone', async () => {
    const { installShortcutPreflight } = await import('@renderer/application/shortcut-preflight');
    const dispose = installShortcutPreflight();
    try {
      render(<Chat />);
      const answer = ask();
      const allow = button('Allow Once');
      act(() => allow.focus());
      fireEvent.keyDown(allow, { key: ' ' });
      fireEvent.keyDown(allow, { key: 'Shift', shiftKey: true });
      fireEvent.keyUp(allow, { key: 'Shift' });
      fireEvent.keyUp(allow, { key: ' ' });
      expect(getQueue()).toHaveLength(1);
      fireEvent.keyDown(allow, { key: ' ' });
      expect(getQueue()).toHaveLength(1);
      fireEvent.keyUp(allow, { key: ' ' });
      await expect(answer).resolves.toBe('allow-once');
    } finally { dispose(); }
  });

  it('forgets a held Space when the focus or the question changes', async () => {
    render(<Chat />);
    const first = ask();
    void ask({ actionId: 'playlist.delete', params: { id: 'sunday' } }, 'two');
    const allow = button('Allow Once');
    act(() => allow.focus());
    fireEvent.keyDown(allow, { key: ' ' });
    act(() => button('Block').focus());
    fireEvent.keyUp(button('Block'), { key: ' ' });
    expect(getQueue()).toHaveLength(2);
    act(() => allow.focus());
    fireEvent.keyDown(allow, { key: ' ' });
    act(() => cancelAgentPermissionPrompt('one'));
    await expect(first).resolves.toBe('deny');
    fireEvent.keyUp(button('Allow Once'), { key: ' ' });
    expect(getQueue()).toHaveLength(1);
  });
});

describe('permission queue', () => {
  it('ignores stale answers, and cancels one or all', async () => {
    let calls = 0;
    const unsubscribe = subscribe(() => { calls++; });
    const first = requestAgentPermission(prompt('first'));
    const second = requestAgentPermission(prompt('second'));
    cancelAgentPermissionPrompt('first');
    await expect(first).resolves.toBe('deny');
    answerAgentPermission('first', 'allow-once');
    cancelAgentPermissionPrompt('missing');
    expect(getQueue()).toHaveLength(1);
    expect(calls).toBe(3);
    unsubscribe();
    denyAllAgentPermissionPrompts();
    await expect(second).resolves.toBe('deny');
    expect(calls).toBe(3);
  });

  it('counts only this app’s own chats as waiting', () => {
    void requestAgentPermission(prompt('theirs', { principal: { kind: 'mcp', appName: 'Other app' } }));
    expect(waitingThreadId()).toBeNull();
    void requestAgentPermission(prompt('ours'));
    expect(waitingThreadId()).toBe('thread');
  });
});
