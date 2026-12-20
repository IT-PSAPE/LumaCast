export interface OutputWindow {
  close: () => void;
}

export type SubscribeToFrames = (canvas: HTMLCanvasElement, draw: (directTrack?: MediaStreamTrack, missed?: number) => void) => () => void;

/** Same form as `parseOutputWindowName` in main, which reads the display from it. */
function outputWindowName(displayId: string, channelId: string): string {
  return `lumacast-output:${displayId}:${channelId}`;
}

/** Main places this same-origin window. The canvas is authoritative whenever the scene needs composition. */
export function openOutputWindow({ displayId, channelId, canvas, subscribe, onClosed, onMissedFrames }: {
  displayId: string; channelId: string; canvas: HTMLCanvasElement; subscribe: SubscribeToFrames; onClosed: () => void;
  onMissedFrames?: (count: number) => void;
}): OutputWindow | null {
  const opened = window.open('about:blank', outputWindowName(displayId, channelId), 'popup');
  if (!opened || opened.closed) return null;
  const popup = opened;
  const { document: page } = popup;
  page.title = 'LumaCast output';
  page.documentElement.setAttribute('style', 'width:100%;height:100%;overflow:hidden;background:#000');
  page.body.setAttribute('style', 'width:100%;height:100%;margin:0;overflow:hidden;background:#000;cursor:none');
  const surface = page.createElement('canvas');
  surface.setAttribute('style', 'display:block;width:100%;height:100%;background:#000;object-fit:contain');
  const context = surface.getContext('2d', { alpha: false });
  if (!context) { popup.close(); return null; }
  page.body.replaceChildren(surface);
  page.addEventListener('keydown', (event) => { if (event.key === 'Escape') popup.close(); });

  let missedFrames = 0;
  let lastReport = 0;
  let playerDrops = 0;
  let track: MediaStreamTrack | undefined;
  let video: HTMLVideoElement | null = null;
  function samplePlayer() {
    if (popup.closed || video?.style.opacity !== '1') return;
    const count = video.getVideoPlaybackQuality().droppedVideoFrames;
    missedFrames += Math.max(0, count - playerDrops);
    playerDrops = count;
  }

  function detachVideo() {
    if (!video) return;
    samplePlayer();
    video.remove();
    video.srcObject = null; // The capture owner still needs this track.
    video = null;
  }

  function attachVideo(next: MediaStreamTrack) {
    const player = page.createElement('video');
    player.autoplay = true;
    player.muted = true;
    player.playsInline = true;
    // Match the composition's rectangle even for a capture with a different aspect ratio.
    const ratio = canvas.width / canvas.height;
    player.setAttribute('style', `position:absolute;inset:0;margin:auto;width:min(100vw,${ratio * 100}vh);height:min(100vh,${100 / ratio}vw);object-fit:fill;opacity:0`);
    player.srcObject = new MediaStream([next]);
    video = player;
    page.body.appendChild(player);
    player.addEventListener('error', () => { if (video === player) detachVideo(); });
    void player.play().then(() => {
      if (popup.closed || video !== player) return;
      playerDrops = player.getVideoPlaybackQuality().droppedVideoFrames;
      player.style.opacity = '1';
    }).catch(() => { if (video === player) detachVideo(); });
  }

  const draw = (direct?: MediaStreamTrack, missed = 0) => {
    if (popup.closed || !canvas.width || !canvas.height) return;
    const resized = surface.width !== canvas.width || surface.height !== canvas.height;
    if (track !== direct || resized) {
      detachVideo();
      track = direct;
      if (track) {
        try { attachVideo(track); } catch { detachVideo(); }
      }
    }
    if (video?.style.opacity === '1') return;
    missedFrames += missed;
    if (resized) { surface.width = canvas.width; surface.height = canvas.height; }
    // Replace transparent Show layers over black, even when the previous slide was opaque.
    context.globalCompositeOperation = 'copy';
    try { context.drawImage(canvas, 0, 0); }
    catch { missedFrames += 1; /* A transient resize or lost context can recover on the next paint. */ }
  };
  draw();
  const unsubscribe = subscribe(canvas, draw);
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    window.clearInterval(watcher);
    unsubscribe();
    detachVideo();
  }
  // A window closed by the system sends this page no event. Allow a display unplug notification to arrive first.
  let seenClosed = false;
  const watcher = window.setInterval(() => {
    if (!popup.closed) {
      samplePlayer();
      if (lastReport !== missedFrames) {
        lastReport = missedFrames;
        onMissedFrames?.(lastReport);
      }
      return;
    }
    if (!seenClosed) { seenClosed = true; return; }
    stop();
    onClosed();
  }, 500);
  return {
    close: () => {
      stop();
      if (!popup.closed) popup.close();
    },
  };
}
