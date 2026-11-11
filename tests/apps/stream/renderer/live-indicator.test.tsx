import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { LiveIndicator, describeLiveTransition, liveIndicatorModel, type LiveIndicatorState } from '../../../../apps/stream/renderer/chrome/live-indicator';

afterEach(cleanup);

const idle: LiveIndicatorState = { streamStatus: { state: 'stopped' }, streamDuration: '00:00:00', reconnectCount: 0, recording: 'off', recordingDuration: '00:00:00' };
const live: LiveIndicatorState = { ...idle, streamStatus: { state: 'live', bitrateKbps: 4500 }, streamDuration: '00:01:02' };
const reconnecting: LiveIndicatorState = { ...idle, streamStatus: { state: 'connecting', reconnectAttempt: 2, nextRetryMs: 2500 } };

describe('liveIndicatorModel', () => {
  it('is idle with nothing running', () => {
    expect(liveIndicatorModel(idle)).toEqual({ stream: { kind: 'idle' }, recording: null });
  });
  it('shows duration, bitrate and reconnect count while live', () => {
    expect(liveIndicatorModel({ ...live, reconnectCount: 1 }).stream).toEqual({ kind: 'live', label: 'LIVE 00:01:02 · 4500 kb/s · 1 reconnect' });
  });
  it('treats a connecting status with an attempt number as reconnecting, with the retry delay', () => {
    expect(liveIndicatorModel(reconnecting).stream).toEqual({ kind: 'reconnecting', label: 'RECONNECTING · attempt 2 · retry in 3s' });
  });
  it('distinguishes a first connect from a reconnect', () => {
    expect(liveIndicatorModel({ ...idle, streamStatus: { state: 'connecting' } }).stream.kind).toBe('connecting');
  });
  it('reports recording, paused and finalizing', () => {
    expect(liveIndicatorModel({ ...idle, recording: 'recording', recordingDuration: '00:00:05' }).recording).toBe('REC 00:00:05');
    expect(liveIndicatorModel({ ...idle, recording: 'paused', recordingDuration: '00:00:05' }).recording).toBe('REC PAUSED 00:00:05');
    expect(liveIndicatorModel({ ...idle, recording: 'finalizing' }).recording).toBe('REC FINALIZING');
  });
});

describe('describeLiveTransition', () => {
  it('announces start, reconnect, recovery, failure and stop', () => {
    expect(describeLiveTransition(idle, live)).toBe('Stream is live');
    expect(describeLiveTransition(live, reconnecting)).toBe('Stream reconnecting, attempt 2');
    expect(describeLiveTransition(reconnecting, live)).toBe('Stream reconnected and live');
    expect(describeLiveTransition(live, { ...idle, streamStatus: { state: 'error', message: 'Server refused' } })).toBe('Stream failed: Server refused');
    expect(describeLiveTransition(live, idle)).toBe('Stream stopped');
  });
  it('announces recording transitions and stays silent when nothing changed', () => {
    expect(describeLiveTransition(idle, { ...idle, recording: 'recording' })).toBe('Recording started');
    expect(describeLiveTransition({ ...idle, recording: 'recording' }, { ...idle, recording: 'finalizing' })).toBe('Recording stopped, finalizing');
    expect(describeLiveTransition({ ...idle, recording: 'finalizing' }, idle)).toBe('Recording saved');
    expect(describeLiveTransition(live, { ...live, streamDuration: '00:01:03' })).toBe('');
  });
});

describe('LiveIndicator', () => {
  it('renders an OFF AIR chip when idle and a polite status region', () => {
    render(<LiveIndicator {...idle} />);
    expect(screen.getByText('OFF AIR')).toBeInTheDocument();
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('announces state changes through the status region only', async () => {
    const view = render(<LiveIndicator {...idle} />);
    expect(screen.getByRole('status')).toHaveTextContent('');
    view.rerender(<LiveIndicator {...live} />);
    await act(async () => undefined);
    expect(screen.getByRole('status')).toHaveTextContent('Stream is live');
    view.rerender(<LiveIndicator {...live} streamDuration="00:01:03" />);
    await act(async () => undefined);
    expect(screen.getByRole('status')).toHaveTextContent('Stream is live');
    view.rerender(<LiveIndicator {...reconnecting} />);
    await act(async () => undefined);
    expect(screen.getByRole('status')).toHaveTextContent('Stream reconnecting, attempt 2');
    expect(screen.getByText(/RECONNECTING/)).toBeInTheDocument();
  });

  it('marks the live state for styling hooks', () => {
    const { container } = render(<LiveIndicator {...live} />);
    expect(container.querySelector('[data-live-state="live"]')).not.toBeNull();
    expect(screen.getByText(/LIVE 00:01:02/)).toBeInTheDocument();
  });
});
