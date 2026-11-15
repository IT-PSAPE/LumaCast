import { describe, expect, it } from 'vitest';
import { decideMediaActivation, type MediaActivationInput } from '../../../../packages/playback/src/media-activation';

const cases: Array<[string, MediaActivationInput, ReturnType<typeof decideMediaActivation>]> = [
  ['pauses while inactive even when it was active and restart is enabled', {
    wasActive: true,
    active: false,
    restartOnEntry: true,
    playOnEntry: true,
    ended: false,
  }, 'pause'],
  ['preserves an already active element without restarting or replaying', {
    wasActive: true,
    active: true,
    restartOnEntry: true,
    playOnEntry: true,
    ended: false,
  }, 'preserve'],
  ['restarts a fresh active element when restart-on-entry is enabled', {
    wasActive: false,
    active: true,
    restartOnEntry: true,
    playOnEntry: true,
    ended: false,
  }, 'restart'],
  ['restarts ended media when restart-on-entry is enabled', {
    wasActive: false,
    active: true,
    restartOnEntry: true,
    playOnEntry: false,
    ended: true,
  }, 'restart'],
  ['plays a fresh active element when play-on-entry is enabled and it has not ended', {
    wasActive: false,
    active: true,
    restartOnEntry: false,
    playOnEntry: true,
    ended: false,
  }, 'play'],
  ['preserves a fresh active element when play-on-entry is disabled', {
    wasActive: false,
    active: true,
    restartOnEntry: false,
    playOnEntry: false,
    ended: false,
  }, 'preserve'],
  ['preserves ended media when restart-on-entry is disabled', {
    wasActive: false,
    active: true,
    restartOnEntry: false,
    playOnEntry: true,
    ended: true,
  }, 'preserve'],
];

describe('decideMediaActivation', () => {
  it.each(cases)('%s', (_description, input, expected) => {
    expect(decideMediaActivation(input)).toBe(expected);
  });
});
