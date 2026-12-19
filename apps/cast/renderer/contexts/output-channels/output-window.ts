export interface OutputWindow {
  close: () => void;
}

/** Same form as `parseOutputWindowName` in main, which reads the display from it. */
function outputWindowName(displayId: string, channelId: string): string {
  return `lumacast-output:${displayId}:${channelId}`;
}

/**
 * Fills a display with a feed. Main places the window; this fills the blank document. `onClosed` reports a window the
 * operator closed, with Escape or otherwise, not one closed from here.
 */
export function openOutputWindow({ displayId, channelId, stream, onClosed }: {
  displayId: string; channelId: string; stream: MediaStream; onClosed: () => void;
}): OutputWindow | null {
  const popup = window.open('about:blank', outputWindowName(displayId, channelId), 'popup');
  if (!popup || popup.closed) return null;
  const { document: page } = popup;
  page.title = 'LumaCast output';
  page.documentElement.setAttribute('style', 'width:100%;height:100%;overflow:hidden;background:#000');
  page.body.setAttribute('style', 'width:100%;height:100%;margin:0;overflow:hidden;background:#000;cursor:none');
  const video = page.createElement('video');
  video.autoplay = true;
  video.muted = true;
  video.playsInline = true;
  video.setAttribute('style', 'display:block;width:100%;height:100%;background:#000;object-fit:contain');
  video.srcObject = stream;
  page.body.replaceChildren(video);
  void video.play().catch(() => undefined);
  page.addEventListener('keydown', (event) => { if (event.key === 'Escape') popup.close(); });

  // A window closed by the system sends this page no event, so it is checked. One check is let pass: main also closes
  // the window when its display is unplugged, and then the output waits for the display instead of turning off.
  let seenClosed = false;
  const watcher = window.setInterval(() => {
    if (!popup.closed) return;
    if (!seenClosed) { seenClosed = true; return; }
    window.clearInterval(watcher);
    onClosed();
  }, 500);
  return {
    close: () => {
      window.clearInterval(watcher);
      video.srcObject = null;
      if (!popup.closed) popup.close();
    },
  };
}
