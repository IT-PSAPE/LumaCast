// Streams the audio file through mediabunny and folds decoded samples into a
// fixed number of peak bins as they arrive. Only one decoded sample is alive at
// a time, so memory stays flat regardless of track length (the whole-file
// decodeAudioData path holds the full PCM: ~100 MB for five stereo minutes).
import { ALL_FORMATS, AudioSampleSink, Input, UrlSource } from 'mediabunny';

export const WAVEFORM_BINS = 600;
const SOURCE_CACHE_BYTES = 8 * 1024 * 1024;
const MAX_PLANES = 2;

/** Folds one planar channel's frames into `bins`, starting at `startSeconds`. */
export function accumulatePeaks(
  bins: Float32Array,
  plane: Float32Array,
  startSeconds: number,
  sampleRate: number,
  durationSeconds: number,
): void {
  if (durationSeconds <= 0 || sampleRate <= 0) return;
  const binsPerSecond = bins.length / durationSeconds;
  const secondsPerFrame = 1 / sampleRate;
  const last = bins.length - 1;
  for (let frame = 0; frame < plane.length; frame += 1) {
    const bin = Math.floor((startSeconds + frame * secondsPerFrame) * binsPerSecond);
    if (bin < 0 || bin > last) {
      if (bin > last) return;
      continue;
    }
    const value = Math.abs(plane[frame] ?? 0);
    if (value > bins[bin]!) bins[bin] = value;
  }
}

export function normalizePeaks(bins: Float32Array): number[] {
  let maximum = 0.001;
  for (const value of bins) if (value > maximum) maximum = value;
  return Array.from(bins, (value) => (Number.isFinite(value) ? value / maximum : 0));
}

export async function streamWaveform(src: string, signal: AbortSignal, count = WAVEFORM_BINS): Promise<number[]> {
  if (signal.aborted) return [];

  const input = new Input({
    formats: ALL_FORMATS,
    source: new UrlSource(src, { maxCacheSize: SOURCE_CACHE_BYTES, getRetryDelay: () => null }),
  });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (signal.aborted) return [];
    if (!track) throw new Error('No audio track');
    const duration = await track.computeDuration();
    if (signal.aborted) return [];
    const bins = new Float32Array(count);
    // Decoder samples are usually a consistent size. Keep one planar scratch
    // buffer per channel and grow only when a later sample needs more frames,
    // instead of allocating fresh PCM arrays for every sample.
    const planes = Array.from({ length: MAX_PLANES }, () => new Float32Array(0));
    for await (const sample of new AudioSampleSink(track).samples()) {
      try {
        if (signal.aborted) return [];
        const channelCount = Math.min(sample.numberOfChannels, MAX_PLANES);
        for (let planeIndex = 0; planeIndex < channelCount; planeIndex += 1) {
          if (planes[planeIndex]!.length < sample.numberOfFrames) {
            planes[planeIndex] = new Float32Array(sample.numberOfFrames);
          }
          const plane = planes[planeIndex]!;
          sample.copyTo(plane, { planeIndex, format: 'f32-planar' });
          accumulatePeaks(bins, plane.subarray(0, sample.numberOfFrames), sample.timestamp, sample.sampleRate, duration);
        }
      } finally {
        sample.close();
      }
    }
    return normalizePeaks(bins);
  } finally {
    input.dispose();
  }
}
