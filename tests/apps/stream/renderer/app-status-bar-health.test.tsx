import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AppStatusBar } from '../../../../apps/stream/renderer/application/app-status-bar';
import { createDefaultProject } from '../../../../apps/stream/shared/desktop-api';
import type { ChunkHealthSnapshot } from '../../../../apps/stream/renderer/features/streaming/chunk-health';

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
