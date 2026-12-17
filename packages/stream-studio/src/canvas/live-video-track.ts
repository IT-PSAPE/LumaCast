/** True when the video element is fed by a MediaStream with at least one live, unmuted video track. */
export function hasLiveVideoTrack(video: HTMLVideoElement | undefined): boolean {
  const stream = video?.srcObject;
  if (!stream || !('getVideoTracks' in stream) || typeof stream.getVideoTracks !== 'function') return false;
  return stream.getVideoTracks().some((track) => track.readyState === 'live' && !track.muted);
}
