/** The words and dates of the stream and meeting dialogs. Pure, so they can be tested without drawing a dialog. */
import { fromWallTime, toWallTime, type YouTubeChoice, type YouTubeStreamDraft, type YouTubeStreamPart, type ZoomMeetingSetup } from '@lumacast/stream-model';

export function computerTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** Days are counted on the calendar, not in hours, so a clock change does not move the time. */
export function addDays(wallTime: string, days: number): string {
  const date = new Date(`${wallTime.slice(0, 10)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return `${date.toISOString().slice(0, 10)}${wallTime.slice(10)}`;
}

export function weekdayOf(wallTime: string): number {
  return new Date(`${wallTime.slice(0, 10)}T00:00:00Z`).getUTCDay();
}

/** The same day and time a week after the last one, or later if that has passed. Without a last one, the next full hour. */
export function nextStart(lastWallTime: string, timeZone: string, now: number = Date.now()): string {
  if (Number.isFinite(fromWallTime(lastWallTime, timeZone))) {
    let next = addDays(lastWallTime, 7);
    const today = toWallTime(now, timeZone);
    if (next < today) {
      const daysBehind = Math.round((Date.parse(`${today.slice(0, 10)}T00:00:00Z`) - Date.parse(`${next.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
      next = addDays(next, Math.ceil(daysBehind / 7) * 7);
      if (next <= today) next = addDays(next, 7);
    }
    return next;
  }
  const hour = 60 * 60 * 1000;
  return `${toWallTime(now + hour, timeZone).slice(0, 13)}:00`;
}

/** `today, 10:00` or `Sun 27 Dec, 10:00`. */
export function formatMoment(wallTime: string, today: string = toWallTime(Date.now(), computerTimeZone())): string {
  const clock = wallTime.slice(11, 16);
  if (wallTime.slice(0, 10) === today.slice(0, 10)) return `today, ${clock}`;
  const date = new Date(`${wallTime.slice(0, 10)}T00:00:00Z`);
  const part = (options: Intl.DateTimeFormatOptions) => date.toLocaleDateString(undefined, { timeZone: 'UTC', ...options });
  const year = wallTime.slice(0, 4) === today.slice(0, 4) ? '' : ` ${wallTime.slice(0, 4)}`;
  return `${part({ weekday: 'short' })} ${date.getUTCDate()} ${part({ month: 'short' })}${year}, ${clock}`;
}

function listWords(words: readonly string[]): string {
  return new Intl.ListFormat('en', { type: 'conjunction' }).format(words);
}

function sentence(parts: readonly string[]): string {
  const text = parts.filter(Boolean).join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function describeStreamDetails(draft: YouTubeStreamDraft, categories: readonly YouTubeChoice[], playlists: readonly YouTubeChoice[], playlistKnown: boolean): string {
  const category = categories.find((choice) => choice.id === draft.categoryId)?.title ?? '';
  const playlist = playlists.find((choice) => choice.id === draft.playlistId)?.title;
  const tags = draft.tags.length === 0 ? '' : draft.tags.length === 1 ? '1 tag' : `${draft.tags.length} tags`;
  if (!draft.categoryId && !draft.playlistId && !tags) return playlistKnown ? 'No category, tags or playlist yet' : 'No category or tags yet';
  return sentence([category, tags, playlist ? `in ${playlist}` : '']);
}

export function describePlayback(draft: YouTubeStreamDraft): string {
  const latency = { normal: 'Normal', low: 'Low', ultraLow: 'Ultra low' }[draft.latency];
  return `${latency} latency, rewind ${draft.rewind ? 'on' : 'off'}, embedding ${draft.embedding ? 'on' : 'off'}`;
}

export function describeStartAndStop(draft: YouTubeStreamDraft): string {
  return `${draft.autoStart ? 'Goes live when video arrives' : 'Goes live when you press Play'}, ${draft.autoStop ? 'ends if video stops' : 'stays open if video drops'}`;
}

const PART_WORDS: Record<YouTubeStreamPart, { noun: string; reason: string }> = {
  details: { noun: 'details', reason: 'The category, tags and other details did not reach YouTube.' },
  thumbnail: { noun: 'thumbnail', reason: 'The picture did not reach YouTube.' },
  playlist: { noun: 'playlist', reason: 'YouTube did not add it to the playlist.' },
};

/** What to say when the stream itself is fine and some of what goes with it is not. */
export function describeFailedParts(done: 'created' | 'saved', failed: readonly YouTubeStreamPart[]): { title: string; description: string } {
  const [only] = failed;
  if (failed.length === 1 && only) return { title: `Stream ${done} without its ${PART_WORDS[only].noun}`, description: PART_WORDS[only].reason };
  return { title: `Stream ${done}, but not all of it`, description: `YouTube did not take the ${listWords(failed.map((part) => PART_WORDS[part].noun))}.` };
}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

/** `Online Prayer repeats every Sunday at 18:00, 12 times.` */
export function describeMeeting(setup: ZoomMeetingSetup): string {
  const { topic, repeat, repeatInterval, startTime } = setup;
  if (repeat === 'no-fixed-time') return `${topic} is ready whenever you start it.`;
  if (repeat === 'none') return `${topic} is set for ${formatMoment(startTime, toWallTime(Date.now(), setup.timeZone))}.`;
  const unit = { daily: 'day', weekly: 'week', monthly: 'month' }[repeat];
  const days = listWords([...setup.weekdays].sort((a, b) => a - b).map((day) => WEEKDAYS[day]!));
  const every = repeat === 'weekly' && repeatInterval === 1 ? `every ${days}` : `${repeatInterval === 1 ? `every ${unit}` : `every ${repeatInterval} ${unit}s`}${repeat === 'weekly' ? ` on ${days}` : ''}`;
  const end = setup.ends === 'count' ? `, ${setup.endCount === 1 ? 'once' : `${setup.endCount} times`}`
    : setup.ends === 'date' ? `, until ${formatMoment(`${setup.endDate}T00:00`, '').slice(0, -7)}` : '';
  return `${topic} repeats ${every} at ${startTime.slice(11, 16)}${end}.`;
}

export function describeJoining(setup: ZoomMeetingSetup): string {
  const arrival = setup.arrival === 'start' ? 'people join once the meeting starts'
    : setup.arrival === 'any-time' ? 'people join any time' : `people join up to ${setup.arrival.slice('early-'.length)} minutes early`;
  return sentence([setup.passcode ? 'passcode on' : 'no passcode', arrival, setup.registration === 'none' ? '' : 'registration needed']);
}

export function describeSound(setup: ZoomMeetingSetup): string {
  return `People join ${setup.muteOnEntry ? 'muted' : 'with sound on'}, with video ${setup.participantVideo ? 'on' : 'off'}`;
}

export function describeKeeping(setup: ZoomMeetingSetup): string {
  return `${setup.cloudRecording ? 'Recorded to the Zoom cloud' : 'No cloud recording'}, chat ${setup.keepChat ? 'is kept' : 'ends'} ${setup.keepChat ? 'after' : 'with'} the meeting`;
}

/** Six digits, fresh for every meeting. */
export function createPasscode(): string {
  const [value = 0] = crypto.getRandomValues(new Uint32Array(1));
  return String(value % 1_000_000).padStart(6, '0');
}
