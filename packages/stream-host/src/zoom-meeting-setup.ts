/** Turns a meeting setup into Zoom API bodies and back. No requests here. */
import {
  createDefaultZoomMeetingSetup, fromWallTime, isTimeZone, toWallTime, ZOOM_ARRIVALS, ZOOM_AUDIO, ZOOM_MAX_OCCURRENCES,
  type ZoomArrival, type ZoomMeetingSetup, type ZoomMeetingUpdate,
} from '@lumacast/stream-model';

export interface ZoomOccurrenceResource { occurrence_id?: string | number; start_time?: string; duration?: number; status?: string }

export interface ZoomMeetingResource {
  id?: number | string;
  topic?: string;
  agenda?: string;
  type?: number;
  start_time?: string;
  duration?: number;
  timezone?: string;
  status?: string;
  password?: string;
  join_url?: string;
  occurrences?: ZoomOccurrenceResource[];
  recurrence?: { type?: number; repeat_interval?: number; weekly_days?: string; monthly_day?: number; monthly_week?: number; end_times?: number; end_date_time?: string };
  settings?: {
    join_before_host?: boolean;
    jbh_time?: number;
    meeting_authentication?: boolean;
    approval_type?: number;
    alternative_hosts?: string;
    mute_upon_entry?: boolean;
    participant_video?: boolean;
    audio?: string;
    auto_recording?: string;
    continuous_meeting_chat?: { enable?: boolean };
  };
}

type Body = Record<string, unknown> & { settings: Record<string, unknown> };

const RECURRENCE_TYPES = { daily: 1, weekly: 2, monthly: 3 } as const;
const MAX_INTERVALS = { daily: 99, weekly: 50, monthly: 10 } as const;
const APPROVAL_TYPES = { automatic: 0, manual: 1, none: 2 } as const;
/** What one date of a repeating meeting can change on its own. Zoom ignores anything else. */
const OCCURRENCE_FIELDS = ['agenda', 'start_time', 'duration'];
const OCCURRENCE_SETTINGS = ['join_before_host', 'mute_upon_entry', 'participant_video', 'auto_recording'];

function arrivalMinutes(arrival: ZoomArrival): number {
  return arrival.startsWith('early-') ? Number(arrival.slice('early-'.length)) : 0;
}

/** The day comes from the start date, so moving the first meeting moves the rest. */
function monthlyRule({ startTime, monthlyWeek }: ZoomMeetingSetup): Record<string, unknown> {
  const day = Number(startTime.slice(8, 10));
  if (monthlyWeek === 0) return { monthly_day: day };
  const weekday = new Date(`${startTime}:00Z`).getUTCDay();
  return { monthly_week: monthlyWeek === -1 || day > 28 ? -1 : Math.ceil(day / 7), monthly_week_day: weekday + 1 };
}

function recurrenceBody(setup: ZoomMeetingSetup): Record<string, unknown> | undefined {
  const { repeat } = setup;
  if (repeat === 'none' || repeat === 'no-fixed-time') return undefined;
  if (setup.repeatInterval > MAX_INTERVALS[repeat]) throw new Error('Zoom cannot repeat a meeting that far apart.');
  const end: Record<string, unknown> = {};
  if (setup.ends === 'never') end.end_times = 0;
  else if (setup.ends === 'count') end.end_times = Math.min(setup.endCount, ZOOM_MAX_OCCURRENCES);
  else {
    const last = fromWallTime(`${setup.endDate}T23:59`, setup.timeZone);
    if (!Number.isFinite(last) || last < fromWallTime(setup.startTime, setup.timeZone)) throw new Error('Choose an end date after the first meeting.');
    end.end_date_time = new Date(last).toISOString().replace('.000Z', 'Z');
  }
  if (repeat === 'weekly' && setup.weekdays.length === 0) throw new Error('Choose at least one day for the meeting.');
  return {
    type: RECURRENCE_TYPES[repeat],
    repeat_interval: setup.repeatInterval,
    // Zoom counts days from 1, Sunday.
    ...(repeat === 'weekly' ? { weekly_days: [...setup.weekdays].sort((a, b) => a - b).map((day) => day + 1).join(',') } : {}),
    ...(repeat === 'monthly' ? monthlyRule(setup) : {}),
    ...end,
  };
}

function meetingBody(setup: ZoomMeetingSetup): Body {
  const topic = setup.topic.trim();
  if (!topic || topic.length > 200) throw new Error('Enter a meeting name between 1 and 200 characters.');
  if (!isTimeZone(setup.timeZone)) throw new Error('Choose a time zone for the meeting.');
  if (setup.passcode && !/^[\x21-\x7e]{1,10}$/.test(setup.passcode)) throw new Error('Use up to 10 letters, numbers or symbols in the passcode.');
  const fixedTime = setup.repeat !== 'no-fixed-time';
  if (fixedTime && !Number.isFinite(fromWallTime(setup.startTime, setup.timeZone))) throw new Error('Choose a meeting start time in the future.');
  const recurrence = recurrenceBody(setup);
  return {
    topic,
    agenda: setup.agenda.trim(),
    type: setup.repeat === 'no-fixed-time' ? 3 : recurrence ? 8 : 2,
    // Without a Z this is local to `timezone`.
    ...(fixedTime ? { start_time: `${setup.startTime}:00`, timezone: setup.timeZone, duration: setup.durationMinutes } : {}),
    ...(recurrence ? { recurrence } : {}),
    password: setup.passcode,
    settings: {
      join_before_host: setup.arrival !== 'start',
      jbh_time: arrivalMinutes(setup.arrival),
      meeting_authentication: setup.signedInOnly,
      approval_type: APPROVAL_TYPES[setup.registration],
      alternative_hosts: setup.alternativeHosts.join(';'),
      mute_upon_entry: setup.muteOnEntry,
      participant_video: setup.participantVideo,
      audio: setup.audio,
      auto_recording: setup.cloudRecording ? 'cloud' : 'none',
      continuous_meeting_chat: { enable: setup.keepChat },
    },
  };
}

function checkFuture(setup: ZoomMeetingSetup): void {
  if (setup.repeat !== 'no-fixed-time' && fromWallTime(setup.startTime, setup.timeZone) < Date.now() - 60_000) throw new Error('Choose a meeting start time in the future.');
}

export function createMeetingBody(setup: ZoomMeetingSetup): Record<string, unknown> {
  const body = meetingBody(setup);
  checkFuture(setup);
  return {
    ...body,
    // An empty passcode means none, rather than one Zoom makes up.
    ...(setup.passcode ? {} : { password: undefined, default_password: false }),
    // LumaCast cannot let people in from a waiting room, so its meetings never use one.
    settings: { ...body.settings, waiting_room: false },
  };
}

/** Only what changed, or null when nothing did. */
export function updateMeetingBody({ setup, previous, occurrenceId }: ZoomMeetingUpdate): Record<string, unknown> | null {
  const next = meetingBody(setup);
  const before = meetingBody(previous);
  const differs = (key: string) => JSON.stringify(next[key]) !== JSON.stringify(before[key]);
  const settingsDiffer = (key: string) => JSON.stringify(next.settings[key]) !== JSON.stringify(before.settings[key]);
  const changed = new Set(Object.keys({ ...next, ...before }).filter((key) => key !== 'settings' && differs(key)));
  let settings = Object.keys(next.settings).filter(settingsDiffer);
  if (occurrenceId !== null) {
    for (const key of [...changed]) if (!OCCURRENCE_FIELDS.includes(key)) changed.delete(key);
    settings = settings.filter((key) => OCCURRENCE_SETTINGS.includes(key));
  } else {
    // How early people may join only counts next to whether they may.
    if (settings.includes('jbh_time') && !settings.includes('join_before_host')) settings.push('join_before_host');
    // When a meeting happens is one answer: Zoom needs all of it to work out the dates again.
    const timing = ['type', 'start_time', 'timezone', 'recurrence'];
    if (timing.some((key) => changed.has(key))) for (const key of timing) if (next[key] !== undefined) changed.add(key);
  }
  if (changed.has('start_time')) checkFuture(setup);
  if (changed.size === 0 && settings.length === 0) return null;
  return {
    ...Object.fromEntries([...changed].flatMap((key) => next[key] === undefined ? [] : [[key, next[key]]])),
    ...(settings.length ? { settings: Object.fromEntries(settings.map((key) => [key, next.settings[key]])) } : {}),
  };
}

function readArrival(settings: NonNullable<ZoomMeetingResource['settings']>): ZoomArrival {
  if (!settings.join_before_host) return 'start';
  return ZOOM_ARRIVALS.find((arrival) => arrival === `early-${settings.jbh_time}`) ?? 'any-time';
}

/** `occurrence` reads one date of a repeating meeting. */
export function readMeetingSetup(meeting: ZoomMeetingResource, occurrence?: ZoomOccurrenceResource): ZoomMeetingSetup {
  const defaults = createDefaultZoomMeetingSetup();
  const { settings = {}, recurrence } = meeting;
  const timeZone = meeting.timezone && isTimeZone(meeting.timezone) ? meeting.timezone : defaults.timeZone;
  const start = Date.parse(occurrence?.start_time ?? meeting.start_time ?? meeting.occurrences?.[0]?.start_time ?? '');
  const repeat = meeting.type === 3 ? 'no-fixed-time'
    : meeting.type === 8 ? (['daily', 'weekly', 'monthly'] as const)[(recurrence?.type ?? 2) - 1] ?? 'weekly' : 'none';
  const seriesEnd = Date.parse(recurrence?.end_date_time ?? '');
  return {
    topic: meeting.topic ?? '',
    agenda: meeting.agenda ?? '',
    startTime: Number.isFinite(start) ? toWallTime(start, timeZone) : '',
    durationMinutes: occurrence?.duration || meeting.duration || defaults.durationMinutes,
    timeZone,
    repeat,
    repeatInterval: Math.max(1, recurrence?.repeat_interval ?? 1),
    weekdays: (recurrence?.weekly_days ?? '').split(',').flatMap((day) => /^[1-7]$/.test(day.trim()) ? [Number(day) - 1] : []),
    monthlyWeek: recurrence?.type === 3 && [-1, 1, 2, 3, 4].includes(recurrence.monthly_week ?? 0) ? recurrence.monthly_week! : 0,
    ends: Number.isFinite(seriesEnd) ? 'date' : recurrence?.end_times ? 'count' : meeting.type === 8 ? 'never' : defaults.ends,
    endDate: Number.isFinite(seriesEnd) ? toWallTime(seriesEnd, timeZone).slice(0, 10) : '',
    endCount: Math.min(ZOOM_MAX_OCCURRENCES, recurrence?.end_times || defaults.endCount),
    passcode: meeting.password ?? '',
    arrival: readArrival(settings),
    signedInOnly: settings.meeting_authentication ?? false,
    registration: settings.approval_type === 0 ? 'automatic' : settings.approval_type === 1 ? 'manual' : 'none',
    alternativeHosts: (settings.alternative_hosts ?? '').split(/[;,]/).map((host) => host.trim()).filter(Boolean),
    muteOnEntry: settings.mute_upon_entry ?? false,
    participantVideo: settings.participant_video ?? false,
    audio: ZOOM_AUDIO.find((audio) => audio === settings.audio) ?? defaults.audio,
    cloudRecording: settings.auto_recording === 'cloud',
    keepChat: settings.continuous_meeting_chat?.enable ?? false,
  };
}

/** The dates of a repeating meeting that have not finished, nearest first. */
export function remainingOccurrences(meeting: ZoomMeetingResource): ZoomOccurrenceResource[] {
  const now = Date.now();
  return (meeting.occurrences ?? [])
    .filter((item) => item.occurrence_id !== undefined && item.status !== 'deleted' && Date.parse(item.start_time ?? '') + (item.duration ?? 0) * 60_000 > now)
    .sort((a, b) => Date.parse(a.start_time!) - Date.parse(b.start_time!));
}
