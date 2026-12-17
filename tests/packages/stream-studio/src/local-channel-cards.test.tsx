import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createDefaultStreamServiceSettings, MAX_CUSTOM_STREAM_SERVER_LENGTH } from '@lumacast/stream-model';
import { CustomServerChannelCard, customServerName } from '../../../../packages/stream-studio/src/features/channels/local-channel-cards';
import { CustomServerField } from '../../../../packages/stream-studio/src/dialogs/custom-server-field';

afterEach(cleanup);

describe('custom server summary', () => {
  it('displays only safe hosts and ports in the custom channel summary', () => {
    const destinations = [
      ['rtmp://live.example.com:1935/app/private-key', 'live.example.com:1935'],
      ['rtmps://user:password@live.example.com/app/private-key?token=secret#fragment', 'live.example.com'],
      ['srt://example.com:9000?passphrase=secret&streamid=private-key', 'example.com:9000'],
      ['rist://[::1]:9000?secret=private-key', '[::1]:9000'],
      ['rtmp://example.com%2Fprivate-key/app', 'Custom server'],
      ['rtmp://example.com:invalid/private-key', 'Custom server'],
      ['private-key', 'Custom server'],
      ['https://example.com/private-key', 'Custom server'],
      ['rtmp://example.com/\nprivate-key', 'Custom server'],
    ] as const;
    for (const [server, expected] of destinations) expect(customServerName(server), server).toBe(expected);
  });

  it('does not render a key included in a complete RTMP destination', () => {
    const settings = {
      ...createDefaultStreamServiceSettings(),
      service: 'custom' as const,
      customServer: 'rtmp://live.example.com/app/private-key',
    };
    render(<CustomServerChannelCard settings={settings} status={{ state: 'stopped' }} outputActive={false}
      startedAt={null} now={0} onGoLive={vi.fn()} onStop={vi.fn()} onOpenSettings={vi.fn()} />);
    expect(screen.getByText('live.example.com')).toBeInTheDocument();
    expect(screen.queryByText(/private-key/)).not.toBeInTheDocument();
  });
});

describe('CustomServerField', () => {
  it('rejects an oversized paste without truncating the previous URL', () => {
    const changed = vi.fn();
    function Harness() {
      const [value, setValue] = useState('rtmp://example.com/live');
      return <CustomServerField value={value} onValueChange={(next) => { changed(next); setValue(next); }} />;
    }
    render(<Harness />);
    const field = screen.getByLabelText('Server URL');
    fireEvent.change(field, { target: { value: 'x'.repeat(MAX_CUSTOM_STREAM_SERVER_LENGTH + 1) } });
    expect(changed).not.toHaveBeenCalled();
    expect(field).toHaveValue('rtmp://example.com/live');
    expect(screen.getByText(/previous URL was kept/)).toBeInTheDocument();
    fireEvent.change(field, { target: { value: 'srt://example.com:9000' } });
    expect(changed).toHaveBeenCalledWith('srt://example.com:9000');
    expect(screen.queryByText(/previous URL was kept/)).not.toBeInTheDocument();
  });
});
