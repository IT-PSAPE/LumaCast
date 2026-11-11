/** Fields extracted from one `-progress` key=value line. */
export interface FfmpegProgressUpdate {
  bitrateKbps?: number;
  /** Frames ffmpeg reports as dropped (`drop_frames=`; older builds print `drop=`). */
  droppedFrames?: number;
}

/**
 * Parses a single ffmpeg `-progress` line. Returns null for lines carrying no
 * field we track, and ignores malformed or `N/A` values rather than throwing.
 */
export function parseFfmpegProgressLine(line: string): FfmpegProgressUpdate | null {
  const separator = line.indexOf('=');
  if (separator < 0) return null;
  const key = line.slice(0, separator).trim();
  const value = line.slice(separator + 1).trim();
  if (key === 'bitrate') {
    const parsed = Number.parseFloat(value.replace(/kbits\/s$/, '').trim());
    return Number.isFinite(parsed) ? { bitrateKbps: Math.max(0, Math.round(parsed)) } : null;
  }
  if (key === 'drop_frames' || key === 'drop') {
    if (!/^\d+$/.test(value)) return null;
    return { droppedFrames: Number.parseInt(value, 10) };
  }
  return null;
}
