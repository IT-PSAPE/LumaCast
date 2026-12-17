import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AppStatusBar } from '../../../../packages/stream-studio/src/application/app-status-bar';
import { createDefaultProject } from '@lumacast/stream-model';
import type { ChunkHealthSnapshot } from '../../../../packages/stream-studio/src/features/streaming/chunk-health';

afterEach(cleanup);

const healthy: ChunkHealthSnapshot = { chunks: 10, lastIntervalMs: 1000, maxIntervalMs: 1200, jitterMs: 40, queueDepth: 0, maxQueueDepth: 1, lastWriteLatencyMs: 8, stallCount: 0, stalled: false, silenceMs: 400, backpressure: false };

function renderBar(streamHealth: Record<string, ChunkHealthSnapshot>) {
  return render(<AppStatusBar output={createDefaultProject('win32').output} working={false} streamStatus={{ state: 'live', bitrateKbps: 4000 }} streamDuration="00:00:10"
    reconnectCount={0} runtimeStats={null} recording={{ startedAt: null, pausedAt: null, finalizing: false, duration: '00:00:00' }} streamHealth={streamHealth} />);
}

describe('AppStatusBar pipeline health', () => {
  it('shows no warning but carries diagnostics on the LIVE item when healthy', () => {
    renderBar({ primary: healthy });
    expect(screen.queryByText(/stalled/)).toBeNull();
    expect(screen.getByText(/LIVE/).getAttribute('title')).toContain('jitter 40 ms');
  });
  it('warns when the encoder output stalls or writes back up', () => {
    const view = renderBar({ primary: { ...healthy, stalled: true, silenceMs: 4200, stallCount: 1 } });
    expect(screen.getByText('Encoder output stalled for 4.2 s')).toBeTruthy();
    view.unmount();
    renderBar({ primary: { ...healthy, backpressure: true, queueDepth: 4 } });
    expect(screen.getByText('Stream writes are backing up (4 queued)')).toBeTruthy();
  });
});

describe('AppStatusBar figures', () => {
  const baseProps = { output: createDefaultProject('win32').output, working: false, streamDuration: '00:00:10', reconnectCount: 0, recording: { startedAt: null, pausedAt: null, finalizing: false, duration: '00:00:00' } };

  it('shows the shared figures while live: kbps, dropped, CPU, memory and frame rate', () => {
    render(<AppStatusBar {...baseProps} streamStatus={{ state: 'live', bitrateKbps: 4000 }}
      figures={{ bitrateKbps: 4000, droppedFrames: 12, droppedPercent: 0.5, diskFreeBytes: undefined }} runtimeStats={{ cpuPercent: 12.4, memoryMb: 512, diskFreeBytes: null, recordingBytes: null }} />);
    expect(screen.getByText('LIVE 00:00:10')).toBeTruthy();
    expect(screen.getByText('4,000 kbps')).toBeTruthy();
    expect(screen.getByText('Dropped 12 (0.5%)')).toBeTruthy();
    expect(screen.getByText('CPU 12%')).toBeTruthy();
    expect(screen.getByText('Memory 512 MB')).toBeTruthy();
    expect(screen.getByText(`${baseProps.output.frameRate} FPS`)).toBeTruthy();
    expect(screen.queryByText(/free$/)).toBeNull();
  });

  it('keeps the canvas size and Ready state, and shows free disk space while recording', () => {
    render(<AppStatusBar {...baseProps} streamStatus={{ state: 'stopped' }} recording={{ startedAt: 1, pausedAt: null, finalizing: false, duration: '00:01:00' }}
      figures={{ bitrateKbps: undefined, droppedFrames: undefined, droppedPercent: undefined, diskFreeBytes: 120e9 }} runtimeStats={null} />);
    expect(screen.getByText(`Canvas ${baseProps.output.width} × ${baseProps.output.height}`)).toBeTruthy();
    expect(screen.getByText('REC 00:01:00')).toBeTruthy();
    expect(screen.getByText('120 GB free')).toBeTruthy();
    expect(screen.queryByText(/kbps/)).toBeNull();
    expect(screen.queryByText(/CPU/)).toBeNull();
  });
});

