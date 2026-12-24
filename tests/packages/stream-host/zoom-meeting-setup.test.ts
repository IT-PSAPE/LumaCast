import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultZoomMeetingSetup, type ZoomMeetingSetup } from '@lumacast/stream-model';
import { decodeRemembered, decodeZoomMeetingSetup } from '../../../packages/stream-host/src/ipc-validation';
import { createMeetingBody, readMeetingSetup, updateMeetingBody } from '../../../packages/stream-host/src/zoom-meeting-setup';
import { ZoomLiveService } from '../../../packages/stream-host/src/zoom-live';

vi.mock('electron', () => ({ safeStorage: {} }));

beforeEach(() => { vi.useFakeTimers({ now: Date.parse('2026-12-24T09:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const setup = (patch: Partial<ZoomMeetingSetup> = {}): ZoomMeetingSetup => ({
  ...createDefaultZoomMeetingSetup(), topic: 'Online Prayer', startTime: '2026-12-27T18:00', timeZone: 'Europe/London', passcode: '482913', ...patch,
});
const weekly = (patch: Partial<ZoomMeetingSetup> = {}) => setup({ repeat: 'weekly', weekdays: [0], ...patch });

describe('creating a Zoom meeting', () => {
  it('sends local time with its zone', () => {
    expect(createMeetingBody(setup())).toMatchObject({ type: 2, start_time: '2026-12-27T18:00:00', timezone: 'Europe/London', duration: 60, password: '482913', settings: { waiting_room: false, join_before_host: false, approval_type: 2, auto_recording: 'none' } });
  });

  it('repeats on the chosen days until the chosen end', () => {
    expect(createMeetingBody(weekly({ weekdays: [3, 0] }))).toMatchObject({ type: 8, recurrence: { type: 2, repeat_interval: 1, weekly_days: '1,4', end_times: 12 } });
    expect(createMeetingBody(weekly({ ends: 'date', endDate: '2027-07-04' }))).toMatchObject({ recurrence: { end_date_time: '2027-07-04T22:59:00Z' } });
    expect(createMeetingBody(setup({ repeat: 'monthly', ends: 'never' }))).toMatchObject({ recurrence: { type: 3, monthly_day: 27, end_times: 0 } });
  });

  it('has no time when it has no set time', () => {
    const body = createMeetingBody(setup({ repeat: 'no-fixed-time', startTime: '' }));
    expect(body).toMatchObject({ type: 3 });
    expect(body).not.toHaveProperty('start_time');
    expect(body).not.toHaveProperty('recurrence');
  });

  it('asks for no passcode when the field is empty', () => {
    expect(createMeetingBody(setup({ passcode: '' }))).toMatchObject({ default_password: false });
  });

  it.each([
    [{ topic: '' }, /name/], [{ startTime: '2026-12-01T10:00' }, /future/], [{ passcode: 'has space' }, /passcode/], [{ repeat: 'weekly' as const }, /day/],
    [{ repeat: 'daily' as const, ends: 'date' as const, endDate: '2026-12-01' }, /end date/],
  ])('refuses %o', (patch, message) => {
    expect(() => createMeetingBody(setup(patch))).toThrow(message);
  });
});

describe('editing a Zoom meeting', () => {
  it('sends only what changed', () => {
    expect(updateMeetingBody({ previous: setup(), setup: setup({ muteOnEntry: false }), occurrenceId: null })).toEqual({ settings: { mute_upon_entry: false } });
    expect(updateMeetingBody({ previous: setup(), setup: setup(), occurrenceId: null })).toBeNull();
  });

  it('can change a meeting that already started without moving it', () => {
    const past = setup({ startTime: '2026-12-24T08:30' });
    expect(updateMeetingBody({ previous: past, setup: { ...past, agenda: 'New' }, occurrenceId: null })).toEqual({ agenda: 'New' });
  });

  it('sends the whole timing when any of it changes', () => {
    expect(updateMeetingBody({ previous: weekly(), setup: weekly({ weekdays: [0, 3] }), occurrenceId: null })).toEqual({
      type: 8, start_time: '2026-12-27T18:00:00', timezone: 'Europe/London', recurrence: { type: 2, repeat_interval: 1, weekly_days: '1,4', end_times: 12 },
    });
  });

  it('changes one date only in the ways Zoom allows', () => {
    expect(updateMeetingBody({ previous: weekly(), setup: weekly({ topic: 'Other', startTime: '2026-12-27T19:00', keepChat: false, participantVideo: true }), occurrenceId: '1798394400000' })).toEqual({
      start_time: '2026-12-27T19:00:00', settings: { participant_video: true },
    });
  });

  it('reads back what it sends', () => {
    const original = weekly({ weekdays: [0, 3], arrival: 'early-10', alternativeHosts: ['host@example.org'], registration: 'manual', cloudRecording: true, agenda: 'Prayer' });
    const body = createMeetingBody(original);
    expect(readMeetingSetup({ ...body, start_time: '2026-12-27T18:00:00Z' })).toEqual(original);
  });

  it('keeps a monthly meeting on its week of the month', () => {
    const lastSunday = readMeetingSetup({ type: 8, topic: 'Monthly', start_time: '2026-12-27T18:00:00Z', timezone: 'Europe/London', recurrence: { type: 3, repeat_interval: 1, monthly_week: -1, end_times: 3 } });
    expect(updateMeetingBody({ previous: lastSunday, setup: { ...lastSunday, endCount: 4 }, occurrenceId: null })).toMatchObject({ recurrence: { monthly_week: -1, monthly_week_day: 1, end_times: 4 } });
  });
});

describe('Zoom meetings over the network', () => {
  function service(answers: Record<string, unknown>) {
    const zoom = new ZoomLiveService('/unused', 'client', vi.fn(), vi.fn());
    const request = vi.spyOn(zoom as unknown as { apiRequest: (path: string, signal: AbortSignal, init?: RequestInit) => Promise<unknown> }, 'apiRequest')
      .mockImplementation(async (path) => {
        const key = Object.keys(answers).find((candidate) => path === candidate || path.startsWith(`${candidate}?type`));
        if (!key) throw new Error(`Unexpected request ${path}`);
        return answers[key];
      });
    return { zoom, request };
  }

  const series = {
    id: 98765432101, type: 8, topic: 'Online Prayer', timezone: 'Europe/London', duration: 60, recurrence: { type: 2, repeat_interval: 1, weekly_days: '1', end_times: 12 }, settings: {},
    occurrences: [
      { occurrence_id: '1', start_time: '2026-12-20T18:00:00Z', duration: 60, status: 'available' },
      { occurrence_id: '2', start_time: '2026-12-27T18:00:00Z', duration: 60, status: 'deleted' },
      { occurrence_id: '3', start_time: '2027-01-03T18:00:00Z', duration: 60, status: 'available' },
      { occurrence_id: '4', start_time: '2027-01-10T18:00:00Z', duration: 60, status: 'available' },
    ],
  };

  it('opens a repeating meeting at its next date', async () => {
    const { zoom } = service({ 'meetings/98765432101': series, 'meetings/98765432101?occurrence_id=3': { agenda: 'New year', start_time: '2027-01-03T18:00:00Z', duration: 90 } });
    expect(await zoom.getMeeting('98765432101')).toMatchObject({
      setup: { startTime: '2027-01-03T18:00', endCount: 2 }, series: { occurrenceId: '3', count: 2, next: { agenda: 'New year', topic: 'Online Prayer', repeat: 'weekly' } },
    });
  });

  it('lists a repeating meeting once, at its nearest date', async () => {
    const { zoom } = service({ 'users/me/meetings': { meetings: [
      { id: 98765432101, topic: 'Online Prayer', start_time: '2027-01-10T18:00:00Z', join_url: 'https://us02web.zoom.us/j/98765432101' },
      { id: 98765432101, topic: 'Online Prayer', start_time: '2027-01-03T18:00:00Z', join_url: 'https://us02web.zoom.us/j/98765432101' },
      { id: 98765432102, topic: 'Leaders', start_time: '2027-01-04T18:00:00Z', join_url: 'javascript:alert(1)' },
    ] } });
    expect(await zoom.listMeetings()).toMatchObject([
      { id: '98765432101', startTime: '2027-01-03T18:00:00Z', joinUrl: 'https://us02web.zoom.us/j/98765432101' }, { id: '98765432102', joinUrl: '' },
    ]);
  });

  it('asks Zoom nothing when nothing changed', async () => {
    const { zoom, request } = service({});
    await zoom.updateMeeting('98765432101', { previous: setup(), setup: setup(), occurrenceId: null });
    expect(request).not.toHaveBeenCalled();
  });
});

it('drops a remembered meeting it cannot read', () => {
  expect(decodeRemembered(setup(), decodeZoomMeetingSetup)).toEqual(setup());
  expect(decodeRemembered({ topic: 4 }, decodeZoomMeetingSetup)).toBeNull();
  expect(decodeRemembered(undefined, decodeZoomMeetingSetup)).toBeNull();
});
