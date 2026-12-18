import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultNdiOutputConfigs } from '@lumacast/protocol';
import { NdiService } from '../../../../packages/engine/src/ndi-service';

type FrameTelemetry = NonNullable<Parameters<NdiService['receiveFrame']>[4]>;

const services: NdiService[] = [];

afterEach(() => {
  for (const service of services.splice(0)) service.destroy();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function createService(options?: {
  sendRgbaFrame?: ReturnType<typeof vi.fn>;
}) {
  const sendRgbaFrame = (options?.sendRgbaFrame ?? vi.fn()) as (
    senderName: string,
    buffer: Uint8Array,
    width: number,
    height: number,
  ) => void;
  const service = new NdiService({
    outputConfigs: createDefaultNdiOutputConfigs(),
    onOutputConfigsChanged: vi.fn(),
    moduleLoader: () => ({
      initializeSender: vi.fn(),
      sendRgbaFrame,
      destroySender: vi.fn(),
      getRuntimeInfo: () => ({
        loaded: true,
        path: '/tmp/fake-ndi-runtime',
        asyncVideoSend: false,
        audioSend: false,
      }),
    }),
  });
  // Destroyed after each test so individual tests do not have to clean up.
  services.push(service);
  return service;
}

function createAudienceService(options?: Parameters<typeof createService>[0]) {
  const service = createService(options);
  service.setOutputEnabled('audience', true);
  return service;
}

function frame() {
  return new Uint8Array(1920 * 1080 * 4);
}

function telemetry(overrides: Partial<FrameTelemetry> = {}): FrameTelemetry {
  return {
    attemptId: 'session:1',
    captureDurationMs: 1,
    readbackDurationMs: 1,
    skippedCaptures: 0,
    framesDroppedBackpressure: 0,
    correctiveFrameRetries: 0,
    ...overrides,
  };
}

function takeTelemetry(overrides: Partial<FrameTelemetry> = {}): FrameTelemetry {
  return telemetry({
    takeKind: 'take',
    takeReason: 'jump',
    takeIssuedAtMs: Date.now() - 10,
    captureStartedAtMs: Date.now() - 5,
    ...overrides,
  });
}

function receive(service: NdiService, frameTelemetry: FrameTelemetry) {
  service.receiveFrame('audience', frame(), 1920, 1080, frameTelemetry);
}

function audiencePerformance(service: NdiService) {
  return service.getDiagnostics().senders.audience?.performance;
}

describe('NdiService diagnostics cloning', () => {
  it('records direct worker-to-host IPC without attributing it to copy-path stages', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_050);
    const service = createAudienceService();

    receive(service, telemetry({
      attemptId: 'direct:1',
      rendererSendAtMs: 1_000,
      hostReceivedAtMs: 1_025,
    }));

    const pipeline = service.getDiagnostics().senders.audience!.performance.pipeline;
    expect(pipeline.directWorkerToHostIpc).toEqual({ p50: 25, p95: 25, lastMs: 25, count: 1 });
    expect(pipeline.rendererToMainIpc.count).toBe(0);
    expect(pipeline.mainHandler.count).toBe(0);
    expect(pipeline.mainToHostIpc.count).toBe(0);
  });

  it('keeps copy-path IPC telemetry out of the direct worker-to-host stage', () => {
    vi.spyOn(Date, 'now').mockReturnValue(2_050);
    const service = createAudienceService();

    receive(service, telemetry({
      attemptId: 'copy:1',
      rendererSendAtMs: 2_000,
      mainReceivedAtMs: 2_010,
      proxyForwardedAtMs: 2_015,
      hostReceivedAtMs: 2_025,
    }));

    const pipeline = service.getDiagnostics().senders.audience!.performance.pipeline;
    expect(pipeline.directWorkerToHostIpc.count).toBe(0);
    expect(pipeline.rendererToMainIpc.lastMs).toBe(10);
    expect(pipeline.mainHandler.lastMs).toBe(5);
    expect(pipeline.mainToHostIpc.lastMs).toBe(10);
  });

  it('deep-clones frame drop counters when exposing diagnostics snapshots', () => {
    const service = createAudienceService();
    const first = service.getDiagnostics();
    expect(first.senders.audience).not.toBeNull();

    first.senders.audience!.performance.frameDrops.nativeSendFailed = 99;

    const second = service.getDiagnostics();
    expect(second.senders.audience!.performance.frameDrops.nativeSendFailed).toBe(0);
  });

  it('records output-disabled and sender-unavailable drops even without an active sender', () => {
    const service = createService();
    const onDiagnosticsChanged = vi.fn();
    service.onDiagnosticsChanged(onDiagnosticsChanged);
    const zeroDurations = { captureDurationMs: 0, readbackDurationMs: 0 };

    receive(service, telemetry(zeroDurations));
    expect(service.getDiagnostics().availabilityDrops.audience.outputDisabled).toBe(1);
    expect(onDiagnosticsChanged).toHaveBeenCalled();

    const publishedBeforeDestroy = onDiagnosticsChanged.mock.calls.length;
    service.setOutputEnabled('audience', true);
    service.destroy();
    receive(service, telemetry({ ...zeroDurations, attemptId: 'session:2' }));
    expect(service.getDiagnostics().availabilityDrops.audience.senderUnavailable).toBe(1);
    expect(onDiagnosticsChanged.mock.calls.length).toBeGreaterThan(publishedBeforeDestroy);
  });

  it.each([
    {
      title: 'dedupes accepted take-sequence aggregation across duplicate accepted retries',
      kind: 'take' as const,
      reason: 'jump' as const,
      sessionId: 'take-session-1',
      sequenceId: 41,
      kindMetric: 'takeToNativeSend' as const,
    },
    {
      title: 'dedupes accepted activate-sequence aggregation across duplicate accepted retries and keeps the reason bucket',
      kind: 'activate' as const,
      reason: 'crossItem' as const,
      sessionId: 'activate-session-1',
      sequenceId: 31,
      kindMetric: 'activateToNativeSend' as const,
    },
  ])('$title', ({ kind, reason, sessionId, sequenceId, kindMetric }) => {
    const service = createAudienceService();
    const first = takeTelemetry({ takeKind: kind, takeReason: reason, takeSessionId: sessionId, takeSequenceId: sequenceId });

    receive(service, first);
    receive(service, { ...first, attemptId: 'session:2' });

    const performance = audiencePerformance(service);
    expect(performance?.framesSent).toBe(2);
    expect(performance?.pipeline[kindMetric].count).toBe(1);
    expect(performance?.pipeline.takeReasonToNativeSend[reason].count).toBe(1);
  });

  it('counts the same take sequence from a new take session as a new action', () => {
    const service = createAudienceService();
    const first = takeTelemetry({ takeSequenceId: 1 });

    receive(service, { ...first, takeSessionId: 'take-session-a' });
    receive(service, { ...first, attemptId: 'session:2', takeSessionId: 'take-session-b' });

    const pipeline = audiencePerformance(service)?.pipeline;
    expect(pipeline?.takeToNativeSend.count).toBe(2);
    expect(pipeline?.takeReasonToNativeSend.jump.count).toBe(2);
  });

  it('still aggregates one accepted take after an earlier failed attempt with the same sequence', () => {
    const sendRgbaFrame = vi.fn()
      .mockImplementationOnce(() => { throw new Error('native send failed'); })
      .mockImplementationOnce(() => undefined);
    const service = createAudienceService({ sendRgbaFrame });
    const first = takeTelemetry({ takeReason: 'sequential', takeSessionId: 'take-session-2', takeSequenceId: 51 });

    receive(service, first);
    receive(service, { ...first, attemptId: 'session:2' });

    const performance = audiencePerformance(service);
    expect(performance?.frameDrops.nativeSendFailed).toBe(1);
    expect(performance?.pipeline.takeToNativeSend.count).toBe(1);
    expect(performance?.pipeline.takeReasonToNativeSend.sequential.count).toBe(1);
  });

  it('does not turn a successful native send into native-send-failed when take telemetry is malformed', () => {
    const service = createAudienceService();
    const onFrameReleased = vi.fn();
    service.onFrameReleased(onFrameReleased);

    receive(service, telemetry({
      takeKind: 'take',
      takeReason: 'bogus',
      takeIssuedAtMs: Date.now() - 10,
      captureStartedAtMs: Date.now() - 5,
    } as never));

    const performance = audiencePerformance(service);
    expect(performance?.framesSent).toBe(1);
    expect(performance?.frameDrops.nativeSendFailed).toBe(0);
    expect(performance?.pipeline.takeToNativeSend.count).toBe(0);
    expect(performance?.pipeline.takeReasonToNativeSend.sequential.count).toBe(0);
    expect(performance?.pipeline.takeReasonToNativeSend.jump.count).toBe(0);
    expect(performance?.pipeline.takeReasonToNativeSend.crossItem.count).toBe(0);
    expect(performance?.pipeline.takeReasonToNativeSend.automation.count).toBe(0);
    expect(onFrameReleased).toHaveBeenCalledWith(expect.objectContaining({
      accepted: true,
      reason: 'sent',
      attemptId: 'session:1',
    }));
  });

  it('sanitizes malformed renderer telemetry counters before merging diagnostics', () => {
    const service = createAudienceService();

    receive(service, telemetry({
      captureDurationMs: Number.NaN,
      readbackDurationMs: Infinity,
      skippedCaptures: -1,
      framesDroppedBackpressure: 'oops',
      correctiveFrameRetries: -4,
      dropReasons: {
        backpressure: 2,
        ackTimeout: 'bad',
        captureFailed: -3,
        bitmapFailed: 1,
        invalidPayload: 9,
        outputDisabled: 7,
        senderUnavailable: 6,
        nativeSendFailed: 5,
      },
      rendererSendAtMs: 'later',
      takeKind: 'bogus',
      takeReason: 'jump',
      takeSessionId: '',
      takeSequenceId: 1.5,
    } as never));

    const performance = audiencePerformance(service);
    expect(performance?.skippedCaptures).toBe(0);
    expect(performance?.framesDroppedBackpressure).toBe(2);
    expect(performance?.correctiveFrameRetries).toBe(0);
    expect(performance?.frameDrops.backpressure).toBe(2);
    expect(performance?.frameDrops.ackTimeout).toBe(0);
    expect(performance?.frameDrops.captureFailed).toBe(0);
    expect(performance?.frameDrops.bitmapFailed).toBe(1);
    expect(performance?.frameDrops.invalidPayload).toBe(0);
    expect(performance?.frameDrops.outputDisabled).toBe(0);
    expect(performance?.frameDrops.senderUnavailable).toBe(0);
    expect(performance?.frameDrops.nativeSendFailed).toBe(0);
    expect(performance?.avgCaptureDurationMs).toBe(0);
    expect(performance?.avgReadbackDurationMs).toBe(0);
    expect(performance?.pipeline.takeReasonToNativeSend.jump.count).toBe(0);
  });

  const oversized = `take-${'x'.repeat(200)}`;
  it.each([
    {
      title: 'does not reserve take-sequence dedupe state for a malformed partial take tuple',
      rejected: takeTelemetry({ takeSessionId: 'take-session-3', takeSequenceId: 77, takeIssuedAtMs: undefined } as never),
      retry: takeTelemetry({ attemptId: 'session:2', takeSessionId: 'take-session-3', takeSequenceId: 77 }),
    },
    {
      title: 'drops oversized telemetry ids so a later valid retry can still aggregate',
      rejected: takeTelemetry({ attemptId: oversized, takeSessionId: oversized, takeSequenceId: 77 }),
      retry: takeTelemetry({ attemptId: 'session:2', takeSessionId: 'take-session-valid', takeSequenceId: 77 }),
    },
    {
      title: 'does not reserve a dedupe key when the accepted take span is invalid, so a later valid retry still aggregates',
      rejected: takeTelemetry({ takeSessionId: 'take-session-invalid-span', takeSequenceId: 88, takeIssuedAtMs: 0 }),
      retry: takeTelemetry({ attemptId: 'session:2', takeSessionId: 'take-session-invalid-span', takeSequenceId: 88 }),
    },
  ])('$title', ({ rejected, retry }) => {
    const service = createAudienceService();

    receive(service, rejected);
    receive(service, retry);

    const pipeline = audiencePerformance(service)?.pipeline;
    expect(pipeline?.takeToNativeSend.count).toBe(1);
    expect(pipeline?.takeReasonToNativeSend.jump.count).toBe(1);
  });

  it('drops huge finite telemetry values before they can poison aggregates', () => {
    const service = createAudienceService();
    const hugeValues = {
      captureDurationMs: Number.MAX_VALUE,
      readbackDurationMs: Number.MAX_VALUE,
      skippedCaptures: Number.MAX_VALUE,
      framesDroppedBackpressure: Number.MAX_VALUE,
      correctiveFrameRetries: Number.MAX_VALUE,
      signatureChangedAtMs: Number.MAX_VALUE,
      captureStartedAtMs: Number.MAX_VALUE,
      rendererSendAtMs: Number.MAX_VALUE,
    };

    receive(service, telemetry(hugeValues));
    receive(service, telemetry({ ...hugeValues, attemptId: 'session:2' }));

    const performance = audiencePerformance(service);
    expect(performance?.skippedCaptures).toBe(0);
    expect(performance?.framesDroppedBackpressure).toBe(0);
    expect(performance?.correctiveFrameRetries).toBe(0);
    expect(performance?.avgCaptureDurationMs).toBe(0);
    expect(performance?.avgReadbackDurationMs).toBe(0);
    expect(performance?.pipeline.signatureToNativeSend.count).toBe(0);
    expect(performance?.pipeline.frameAgeAtNativeSend.count).toBe(0);
  });
});

describe('NdiService blackout burst', () => {
  function createBlackoutService() {
    const sendRgbaFrame = vi.fn();
    const service = createAudienceService({ sendRgbaFrame });
    sendRgbaFrame.mockClear();
    return { service, sendRgbaFrame };
  }

  it('sends the burst and destroys the sender without spinning the CPU between frames', () => {
    const { service, sendRgbaFrame } = createBlackoutService();
    const spin = vi.spyOn(performance, 'now');

    service.flushBlackoutAndDestroy('audience', { frameCount: 3, intervalMs: 2, totalBudgetMs: 500 });

    expect(sendRgbaFrame).toHaveBeenCalledTimes(3);
    // Frame timing reads: the budget check per frame plus the start stamp, never a per-millisecond poll.
    expect(spin.mock.calls.length).toBeLessThan(20);
    expect(service.getDiagnostics().senders.audience).toBeNull();
  });

  it('flushes asynchronously with timers instead of blocking the event loop', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const { service, sendRgbaFrame } = createBlackoutService();

    const done = service.flushBlackoutAndDestroyAsync('audience', { frameCount: 3, intervalMs: 5, totalBudgetMs: 5_000 });
    expect(sendRgbaFrame).toHaveBeenCalledTimes(1);
    expect(service.getDiagnostics().senders.audience).not.toBeNull();
    await vi.advanceTimersByTimeAsync(10);
    await done;

    expect(sendRgbaFrame).toHaveBeenCalledTimes(3);
    expect(service.getDiagnostics().senders.audience).toBeNull();
  });

  it('stops the async burst and skips destruction when the service is destroyed mid-flush', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const { service, sendRgbaFrame } = createBlackoutService();
    const done = service.flushBlackoutAndDestroyAsync('audience', { frameCount: 10, intervalMs: 5, totalBudgetMs: 5_000 });
    service.destroy();
    const sentAtDestroy = sendRgbaFrame.mock.calls.length;
    await vi.advanceTimersByTimeAsync(100);
    await done;
    expect(sendRgbaFrame).toHaveBeenCalledTimes(sentAtDestroy);
  });
});
