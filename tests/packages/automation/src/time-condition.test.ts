import { describe, expect, it } from 'vitest';
import type { TimeCondition } from '../../../../packages/automation/src/model';
import { describeTimeCondition, isClockTime, matchesTime } from '../../../../packages/automation/src/time-condition';

function at(time: string, seconds = 0): Date {
  const [hours, minutes] = time.split(':').map(Number);
  return new Date(2026, 0, 1, hours, minutes, seconds);
}

function holds(when: TimeCondition, times: string[]): boolean[] {
  return times.map((time) => matchesTime(when, at(time)));
}

describe('matchesTime', () => {
  it('before excludes the time itself', () => {
    expect(holds({ kind: 'before', time: '11:00' }, ['00:00', '10:59', '11:00', '23:59'])).toEqual([true, true, false, false]);
  });

  it('after includes the time itself, until midnight', () => {
    expect(holds({ kind: 'after', time: '11:00' }, ['00:00', '10:59', '11:00', '23:59'])).toEqual([false, false, true, true]);
  });

  it('at holds for that one minute only, whatever the seconds', () => {
    const when: TimeCondition = { kind: 'at', time: '11:00' };
    expect(holds(when, ['10:59', '11:00', '11:01'])).toEqual([false, true, false]);
    expect(matchesTime(when, at('11:00', 59))).toBe(true);
  });

  it('between includes from and excludes to', () => {
    expect(holds({ kind: 'between', from: '09:00', to: '17:00' }, ['08:59', '09:00', '16:59', '17:00'])).toEqual([false, true, true, false]);
  });

  it('between passes midnight when to is earlier than from', () => {
    const when: TimeCondition = { kind: 'between', from: '22:00', to: '06:00' };
    expect(holds(when, ['21:59', '22:00', '23:59', '00:00', '05:59', '06:00', '12:00'])).toEqual([false, true, true, true, true, false, false]);
  });

  it('between with from equal to to is an empty range', () => {
    expect(holds({ kind: 'between', from: '09:00', to: '09:00' }, ['00:00', '08:59', '09:00', '09:01', '23:59'])).toEqual([false, false, false, false, false]);
  });
});

describe('isClockTime', () => {
  it.each(['00:00', '09:05', '23:59'])('accepts %s', (value) => {
    expect(isClockTime(value)).toBe(true);
  });

  it.each(['24:00', '12:60', '9:00', '09:5', '', '12:00:00', 1200, null, undefined])('rejects %s', (value) => {
    expect(isClockTime(value)).toBe(false);
  });
});

describe('describeTimeCondition', () => {
  it('words each kind', () => {
    expect(describeTimeCondition({ kind: 'before', time: '11:00' })).toBe('Before 11:00');
    expect(describeTimeCondition({ kind: 'after', time: '11:00' })).toBe('After 11:00');
    expect(describeTimeCondition({ kind: 'at', time: '11:00' })).toBe('At 11:00');
    expect(describeTimeCondition({ kind: 'between', from: '09:00', to: '17:00' })).toBe('09:00 to 17:00');
  });
});
