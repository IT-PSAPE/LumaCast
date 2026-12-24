import { describe, expect, it } from 'vitest';
import { fromWallTime, isTimeZone, toWallTime, youtubeTagsLength } from '@lumacast/stream-model';

describe('wall-clock time in a time zone', () => {
  it.each([
    ['2027-01-03T10:00', 'Europe/London', '2027-01-03T10:00:00.000Z'],
    ['2027-07-04T10:00', 'Europe/London', '2027-07-04T09:00:00.000Z'],
    ['2027-07-04T00:30', 'Asia/Kolkata', '2027-07-03T19:00:00.000Z'],
    // Either side of the US clock change on 14 March 2027.
    ['2027-03-14T01:30', 'America/New_York', '2027-03-14T06:30:00.000Z'],
    ['2027-03-14T03:30', 'America/New_York', '2027-03-14T07:30:00.000Z'],
  ])('reads %s in %s', (wall, zone, iso) => {
    expect(new Date(fromWallTime(wall, zone)).toISOString()).toBe(iso);
    expect(toWallTime(Date.parse(iso), zone)).toBe(wall);
  });

  it('refuses dates and zones that do not exist', () => {
    expect(fromWallTime('2027-02-30T10:00', 'UTC')).toBeNaN();
    expect(fromWallTime('', 'UTC')).toBeNaN();
    expect(fromWallTime('2027-01-03T10:00', 'Mars/Base')).toBeNaN();
    expect(isTimeZone('')).toBe(false);
  });
});

it('counts tags as YouTube does', () => {
  expect(youtubeTagsLength([])).toBe(0);
  expect(youtubeTagsLength(['church', 'live service'])).toBe(6 + 1 + 14);
});
