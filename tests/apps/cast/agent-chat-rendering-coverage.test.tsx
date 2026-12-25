// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentModelVendor, AgentToolCallStatus } from '@lumacast/agent-model';
import { LiveActivity, SettledActivity } from '../../../packages/agent-chat/src/chat/agent-chat-activity';
import { Markdown } from '../../../packages/agent-chat/src/chat/agent-chat-markdown';
import { AgentAppProvider, type ToolCallPart } from '@lumacast/agent-chat';
import { castAgentApp } from '@renderer/features/agent/cast-agent-app';
import type { AgentPermissionPrompt } from '../../../packages/agent-chat/src/permission-queue';
import { ModelVendorLogo } from '../../../packages/agent-chat/src/model-vendor-logo';

vi.mock('@renderer/contexts/app-context', () => ({ useCast: () => ({ snapshot: null }) }));
vi.mock('@renderer/contexts/slide-context', () => ({ useSlideData: () => ({ currentSlide: null }) }));

const wrapper = ({ children }: { children: ReactNode }) => <AgentAppProvider app={castAgentApp}>{children}</AgentAppProvider>;

function step(status: AgentToolCallStatus, overrides: Partial<ToolCallPart> = {}): ToolCallPart {
  return {
    type: 'tool_call', callId: status, actionId: 'playlist.list', arguments: {}, status,
    result: null, error: null, startedAt: null, finishedAt: null, ...overrides,
  };
}
afterEach(cleanup);

describe('activity while a reply runs', () => {
  const live = (steps: ToolCallPart[], prompt: AgentPermissionPrompt | null = null, writing = false) =>
    <LiveActivity steps={steps} prompt={prompt} writing={writing} />;
  const lists = (names: string[]) => names.map((name) => ({ name }));

  it('says what is happening now, with the only spinner', () => {
    const { container, rerender } = render(live([]), { wrapper });
    expect(screen.getByText('Thinking…')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    rerender(live([step('running')]));
    expect(screen.getByRole('button', { name: 'Listing playlists…' }).getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelectorAll('[class*="animate-spin"]')).toHaveLength(1);
    rerender(live([step('succeeded', { result: [] })], null, true));
    expect(screen.getByText('Writing…')).toBeTruthy();
  });

  it('keeps the current step open, closes it when the next one starts, and obeys a click', () => {
    const first = step('succeeded', { callId: 'first', result: lists(['Morning']) });
    const { rerender } = render(live([first]), { wrapper });
    expect(screen.getByText('Morning')).toBeTruthy();
    const second = step('running', { callId: 'second', actionId: 'playlist.create', arguments: { name: 'Evening' } });
    rerender(live([first, second]));
    expect(screen.queryByText('Morning')).toBeNull();
    expect(screen.getByText('Evening')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Found 1 playlist' }));
    expect(screen.getByText('Morning')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Creating “Evening”…/ }));
    expect(screen.queryByText('Morning')).toBeNull();
  });

  it('waits for the person under the step that asks, and cannot be folded away', () => {
    const prompt: AgentPermissionPrompt = { principal: { kind: 'in-app', threadId: 't' }, actionId: 'playlist.delete', params: {}, requestId: 'r' };
    const { container, rerender } = render(live([step('awaiting_permission', { actionId: 'playlist.delete' })], prompt), { wrapper });
    expect(screen.getByText('Waiting for you')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Delete playlist?' })).toBeTruthy();
    expect(container.querySelector('[class*="animate-spin"]')).toBeNull();
    // The request can arrive before its step does.
    rerender(live([], prompt));
    expect(screen.getByRole('group', { name: 'Delete playlist?' })).toBeTruthy();
  });
});

describe('activity once a reply has settled', () => {
  const at = (startedAt: string, finishedAt: string) => ({ startedAt: `2026-01-01T00:${startedAt}Z`, finishedAt: `2026-01-01T00:${finishedAt}Z` });

  it.each([
    ['00:00.000', '00:00.100', 'Worked for 1s · 1 step'],
    ['00:00.000', '00:12.000', 'Worked for 12s · 1 step'],
    ['00:00.000', '01:05.000', 'Worked for 1m 5s · 1 step'],
  ])('folds into one line that says how long it took', (startedAt, finishedAt, label) => {
    render(<SettledActivity stopped={false} steps={[step('succeeded', { ...at(startedAt, finishedAt), result: [{ name: 'Morning' }] })]} />, { wrapper });
    const toggle = screen.getByRole('button', { name: label });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(screen.queryByText('Morning')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Found 1 playlist' }));
    expect(screen.getByText('Morning')).toBeTruthy();
  });

  it('counts failures and explains them when opened', () => {
    render(<SettledActivity stopped={false} steps={[
      step('succeeded', { ...at('00:00.000', '00:06.000'), result: [] }),
      step('failed', { actionId: 'playlist.delete', error: 'Connection lost' }),
    ]} />, { wrapper });
    fireEvent.click(screen.getByRole('button', { name: 'Worked for 6s · 1 step failed' }));
    expect(screen.getByRole('button', { name: 'Couldn’t delete playlist' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Connection lost')).toBeTruthy();
  });

  it('says how far a stopped reply got', () => {
    const { rerender } = render(<SettledActivity stopped steps={[step('succeeded', { result: [] }), step('failed'), step('cancelled')]} />, { wrapper });
    expect(screen.getByRole('button', { name: 'Stopped after 2 steps' })).toBeTruthy();
    rerender(<SettledActivity stopped steps={[]} />);
    expect(screen.getByText('Stopped')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('assistant markdown', () => {
  it('renders rich text and GFM safely without navigable links or editable tasks', () => {
    const { container } = render(<Markdown text={[
      '# Heading', '', '**bold** and *emphasis* and `inline`', '',
      '> Quote', '', '---', '', '- [x] Done', '- [ ] Pending', '',
      '1. First', '2. Second', '', '[External](https://example.test)', '',
      '| Name | Value |', '| --- | --- |', '| Song | 1 |', '',
      '```js', 'const value = "<tag>";', '```', '', '<script>alert(1)</script>',
    ].join('\n')} />);
    expect(screen.getByRole('heading', { name: 'Heading', level: 1 })).toBeTruthy();
    expect(screen.getByText('bold').tagName).toBe('STRONG');
    expect(screen.getByText('emphasis').tagName).toBe('EM');
    expect(screen.getByText('inline').tagName).toBe('CODE');
    expect(container.querySelector('blockquote')).toBeTruthy();
    expect(container.querySelector('hr')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Completed' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('checkbox', { name: 'Not completed' })).toHaveProperty('checked', false);
    expect(screen.getAllByRole('list')).toHaveLength(2);
    expect(screen.getByText('External').getAttribute('title')).toBe('https://example.test');
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByRole('table')).toBeTruthy();
    expect(screen.getByText('const value = "<tag>";').closest('pre')).toBeTruthy();
    expect(container.querySelector('script')).toBeNull();
  });

  it('preserves heading hierarchy and fenced code across nested markdown', () => {
    const { container } = render(<Markdown text={'# One\n\n## Two\n\n### Three\n\n#### Four\n\n##### Five\n\n###### Six\n\n> ```\n> a < b\n> ```'} />);
    for (const [index, name] of ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].entries()) {
      expect(screen.getByRole('heading', { level: index + 1, name })).toBeTruthy();
    }
    expect(container.querySelector('blockquote pre code')?.textContent).toBe('a < b\n');
  });
});

describe('model vendor marks', () => {
  const vendors: AgentModelVendor[] = [
    'anthropic', 'openai', 'google', 'deepseek', 'qwen', 'mistral', 'meta', 'xai',
    'moonshot', 'zai', 'minimax', 'cohere', 'microsoft', 'nvidia', 'perplexity', 'opencode',
  ];
  it('renders a decorative mark for each supported vendor and omits unknown vendors', () => {
    const { container, rerender } = render(<ModelVendorLogo vendor={null} />);
    expect(container.firstChild).toBeNull();
    for (const vendor of vendors) {
      rerender(<ModelVendorLogo vendor={vendor} className="size-4" />);
      expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
      expect(container.firstElementChild?.classList.contains('size-4')).toBe(true);
      expect(container.querySelector('svg')).toBeTruthy();
    }
  });
});
