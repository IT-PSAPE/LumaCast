import type { SourceKind } from './desktop-api';

/** What an online video source is doing, read from the video in its page. Times are in seconds. */
export interface OnlineVideoState {
  paused: boolean;
  ended: boolean;
  currentTime: number;
  /** `Infinity` for a live stream. */
  duration: number;
}

export type OnlineVideoCommand = { type: 'play' | 'pause' | 'restart' | 'stop' } | { type: 'seek'; time: number };

export interface OnlineVideoAddress {
  /** The link itself, as a full web address. */
  url: string;
  /** Shown to the operator: the platform, or the site for any other page. */
  site: string;
  /** The page to open. A platform's own embedded player where it has one, else the page itself. */
  playerUrl: string;
  /** Where the link asks playback to begin, in seconds. */
  start: number;
}

/** Sources whose picture and sound come from a hidden web page. */
export function isPageSource(source: { kind: SourceKind }): boolean {
  return source.kind === 'browser' || source.kind === 'online-video';
}

/** Whether a page source sends its sound to the mixer. A video always does; a web page only when asked. */
export function carriesPageAudio(source: { kind: SourceKind; browserAudioEnabled?: boolean }): boolean {
  return source.kind === 'online-video' || (source.kind === 'browser' && source.browserAudioEnabled === true);
}

const ID = /^[\w-]{5,64}$/;
const NUMBER = /^\d{5,32}$/;

function videoId(value: string | null | undefined, pattern = ID): string | null {
  return value && pattern.test(value) ? value : null;
}

/** `90`, `90s` or `1h2m3s`. */
function startSeconds(url: URL): number {
  const value = url.searchParams.get('t') ?? url.searchParams.get('start') ?? /^#t=(.+)$/.exec(url.hash)?.[1] ?? '';
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(value);
  if (!match) return 0;
  return Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
}

function youTubePlayer(url: URL, path: string[]): string | null {
  const id = videoId(url.hostname === 'youtu.be' ? path[0]
    : path[0] === 'watch' ? url.searchParams.get('v')
      : ['shorts', 'live', 'embed', 'v'].includes(path[0]) ? path[1] : null);
  const channel = path[0] === 'channel' && path[2] === 'live' ? videoId(path[1]) : null;
  if (!id && !channel) return null;
  const query = new URLSearchParams({ autoplay: '1', controls: '0', disablekb: '1', fs: '0', iv_load_policy: '3', playsinline: '1', rel: '0' });
  if (startSeconds(url) > 0) query.set('start', String(startSeconds(url)));
  if (!id) query.set('channel', channel!);
  return `https://www.youtube.com/embed/${id ?? 'live_stream'}?${query}`;
}

function vimeoPlayer(url: URL, path: string[]): string | null {
  if (path[0] === 'event' && videoId(path[1], NUMBER)) return `https://vimeo.com/event/${path[1]}/embed?autoplay=1`;
  const index = path.findIndex((part) => videoId(part, NUMBER));
  if (index < 0) return null;
  const query = new URLSearchParams({ autoplay: '1', controls: '0' });
  // An unlisted video carries its key after the number.
  const key = url.searchParams.get('h') ?? path[index + 1];
  if (key && /^[0-9a-f]{6,32}$/i.test(key)) query.set('h', key);
  return `https://player.vimeo.com/video/${path[index]}?${query}#t=${startSeconds(url)}s`;
}

function twitchPlayer(url: URL, path: string[]): string | null {
  // Twitch refuses to play without the name of the site or app showing it.
  const parent = 'com.lumacast.app';
  const clip = url.hostname === 'clips.twitch.tv' ? path[0] : path[1] === 'clip' ? path[2] : null;
  if (videoId(clip)) return `https://clips.twitch.tv/embed?${new URLSearchParams({ clip: clip!, parent, autoplay: 'true' })}`;
  if (path[0] === 'videos' && videoId(path[1], NUMBER)) return `https://player.twitch.tv/?${new URLSearchParams({ video: `v${path[1]}`, parent, time: `${startSeconds(url)}s` })}`;
  return path.length === 1 && /^\w{3,25}$/.test(path[0]) && path[0] !== 'directory'
    ? `https://player.twitch.tv/?${new URLSearchParams({ channel: path[0], parent })}` : null;
}

function facebookPlayer(url: URL, path: string[]): string | null {
  const watched = path[0] === 'watch' && videoId(url.searchParams.get('v'), NUMBER);
  if (!watched && path[0] !== 'reel' && !path.includes('videos')) return null;
  const href = watched ? `https://www.facebook.com/watch/?v=${url.searchParams.get('v')}` : `https://www.facebook.com${url.pathname}`;
  return `https://www.facebook.com/plugins/video.php?${new URLSearchParams({ href, show_text: 'false', autoplay: 'true' })}`;
}

const PLATFORMS: ReadonlyArray<{ site: string; hosts: RegExp; player: (url: URL, path: string[]) => string | null }> = [
  { site: 'YouTube', hosts: /^(?:(?:www\.|m\.|music\.)?youtube\.com|youtu\.be|www\.youtube-nocookie\.com)$/, player: youTubePlayer },
  {
    site: 'TikTok',
    hosts: /^(?:[a-z]+\.)?tiktok\.com$/,
    player: (_, path) => {
      const id = path[1] === 'video' ? videoId(path[2], NUMBER) : null;
      return id && `https://www.tiktok.com/player/v1/${id}?${new URLSearchParams({ autoplay: '1', controls: '0', rel: '0', closed_caption: '0' })}`;
    },
  },
  {
    site: 'Instagram',
    hosts: /^(?:www\.)?instagram\.com$/,
    player: (_, path) => {
      // A share link's code is not the video's own. It leads to the video's page first.
      const index = path[0] === 'share' ? -1 : path.findIndex((part) => ['p', 'reel', 'reels', 'tv'].includes(part));
      const id = index >= 0 ? videoId(path[index + 1]) : null;
      return id && `https://www.instagram.com/${path[index] === 'p' ? 'p' : 'reel'}/${id}/embed/`;
    },
  },
  { site: 'Facebook', hosts: /^(?:(?:www\.|m\.|web\.)?facebook\.com|fb\.watch)$/, player: facebookPlayer },
  { site: 'Vimeo', hosts: /^(?:(?:www\.|player\.)?vimeo\.com)$/, player: vimeoPlayer },
  { site: 'Twitch', hosts: /^(?:(?:www\.|m\.|clips\.)?twitch\.tv)$/, player: twitchPlayer },
];

/** Finds the page that plays the video behind a link, or null when the text is not a web address. */
export function resolveOnlineVideo(address: string): OnlineVideoAddress | null {
  const typed = address.trim();
  const complete = /^[a-z][a-z\d+.-]*:/i.test(typed);
  let url: URL;
  try { url = new URL(complete ? typed : `https://${typed}`); } catch { return null; }
  // A single word is no address, unless it is written as one: http://mediaserver/clip.mp4.
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !complete && !url.hostname.includes('.')
    || url.username || url.password) return null;
  const platform = PLATFORMS.find(({ hosts }) => hosts.test(url.hostname));
  const path = url.pathname.split('/').filter(Boolean);
  return {
    url: url.toString(),
    site: platform?.site ?? url.hostname.replace(/^www\./, ''),
    playerUrl: platform?.player(url, path) ?? url.toString(),
    start: startSeconds(url),
  };
}
