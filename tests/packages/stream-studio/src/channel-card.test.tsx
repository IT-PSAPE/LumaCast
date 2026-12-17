import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Broadcast } from '@phosphor-icons/react';
import { ChannelCard } from '../../../../packages/stream-studio/src/features/channels';
import { CHANNEL_KINDS, DEFAULT_CHANNEL_KINDS, parseChannelKinds } from '../../../../packages/stream-studio/src/features/channels/channel-visibility';
import { formatBytes, formatKbps, formatScheduleClock, joinDetail } from '../../../../packages/stream-studio/src/features/channels/channel-format';

afterEach(cleanup);

describe('ChannelCard', () => {
  it.each([
    ['connecting', 'Connecting'],
    ['live', 'Live'],
    ['paused', 'Paused'],
    ['failed', 'Failed'],
    ['disconnected', 'Not connected'],
  ] as const)('shows the %s status', (state, label) => {
    render(<ChannelCard.Root state={state} aria-label="Test"><ChannelCard.Header icon={<Broadcast />} name="Test" /></ChannelCard.Root>);
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Test' })).toHaveAttribute('data-state', state);
  });

  it('shows no badge while ready', () => {
    render(<ChannelCard.Root state="ready" aria-label="Test"><ChannelCard.Header icon={<Broadcast />} name="Test" /></ChannelCard.Root>);
    expect(screen.queryByText('Live')).not.toBeInTheDocument();
  });

  it('announces an error detail and leaves a normal one quiet', () => {
    render(
      <ChannelCard.Root state="failed" aria-label="Test">
        <ChannelCard.Header icon={<Broadcast />} name="Test" />
        <ChannelCard.Detail tone="error">It broke</ChannelCard.Detail>
        <ChannelCard.Detail>Fine</ChannelCard.Detail>
      </ChannelCard.Root>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('It broke');
    expect(screen.getByText('Fine')).not.toHaveAttribute('role');
  });

  it('opens the card menu', async () => {
    const onSelect = vi.fn();
    render(
      <ChannelCard.Root state="ready" aria-label="Test">
        <ChannelCard.Header icon={<Broadcast />} name="Test" menu={[{ id: 't.go', label: 'Go', onSelect }]} />
      </ChannelCard.Root>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Test actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Go' }));
    expect(onSelect).toHaveBeenCalledOnce();
  });
});

describe('channel visibility parsing', () => {
  it('defaults when nothing is stored or the value is unreadable', () => {
    expect(parseChannelKinds(null)).toEqual(DEFAULT_CHANNEL_KINDS);
    expect(parseChannelKinds('not json')).toEqual(DEFAULT_CHANNEL_KINDS);
    expect(parseChannelKinds('{"a":1}')).toEqual(DEFAULT_CHANNEL_KINDS);
  });

  it('keeps known kinds in card order and drops unknown ones', () => {
    expect(parseChannelKinds(JSON.stringify(['custom', 'bogus', 'youtube']))).toEqual(['youtube', 'custom']);
    expect(parseChannelKinds('[]')).toEqual([]);
    expect(CHANNEL_KINDS).toContain('replay');
  });
});

describe('channel format helpers', () => {
  it('joins only the known parts', () => {
    expect(joinDetail(['a', null, undefined, '', 'b'])).toBe('a · b');
    expect(joinDetail([null])).toBe('');
  });

  it('shortens a whole hour only on a 12-hour clock', () => {
    const at = (hour: number, minute: number) => new Date(2026, 11, 20, hour, minute).toISOString();
    expect(formatScheduleClock(at(10, 0), 'en-US')).toMatch(/^10\sAM$/);
    expect(formatScheduleClock(at(10, 30), 'en-US')).toMatch(/^10:30\sAM$/);
    expect(formatScheduleClock(at(10, 0), 'en-GB')).toBe('10:00');
    expect(formatScheduleClock('not a date')).toBe('');
  });

  it('formats sizes and bitrates and omits unknown values', () => {
    expect(formatBytes(null)).toBeNull();
    expect(formatBytes(undefined)).toBeNull();
    expect(formatBytes(2 * 1024 * 1024)).toMatch(/MB/);
    expect(formatKbps(undefined)).toBeNull();
    expect(formatKbps(4500)).toMatch(/4[.,]?5/);
  });
});
