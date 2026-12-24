/** How a YouTube stream and a Zoom meeting are set up: what the create and edit dialogs hold and the host sends. */

export type YouTubePrivacy = 'public' | 'unlisted' | 'private';
export type YouTubeLatency = 'normal' | 'low' | 'ultraLow';

export const YOUTUBE_LATENCIES: readonly YouTubeLatency[] = ['normal', 'low', 'ultraLow'];
export const YOUTUBE_TITLE_LENGTH = 100;
export const YOUTUBE_DESCRIPTION_LENGTH = 5000;
/** YouTube's limit for all tags together, counted by `youtubeTagsLength`. */
export const YOUTUBE_TAGS_LENGTH = 500;
export const YOUTUBE_THUMBNAIL_BYTES = 50 * 1024 * 1024;

export interface YouTubeStreamDraft {
  title: string;
  description: string;
  /** ISO time. */
  scheduledStartTime: string;
  privacy: YouTubePrivacy;
  /** YouTube requires an answer, so there is no default the first time. */
  madeForKids: boolean | null;
  /** A thumbnail picked in LumaCast and held by the host; '' for none. */
  thumbnailId: string;
  /** '' leaves YouTube's own choice. */
  categoryId: string;
  /** '' for none. */
  playlistId: string;
  tags: string[];
  /** BCP-47 code; '' when not set. */
  language: string;
  paidPromotion: boolean;
  alteredContent: boolean;
  latency: YouTubeLatency;
  rewind: boolean;
  embedding: boolean;
  autoStart: boolean;
  autoStop: boolean;
}

/** YouTube counts the commas between tags, and wraps a tag with a space in quotes. */
export function youtubeTagsLength(tags: readonly string[]): number {
  return tags.reduce((total, tag) => total + tag.length + (/\s/.test(tag) ? 2 : 0), Math.max(0, tags.length - 1));
}

export function createDefaultYouTubeStreamDraft(): YouTubeStreamDraft {
  return {
    title: '', description: '', scheduledStartTime: '', privacy: 'public', madeForKids: null, thumbnailId: '',
    categoryId: '', playlistId: '', tags: [], language: '', paidPromotion: false, alteredContent: false,
    latency: 'normal', rewind: true, embedding: true, autoStart: false, autoStop: false,
  };
}

export interface YouTubeThumbnail {
  id: string;
  name: string;
  bytes: number;
  /** Small data URL to draw. */
  previewUrl: string;
}

/** Why a picked file or address gave no thumbnail. */
export type YouTubeThumbnailProblem =
  | { problem: 'too-large'; name: string; bytes: number }
  | { problem: 'not-an-image'; name: string }
  | { problem: 'not-found' };

export type YouTubeThumbnailResult = YouTubeThumbnail | YouTubeThumbnailProblem;

export interface YouTubeChoice { id: string; title: string }

export interface YouTubeStreamOptions {
  /** The categories YouTube offers in the channel's country. */
  categories: YouTubeChoice[];
  playlists: YouTubeChoice[];
}

/** What is set after the stream itself exists. Each can fail alone and is retried alone. */
export type YouTubeStreamPart = 'details' | 'thumbnail' | 'playlist';

export interface YouTubeStreamDetails {
  draft: YouTubeStreamDraft;
  /** The stream has started, so YouTube keeps its start time, latency and auto start as they are. */
  started: boolean;
  thumbnailUrl: string;
}

export type ZoomRepeat = 'none' | 'daily' | 'weekly' | 'monthly' | 'no-fixed-time';
/** When people can enter: once the host starts it, some minutes early, or any time. */
export type ZoomArrival = 'start' | 'early-5' | 'early-10' | 'early-15' | 'any-time';
export type ZoomRegistration = 'none' | 'automatic' | 'manual';
export type ZoomAudio = 'both' | 'voip' | 'telephony';
export type ZoomSeriesEnd = 'never' | 'date' | 'count';

export const ZOOM_REPEATS: readonly ZoomRepeat[] = ['none', 'daily', 'weekly', 'monthly', 'no-fixed-time'];
export const ZOOM_ARRIVALS: readonly ZoomArrival[] = ['start', 'early-5', 'early-10', 'early-15', 'any-time'];
export const ZOOM_REGISTRATIONS: readonly ZoomRegistration[] = ['none', 'automatic', 'manual'];
export const ZOOM_AUDIO: readonly ZoomAudio[] = ['both', 'voip', 'telephony'];
export const ZOOM_SERIES_ENDS: readonly ZoomSeriesEnd[] = ['never', 'date', 'count'];
export const ZOOM_TOPIC_LENGTH = 200;
export const ZOOM_AGENDA_LENGTH = 2000;
export const ZOOM_PASSCODE_LENGTH = 10;
export const ZOOM_MAX_OCCURRENCES = 60;
export const ZOOM_MAX_DURATION_MINUTES = 1440;

export interface ZoomMeetingSetup {
  topic: string;
  agenda: string;
  /** Wall-clock time in `timeZone`, `YYYY-MM-DDTHH:mm`. */
  startTime: string;
  durationMinutes: number;
  timeZone: string;
  repeat: ZoomRepeat;
  /** Every how many days, weeks or months. */
  repeatInterval: number;
  /** 0 is Sunday. */
  weekdays: number[];
  /** A monthly meeting made in Zoom can follow a week of the month: 1 to 4, or -1 for the last. 0 follows the date. */
  monthlyWeek: number;
  ends: ZoomSeriesEnd;
  /** `YYYY-MM-DD`, the last day a repeating meeting may fall on. */
  endDate: string;
  endCount: number;
  passcode: string;
  arrival: ZoomArrival;
  signedInOnly: boolean;
  registration: ZoomRegistration;
  alternativeHosts: string[];
  muteOnEntry: boolean;
  participantVideo: boolean;
  audio: ZoomAudio;
  cloudRecording: boolean;
  keepChat: boolean;
}

export function createDefaultZoomMeetingSetup(): ZoomMeetingSetup {
  return {
    topic: '', agenda: '', startTime: '', durationMinutes: 60, timeZone: 'UTC',
    repeat: 'none', repeatInterval: 1, weekdays: [], monthlyWeek: 0, ends: 'count', endDate: '', endCount: 12,
    passcode: '', arrival: 'start', signedInOnly: false, registration: 'none', alternativeHosts: [],
    muteOnEntry: true, participantVideo: false, audio: 'both', cloudRecording: false, keepChat: true,
  };
}

export interface ZoomMeetingDetails {
  setup: ZoomMeetingSetup;
  /** A repeating meeting: its next date, which can change alone, and how many dates remain. */
  series: { occurrenceId: string; next: ZoomMeetingSetup; count: number } | null;
}

export interface ZoomMeetingUpdate {
  setup: ZoomMeetingSetup;
  /** The setup the edit began from. Only what differs is sent, so settings LumaCast does not show stay as they are. */
  previous: ZoomMeetingSetup;
  /** Set to change one date of a repeating meeting. */
  occurrenceId: string | null;
}

const WALL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export function isTimeZone(value: string): boolean {
  if (!value) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return true; } catch { return false; }
}

/** The wall-clock time a moment has in a time zone, `YYYY-MM-DDTHH:mm`. */
export function toWallTime(timestamp: number, timeZone: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(timestamp).map((part) => [part.type, part.value]));
  return `${parts.year!.padStart(4, '0')}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** The moment a wall-clock time happens in a time zone; NaN when either is invalid. */
export function fromWallTime(wallTime: string, timeZone: string): number {
  const match = WALL_TIME.exec(wallTime);
  if (!match || !isTimeZone(timeZone)) return Number.NaN;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [number, number, number, number, number];
  const asUtc = Date.UTC(year, month - 1, day, hour, minute);
  if (new Date(asUtc).toISOString().slice(0, 16) !== wallTime) return Number.NaN;
  // The offset at the guess can differ from the offset at the answer across a clock change, so correct twice.
  let guess = asUtc;
  for (let pass = 0; pass < 2; pass += 1) guess += asUtc - Date.parse(`${toWallTime(guess, timeZone)}:00Z`);
  return guess;
}
