import type { StreamSource } from '../../../shared/desktop-api';
import { WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE } from '../../../shared/capture-audio';

/** Pure decisions behind attaching a media runtime; React state and refs stay in use-runtime-lifecycle. */

const isLive = (track: MediaStreamTrack): boolean => track.readyState === 'live';

/** True when the stream has tracks and every one of them has ended. */
export function hasStreamEnded(stream: MediaStream): boolean {
  const tracks = stream.getTracks();
  return tracks.length > 0 && tracks.every((track) => track.readyState === 'ended');
}

/**
 * Window capture is video-only. Any live audio track on a window stream is
 * stopped and replaced by a video-only stream (clones when the video tracks are
 * still owned by the existing runtime).
 */
export function stripWindowStreamAudio(
  source: StreamSource,
  stream: MediaStream,
  existing: MediaStream | undefined,
): { stream: MediaStream; suppressed: boolean } {
  if (source.kind !== 'window') return { stream, suppressed: false };
  const unexpectedAudioTracks = stream.getAudioTracks().filter(isLive);
  if (unexpectedAudioTracks.length === 0) return { stream, suppressed: false };
  const videoTracks = stream.getVideoTracks();
  const overlapsExistingVideo = videoTracks.some((track) => existing?.getVideoTracks().includes(track));
  unexpectedAudioTracks.forEach((track) => track.stop());
  return {
    stream: new MediaStream(overlapsExistingVideo ? videoTracks.map((track) => track.clone()) : videoTracks),
    suppressed: true,
  };
}

/** A camera runtime that has live video only, receiving a stream that now also carries live audio. */
export function isCameraAudioUpgrade(source: StreamSource, existing: MediaStream | undefined, stream: MediaStream): boolean {
  return source.kind === 'camera'
    && source.captureAudioEnabled === true
    && existing?.getVideoTracks().some(isLive) === true
    && !existing.getAudioTracks().some(isLive)
    && stream.getVideoTracks().some(isLive)
    && stream.getAudioTracks().some(isLive);
}

/**
 * True when a still-running, different runtime already owns this source and the
 * incoming stream is a duplicate that must be discarded rather than replace it.
 */
export function shouldDiscardIncomingStream(params: {
  preserveNativeAudioInput: boolean;
  cameraAudioUpgrade: boolean;
  existingWindowAudio: boolean;
  existing: MediaStream | undefined;
  stream: MediaStream;
}): boolean {
  const { preserveNativeAudioInput, cameraAudioUpgrade, existingWindowAudio, existing, stream } = params;
  return !preserveNativeAudioInput && !cameraAudioUpgrade && !existingWindowAudio
    && existing !== undefined && existing !== stream
    && existing.getTracks().some((track) => track.readyState !== 'ended');
}

/** Status for a runtime that finished attaching, or a warning when window audio was withheld. */
export function attachedRuntimeStatus(suppressedWindowAudio: boolean): { state: 'ready' } | { state: 'warning'; message: string } {
  return suppressedWindowAudio
    ? { state: 'warning', message: `${WINDOW_ONLY_AUDIO_UNAVAILABLE_MESSAGE} Video capture is still active.` }
    : { state: 'ready' };
}
