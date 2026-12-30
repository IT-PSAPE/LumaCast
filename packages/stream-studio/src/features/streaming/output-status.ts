import type { StreamOutputSettings, StreamProject, StreamRuntimeStatus } from '@lumacast/stream-model';
import { friendlyError } from '../../shared/friendly-error';
import { formatGoesLive } from '../../shared/format-schedule';
import { providerErrorMessage } from '../../shared/provider-error';

export function buildStreamOutputSettings(output: StreamProject['output']): StreamOutputSettings {
  return {
    width: output.width,
    height: output.height,
    frameRate: output.frameRate,
    videoBitrateKbps: output.streamVideoBitrateKbps,
    audioBitrateKbps: output.streamAudioBitrateKbps,
    rateControl: output.streamRateControl,
    encoder: output.streamVideoEncoder,
    encoderQuality: output.streamEncoderQuality,
    hardwareEncoding: output.streamHardwareEncoding,
    keyframeIntervalSeconds: output.streamKeyframeIntervalSeconds,
  };
}

export function aggregateOutputStatuses(statuses: Record<string, StreamRuntimeStatus>): StreamRuntimeStatus {
  const values = Object.values(statuses);
  const live = values.find((value) => value.state === 'live');
  if (live) {
    // Keep the rate and start time associated with the encoder that reported the most drops.
    return values.reduce((worst, value) => value.state === 'live' && (value.droppedFrames ?? 0) > (worst.droppedFrames ?? 0) ? value : worst, live);
  }
  return values.find((value) => value.state === 'connecting')
    ?? values.find((value) => value.state === 'error')
    ?? { state: 'stopped' };
}

/** The output that does not get through now. It must not hide behind another that is fine. */
export function outputInTrouble(statuses: Record<string, StreamRuntimeStatus>): StreamRuntimeStatus | undefined {
  const values = Object.values(statuses);
  return values.find((value) => value.notSending)
    ?? values.find((value) => value.state === 'connecting' && value.reconnectAttempt !== undefined)
    ?? values.find((value) => value.state === 'connecting');
}

export function outputFailureMessage(outputId: string, error: unknown, fallback: string): string {
  if (outputId === 'youtube') return providerErrorMessage('YouTube', error, fallback);
  if (outputId === 'zoom') return providerErrorMessage('Zoom', error, fallback);
  return friendlyError(error);
}

/** What the dock shows for a raw status: provider failures and Zoom connection phases are rewritten into plain language. */
export function visibleOutputStatus(status: StreamRuntimeStatus, outputId: string): StreamRuntimeStatus {
  return status.state === 'error' && (outputId === 'youtube' || outputId === 'zoom')
      ? {
        ...status,
        message: outputFailureMessage(
          outputId,
          status.message,
          outputId === 'youtube'
            ? 'YouTube output failed. Check the stream settings and try again.'
            : 'Zoom output failed. Check the meeting and output settings, then try again.',
        ),
      }
      : outputId === 'zoom' && status.state === 'connecting'
        ? {
          ...status,
          message: status.connectionPhase === 'joining'
            ? 'Joining Zoom meeting.'
            : status.connectionPhase === 'starting-output'
              ? 'Starting Zoom output.'
              : 'Connecting to Zoom.',
        }
        : status.startsAt !== undefined ? { ...status, message: formatGoesLive(status.startsAt) } : status;
}
