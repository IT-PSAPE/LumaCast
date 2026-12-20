// NDI telemetry sanitizers and output-config codecs.

import { isNdiFrameRate, NDI_OUTPUT_NAMES, NDI_RENDERER_FRAME_DROP_REASONS, NDI_TAKE_KINDS, NDI_TAKE_REASONS, ndiOutputRecord } from './ndi-observability';
import type { NdiFrameDropReasonCounts, NdiFrameTelemetry, NdiOutputConfig, NdiOutputConfigMap, NdiOutputName } from './ndi-observability';
import { NDI_OUTPUT_DEFINITIONS } from './ndi';
import { child, fail, isRecord, promoteValidated, rejectUnknownKeys } from './codec-core';
import type { CodecContext } from './codec-core';
import { checkOptionalFields, expectBoolean, expectEnum, expectString } from './codecs-primitives';


// ---------------------------------------------------------------------------
// NDI output name, RPC config input, and the persisted config file's map.
// The RPC codec and the stored-file codec deliberately have different
// unknown-field policies: `decodeNdiOutputConfigInput` is a capability
// boundary (renderer-controlled) and rejects unknown fields; the persisted
// file is written by the app itself across versions (not attacker-
// controlled) and `decodeStoredNdiOutputConfigMap` ignores unrecognized keys
// so a newer build's config still loads in an older one — the "compatibility-
// tolerant stored preferences" case named in issue #150's fixed decisions.
// ---------------------------------------------------------------------------

const MAX_NDI_TELEMETRY_COUNT = Number.MAX_SAFE_INTEGER;
const MAX_NDI_TELEMETRY_DURATION_MS = 60_000;
const MAX_NDI_TELEMETRY_TIMESTAMP_MS = 8_640_000_000_000_000;
const MAX_NDI_TELEMETRY_ID_LENGTH = 128;
const NDI_TELEMETRY_ID_PATTERN = /^[A-Za-z0-9:_-]+$/;

function readBoundedNonNegativeFiniteNumber(value: unknown, max: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? value : null;
}

function readBoundedNonNegativeInteger(value: unknown, max: number): number | null {
  return typeof value === 'number'
    && Number.isSafeInteger(value)
    && value >= 0
    && value <= max
    ? value
    : null;
}

function readTelemetryId(value: unknown): string | null {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_NDI_TELEMETRY_ID_LENGTH
    && NDI_TELEMETRY_ID_PATTERN.test(value)
    ? value
    : null;
}

function readEnum<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? value as T
    : null;
}

function sanitizeRendererFrameDropReasons(
  value: unknown,
  canonicalBackpressureCount: number | null,
): Partial<NdiFrameDropReasonCounts> | undefined {
  if (!isRecord(value)) return undefined;
  const sanitized: Partial<NdiFrameDropReasonCounts> = {};
  for (const reason of NDI_RENDERER_FRAME_DROP_REASONS) {
    if (reason === 'backpressure' && canonicalBackpressureCount !== null) {
      if (canonicalBackpressureCount > 0) sanitized.backpressure = canonicalBackpressureCount;
      continue;
    }
    const count = readBoundedNonNegativeInteger(value[reason], MAX_NDI_TELEMETRY_COUNT);
    if (count !== null) sanitized[reason] = count;
  }
  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

function sanitizeRendererTakeTelemetry(value: Record<string, unknown>): Pick<
  NdiFrameTelemetry,
  'takeKind' | 'takeReason' | 'takeSessionId' | 'takeSequenceId' | 'takeIssuedAtMs'
> {
  const takeKind = readEnum(value.takeKind, NDI_TAKE_KINDS);
  if (takeKind !== 'take' && takeKind !== 'activate') return {};

  const takeReason = readEnum(value.takeReason, NDI_TAKE_REASONS);
  const takeSessionId = readTelemetryId(value.takeSessionId);
  const takeSequenceId = readBoundedNonNegativeInteger(value.takeSequenceId, MAX_NDI_TELEMETRY_COUNT);
  const takeIssuedAtMs = readBoundedNonNegativeFiniteNumber(value.takeIssuedAtMs, MAX_NDI_TELEMETRY_TIMESTAMP_MS);
  if (!takeReason || !takeSessionId || takeSequenceId === null || takeIssuedAtMs === null) return {};
  return {
    takeKind,
    takeReason,
    takeSessionId,
    takeSequenceId,
    takeIssuedAtMs,
  };
}

/**
 * Sanitizes optional renderer-provided frame telemetry at the IPC/engine trust
 * boundary. Telemetry is advisory: malformed fields are dropped or zeroed, and
 * must never make a successfully-sent native frame look like a send failure.
 */
export function sanitizeNdiFrameTelemetry(value: unknown): NdiFrameTelemetry | undefined {
  if (!isRecord(value)) return undefined;

  const canonicalBackpressureCount =
    readBoundedNonNegativeInteger(value.framesDroppedBackpressure, MAX_NDI_TELEMETRY_COUNT)
    ?? (isRecord(value.dropReasons)
      ? readBoundedNonNegativeInteger(value.dropReasons.backpressure, MAX_NDI_TELEMETRY_COUNT)
      : null);

  const telemetry: NdiFrameTelemetry = {
    captureDurationMs: readBoundedNonNegativeFiniteNumber(value.captureDurationMs, MAX_NDI_TELEMETRY_DURATION_MS) ?? 0,
    readbackDurationMs: readBoundedNonNegativeFiniteNumber(value.readbackDurationMs, MAX_NDI_TELEMETRY_DURATION_MS) ?? 0,
    skippedCaptures: readBoundedNonNegativeInteger(value.skippedCaptures, MAX_NDI_TELEMETRY_COUNT) ?? 0,
    framesDroppedBackpressure: canonicalBackpressureCount ?? 0,
    correctiveFrameRetries: readBoundedNonNegativeInteger(value.correctiveFrameRetries, MAX_NDI_TELEMETRY_COUNT) ?? 0,
  };

  const attemptId = readTelemetryId(value.attemptId);
  if (attemptId) telemetry.attemptId = attemptId;

  const dropReasons = sanitizeRendererFrameDropReasons(value.dropReasons, canonicalBackpressureCount);
  if (dropReasons) telemetry.dropReasons = dropReasons;

  const signatureChangedAtMs = readBoundedNonNegativeFiniteNumber(value.signatureChangedAtMs, MAX_NDI_TELEMETRY_TIMESTAMP_MS);
  if (signatureChangedAtMs !== null) telemetry.signatureChangedAtMs = signatureChangedAtMs;

  Object.assign(telemetry, sanitizeRendererTakeTelemetry(value));

  const captureStartedAtMs = readBoundedNonNegativeFiniteNumber(value.captureStartedAtMs, MAX_NDI_TELEMETRY_TIMESTAMP_MS);
  if (captureStartedAtMs !== null) telemetry.captureStartedAtMs = captureStartedAtMs;

  const rendererSendAtMs = readBoundedNonNegativeFiniteNumber(value.rendererSendAtMs, MAX_NDI_TELEMETRY_TIMESTAMP_MS);
  if (rendererSendAtMs !== null) telemetry.rendererSendAtMs = rendererSendAtMs;

  const mainReceivedAtMs = readBoundedNonNegativeFiniteNumber(value.mainReceivedAtMs, MAX_NDI_TELEMETRY_TIMESTAMP_MS);
  if (mainReceivedAtMs !== null) telemetry.mainReceivedAtMs = mainReceivedAtMs;

  const proxyForwardedAtMs = readBoundedNonNegativeFiniteNumber(value.proxyForwardedAtMs, MAX_NDI_TELEMETRY_TIMESTAMP_MS);
  if (proxyForwardedAtMs !== null) telemetry.proxyForwardedAtMs = proxyForwardedAtMs;

  const hostReceivedAtMs = readBoundedNonNegativeFiniteNumber(value.hostReceivedAtMs, MAX_NDI_TELEMETRY_TIMESTAMP_MS);
  if (hostReceivedAtMs !== null) telemetry.hostReceivedAtMs = hostReceivedAtMs;

  return telemetry;
}

export function decodeNdiOutputName(value: unknown, context: CodecContext, field = 'name'): NdiOutputName {
  return expectEnum(value, context, field, NDI_OUTPUT_NAMES);
}

export function decodeNdiOutputConfigInput(value: unknown, context: CodecContext): Partial<NdiOutputConfig> {
  if (!isRecord(value)) fail(context, 'must be an object');
  rejectUnknownKeys(value, context, ['senderName', 'withAlpha', 'frameRate']);
  checkOptionalFields(value, context, { senderName: 'string', withAlpha: 'boolean' });
  if (value.frameRate !== undefined && !isNdiFrameRate(value.frameRate)) {
    fail(child(context, 'frameRate'), 'must be 29.97, 30, 60, or 120');
  }
  return promoteValidated<Partial<NdiOutputConfig>>(value);
}

function decodeStoredNdiOutputConfigEntry(value: unknown, context: CodecContext): NdiOutputConfig {
  if (!isRecord(value)) fail(context, 'must be an object');
  const senderName = expectString(value.senderName, context, 'senderName');
  const withAlpha = expectBoolean(value.withAlpha, context, 'withAlpha');
  if (value.frameRate !== undefined && !isNdiFrameRate(value.frameRate)) {
    fail(child(context, 'frameRate'), 'must be 29.97, 30, 60, or 120');
  }
  // Unrecognized keys are ignored for forward compatibility.
  return { senderName, withAlpha, ...(isNdiFrameRate(value.frameRate) ? { frameRate: value.frameRate } : {}) };
}

/**
 * Decodes the persisted NDI output config file's `outputs` map. Both
 * `audience` and `stage` must be present with a valid `senderName` and
 * `withAlpha`. The senders for added channels may be missing, as in a file
 * written before they existed, and take their defaults; any other key, at any
 * level of this shape, is tolerated and ignored rather than rejected (see the
 * section comment above).
 */
export function decodeStoredNdiOutputConfigMap(value: unknown, context: CodecContext): NdiOutputConfigMap {
  if (!isRecord(value)) fail(context, 'must be an object');
  return ndiOutputRecord((name) => (
    value[name] === undefined && name !== 'audience' && name !== 'stage'
      ? { senderName: NDI_OUTPUT_DEFINITIONS[name].senderName, withAlpha: NDI_OUTPUT_DEFINITIONS[name].withAlpha }
      : decodeStoredNdiOutputConfigEntry(value[name], child(context, name))
  ));
}
