import { CAMERA_RESOLUTION_OPTIONS, type CameraFrameRatePreset, type CameraResolutionPreset } from '@lumacast/stream-model';

/** Below this, motion looks broken and a smaller picture at a normal rate is better. Admits 23.976. */
const USABLE_FRAME_RATE = 23;

/** Without a size Chromium opens cameras at 640 × 480. Every value here is a preference, so no camera is refused. */
function deviceDefaultConstraints(frameRate?: CameraFrameRatePreset): MediaTrackConstraints {
  // Advanced sets rank before the ideal size. The 1% admits fractional modes such as 59.94.
  const minimums = frameRate === undefined ? [USABLE_FRAME_RATE]
    : frameRate > USABLE_FRAME_RATE ? [frameRate * 0.99, USABLE_FRAME_RATE] : [frameRate * 0.99];
  return {
    width: { ideal: 1920 },
    height: { ideal: 1080 },
    // Otherwise Chromium crops 4:3 and portrait cameras towards the ideal size.
    resizeMode: 'none',
    advanced: minimums.map((min) => ({ frameRate: { min } })),
  } as MediaTrackConstraints;
}

export function cameraCaptureConstraints(
  deviceId?: string,
  resolution: CameraResolutionPreset = 'device-default',
  frameRate?: CameraFrameRatePreset,
): MediaStreamConstraints {
  const selectedResolution = CAMERA_RESOLUTION_OPTIONS.find((option) => option.value === resolution);
  const video: MediaTrackConstraints = {
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
  };
  if (selectedResolution && selectedResolution.value !== 'device-default') {
    const [width, height] = selectedResolution.value.split('x').map(Number);
    video.width = { ideal: width };
    video.height = { ideal: height };
  } else Object.assign(video, deviceDefaultConstraints(frameRate));
  if (frameRate !== undefined) video.frameRate = { ideal: frameRate };
  return { audio: false, video };
}
