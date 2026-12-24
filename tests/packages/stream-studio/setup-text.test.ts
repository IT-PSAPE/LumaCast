import { describe, expect, it } from 'vitest';
import { createDefaultYouTubeStreamDraft, createDefaultZoomMeetingSetup, type ZoomMeetingSetup } from '@lumacast/stream-model';
import { addDays, createPasscode, describeFailedParts, describeJoining, describeMeeting, describeStreamDetails, nextStart } from '../../../packages/stream-studio/src/features/channels/setup-text';

const now = Date.parse('2026-12-24T09:20:00Z');
const meeting = (patch: Partial<ZoomMeetingSetup>): ZoomMeetingSetup => ({
  ...createDefaultZoomMeetingSetup(), topic: 'Online Prayer', startTime: '2027-01-03T18:00', timeZone: 'Europe/London', ...patch,
});

describe('nextStart', () => {
  it('starts at the next full hour the first time', () => {
    expect(nextStart('', 'Europe/London', now)).toBe('2026-12-24T10:00');
  });

  it('keeps the day and time of the last one, a week later', () => {
    expect(nextStart('2026-12-20T10:00', 'Europe/London', now)).toBe('2026-12-27T10:00');
  });

  it('skips weeks that have passed, also when today is that weekday', () => {
    expect(nextStart('2026-10-04T10:00', 'Europe/London', now)).toBe('2026-12-27T10:00');
    expect(nextStart('2026-12-10T08:00', 'Europe/London', now)).toBe('2026-12-31T08:00');
    expect(nextStart('2026-12-10T19:00', 'Europe/London', now)).toBe('2026-12-24T19:00');
  });

  it('keeps the clock time when the clocks change', () => {
    expect(addDays('2027-03-21T10:00', 7)).toBe('2027-03-28T10:00');
  });
});

describe('describeMeeting', () => {
  it.each([
    [{ repeat: 'weekly', weekdays: [0], ends: 'count', endCount: 12 }, 'Online Prayer repeats every Sunday at 18:00, 12 times.'],
    [{ repeat: 'weekly', weekdays: [3, 0], ends: 'never' }, 'Online Prayer repeats every Sunday and Wednesday at 18:00.'],
    [{ repeat: 'weekly', repeatInterval: 2, weekdays: [0], ends: 'never' }, 'Online Prayer repeats every 2 weeks on Sunday at 18:00.'],
    [{ repeat: 'daily', ends: 'date', endDate: '2027-02-07' }, 'Online Prayer repeats every day at 18:00, until Sun 7 Feb 2027.'],
    [{ repeat: 'no-fixed-time' }, 'Online Prayer is ready whenever you start it.'],
  ] as Array<[Partial<ZoomMeetingSetup>, string]>)('says %o', (patch, text) => {
    expect(describeMeeting(meeting(patch))).toBe(text);
  });
});

describe('closed sections', () => {
  it('say what they are set to', () => {
    const draft = createDefaultYouTubeStreamDraft();
    expect(describeStreamDetails(draft, [], [], true)).toBe('No category, tags or playlist yet');
    expect(describeStreamDetails({ ...draft, categoryId: '29', tags: ['a', 'b', 'c'], playlistId: 'p' }, [{ id: '29', title: 'Nonprofits & Activism' }], [{ id: 'p', title: 'Sunday Services' }], true))
      .toBe('Nonprofits & Activism, 3 tags, in Sunday Services');
    expect(describeJoining(meeting({ passcode: '123456', arrival: 'early-10' }))).toBe('Passcode on, people join up to 10 minutes early');
  });
});

it('names what did not reach YouTube', () => {
  expect(describeFailedParts('created', ['thumbnail'])).toEqual({ title: 'Stream created without its thumbnail', description: 'The picture did not reach YouTube.' });
  expect(describeFailedParts('created', ['details', 'playlist']).description).toBe('YouTube did not take the details and playlist.');
});

it('makes six-digit passcodes', () => {
  for (let index = 0; index < 50; index += 1) expect(createPasscode()).toMatch(/^\d{6}$/);
});
