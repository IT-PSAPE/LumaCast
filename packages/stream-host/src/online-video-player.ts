import type { WebContents } from 'electron';
import { resolveOnlineVideo, type BrowserSourceActivity, type OnlineVideoAddress, type OnlineVideoCommand, type OnlineVideoState } from '@lumacast/stream-model';
import { ONLINE_VIDEO_CSS, onlineVideoScript, type OnlineVideoReading } from './online-video-page';

/** YouTube asks an app that shows its player to name itself with its app ID, in the form of an address. */
const REFERRER = 'https://com.lumacast.app/';
const TICK_MS = 250;
/** A page that never answers, because it is being replaced, must not hold up the next one. */
const ANSWER_MS = 3000;
const OPEN_MS = 30_000;
/** A direct link to a video file reports a failed page load, but still plays. */
const FAILED_LOAD_MS = 3000;
/** Apart from the page's own scripts. */
const WORLD = 7301;

interface PlayerPage {
  contents: WebContents;
  /** The largest picture to ask for. The page takes the video's shape within it. */
  width: number;
  height: number;
  resize: (width: number, height: number) => void;
  onState: (state: OnlineVideoState) => void;
}

/** Plays the video of one web page as a media file would: from code, and showing nothing but its picture. */
export class OnlineVideoPlayer {
  /** Only then does the page hold nothing but the video. */
  showing = false;
  private readonly link: OnlineVideoAddress;
  private start: number;
  /** A share link led to the video's own page, which could then be swapped for its player. */
  private followed = false;
  private playing = false;
  private loop = false;
  private inProgram = false;
  /** Paused in Program by the operator, who then has to start it again. */
  private held = false;
  private ended = false;
  private live = false;
  private seek: number | undefined;
  private readings = 0;
  private shape = 0;
  private lastState = '';
  private asking = 0;
  private askAgain = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private deadline = 0;
  private opened: { resolve: () => void; reject: (error: Error) => void } | null = null;

  constructor(address: string, private readonly page: PlayerPage) {
    const link = resolveOnlineVideo(address);
    if (!link) throw new Error('Enter a valid video link.');
    this.link = link;
    this.start = link.start;
    const { contents } = page;
    contents.on('dom-ready', () => { void contents.insertCSS(ONLINE_VIDEO_CSS, { cssOrigin: 'user' }).catch(() => undefined); });
    contents.on('did-start-navigation', (event) => {
      if (!event.isMainFrame || event.isSameDocument) return;
      this.asking = 0;
      this.readings = 0;
      this.showing = false;
    });
    contents.on('did-navigate', (_event, url) => {
      // Whatever the page before it was asked is never answered.
      this.asking = 0;
      if (this.followed || url === link.playerUrl) return;
      const target = resolveOnlineVideo(url);
      if (!target || target.playerUrl === url) return;
      this.followed = true;
      this.start = target.start;
      this.load(target.playerUrl);
    });
  }

  /** Settles once the video has a picture, or cannot be had. */
  open(): Promise<void> {
    this.deadline = Date.now() + OPEN_MS;
    this.timer = setInterval(() => { void this.tick(); }, TICK_MS);
    const opened = new Promise<void>((resolve, reject) => { this.opened = { resolve, reject }; });
    this.load(this.link.playerUrl);
    return opened;
  }

  setActivity(activity: BrowserSourceActivity): void {
    const entering = activity.programActive && !this.inProgram;
    const leaving = !activity.programActive && this.inProgram;
    this.inProgram = activity.programActive;
    this.loop = activity.loop === true;
    if (leaving || !activity.active) this.playing = false;
    if (entering && activity.resetOnEntry) this.control({ type: 'restart' });
    else if (entering && !this.held && !this.ended) this.play();
    void this.tick();
  }

  control(command: OnlineVideoCommand): void {
    // The operator's controls have already moved, so they hear back even if nothing changes.
    this.lastState = '';
    if (command.type !== 'seek') this.held = this.inProgram && (command.type === 'pause' || command.type === 'stop');
    if (command.type === 'play') {
      if (this.ended) this.seekTo(this.start);
      this.play();
    } else if (command.type === 'restart') {
      this.seekTo(this.start);
      this.play();
    } else if (command.type === 'seek') this.seekTo(command.time);
    else {
      this.playing = false;
      if (command.type === 'stop') this.seekTo(this.start);
    }
    void this.tick();
  }

  dispose(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.showing = false;
    this.opened?.reject(new Error('The video was closed.'));
    this.opened = null;
  }

  private play(): void {
    this.playing = true;
    // A live stream goes on without us; join it where it is now.
    if (this.live) this.seek = Infinity;
  }

  private seekTo(time: number): void {
    this.ended = false;
    if (!this.live) this.seek = time;
  }

  private load(url: string): void {
    this.page.contents.loadURL(url, { httpReferrer: REFERRER }).catch((error: { code?: string }) => {
      if (error.code !== 'ERR_ABORTED') this.deadline = Math.min(this.deadline, Date.now() + FAILED_LOAD_MS);
    });
  }

  private async tick(): Promise<void> {
    const { contents } = this.page;
    if (this.timer === undefined || contents.isDestroyed()) return;
    if (this.opened && Date.now() > this.deadline) {
      this.opened.reject(new Error(`No video could be played from this ${this.link.site} link. It may be private, need a sign-in, or not be allowed in other apps.`));
      this.opened = null;
      return;
    }
    if (Date.now() - this.asking < ANSWER_MS) { this.askAgain = true; return; }
    this.askAgain = false;
    const asked = this.asking = Date.now();
    const { seek } = this;
    let reading: OnlineVideoReading | null = null;
    try {
      reading = await contents.executeJavaScriptInIsolatedWorld(WORLD, [{
        code: onlineVideoScript({ playing: this.playing, loop: this.loop, start: this.start, seek }),
      }]) as OnlineVideoReading | null;
    } catch { /* The page is being replaced; the next one is asked instead. */ }
    if (this.asking !== asked) return;
    this.asking = 0;
    if (reading?.ready && this.timer !== undefined && !contents.isDestroyed()) {
      if (this.seek === seek && !reading.advert) this.seek = undefined;
      this.read(reading);
    }
    // Something was asked of the video meanwhile.
    if (this.askAgain) void this.tick();
  }

  private read({ ended, currentTime, duration, width, height }: OnlineVideoReading): void {
    this.live = duration === Infinity;
    // A command given since then has already cleared the end.
    if (this.seek === undefined) this.ended = ended;
    if (this.ended) this.playing = false;
    const shape = width / height;
    if (Number.isFinite(shape) && Math.abs(shape - this.shape) > 0.01) {
      this.shape = shape;
      this.readings = 0;
      const scale = Math.min(this.page.width / width, this.page.height / height);
      this.page.resize(Math.max(2, Math.round(width * scale)), Math.max(2, Math.round(height * scale)));
    }
    this.readings += 1;
    // The first reading only puts the video in front. By the second it has been painted there.
    if (this.readings === 2) {
      this.showing = true;
      this.page.contents.invalidate();
      this.opened?.resolve();
      this.opened = null;
    }
    const state: OnlineVideoState = {
      paused: !this.playing, ended: this.ended, currentTime: Math.round((this.seek ?? currentTime) * 10) / 10, duration,
    };
    const key = `${state.paused}:${state.ended}:${state.currentTime}:${state.duration}`;
    if (key === this.lastState) return;
    this.lastState = key;
    this.page.onState(state);
  }
}
