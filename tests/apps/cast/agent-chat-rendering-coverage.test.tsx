// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentModelVendor, AgentToolCallStatus } from '@lumacast/protocol';
import { ActivityGroup } from '@renderer/features/agent/chat/agent-chat-activity';
import { Markdown } from '@renderer/features/agent/chat/agent-chat-markdown';
import type { ToolCallPart } from '@renderer/features/agent/chat/tool-call-summary';
import { ModelVendorLogo } from '@renderer/features/agent/model-vendor-logo';

function step(status: AgentToolCallStatus, overrides: Partial<ToolCallPart> = {}): ToolCallPart {
  return {
    type: 'tool_call', callId: status, actionId: 'playlist.list', arguments: {}, status,
    result: null, error: null, startedAt: null, finishedAt: null, ...overrides,
  };
}
afterEach(cleanup);

describe('agent activity rendering', () => {
  it('expands while work runs and keeps the steps open after it settles', () => {
    const { rerender } = render(<ActivityGroup parts={[step('running'), step('awaiting_permission'), step('pending')]} />);
    expect(screen.getByRole('button', { name: 'Listing playlists…' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByText('Listing playlists…')).toHaveLength(3);
    rerender(<ActivityGroup parts={[
      step('succeeded', { result: Array.from({ length: 8 }, (_, i) => ({ name: 'Playlist ' + i })), startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:01:05Z' }),
      step('failed', { error: 'Connection lost' }),
      step('denied', { error: 'interlock active' }),
      step('cancelled'),
    ]} />);
    const toggle = screen.getByRole('button', { name: 'Worked for 1m 5s · 4 steps' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Connection lost')).toBeTruthy();
    expect(screen.getByText('Blocked by the show-safety interlock')).toBeTruthy();
    expect(screen.getByText(/Playlist 0.*\+2 more/)).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.queryByText('Connection lost')).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it.each([
    ['2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.100Z', 'Worked for <1s · 1 step'],
    ['2026-01-01T00:00:00.000Z', '2026-01-01T00:00:12.000Z', 'Worked for 12s · 1 step'],
    ['2026-01-01T00:00:00.000Z', '2026-01-01T00:01:05.000Z', 'Worked for 1m 5s · 1 step'],
  ])('shows the elapsed time for a historical step', (startedAt, finishedAt, label) => {
    render(<ActivityGroup parts={[step('succeeded', { startedAt, finishedAt, result: [] })]} />);
    const toggle = screen.getByRole('button', { name: label });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(screen.getByText('Found no playlists')).toBeTruthy();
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
