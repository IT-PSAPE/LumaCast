import { describe, expect, it } from 'vitest';
import { StreamBacklog } from '../../../packages/stream-host/src/stream-backlog';
import { flvSetup, picture, pictures, seen } from './flv';

const takeAll = (backlog: StreamBacklog) => {
  const taken: Buffer[] = [];
  for (let bytes = backlog.take(); bytes; bytes = backlog.take()) taken.push(bytes);
  return seen(Buffer.concat(taken));
};
const every = (from: number, to: number) => Array.from({ length: (to - from) / 100 }, (_, index) => from + index * 100);

function encoded(to: number, limits?: { bytes: number; ms: number }) {
  const backlog = new StreamBacklog(limits);
  backlog.begin();
  backlog.push(Buffer.concat([flvSetup(), pictures(0, to)]));
  return backlog;
}

describe('stream backlog', () => {
  it('puts tags together however the encoder\'s pipe cuts them', () => {
    const backlog = new StreamBacklog();
    backlog.begin();
    const bytes = Buffer.concat([flvSetup('one'), pictures(0, 2_000)]);
    for (let at = 0; at < bytes.byteLength; at += 7) backlog.push(bytes.subarray(at, at + 7));
    expect(backlog.open().setup.toString('latin1')).toContain('one');
    expect(takeAll(backlog)).toEqual(every(0, 2_000));
    expect(backlog.take()).toBeNull();
    expect(backlog.exhausted).toBe(false);
  });

  it('starts the next connection at a key picture just before what the service has', () => {
    const backlog = encoded(5_000);
    backlog.open();
    takeAll(backlog);
    backlog.confirm(4_400);
    backlog.push(pictures(5_000, 6_000));
    expect(backlog.open().from).toBe(2_000);
    expect(takeAll(backlog)).toEqual(every(2_000, 6_000));
    expect(backlog.lostMs).toBe(0);
    expect(backlog.behindMs).toBe(1_500);
  });

  it('gives each encoder a connection and headers of its own, on one clock', () => {
    const backlog = encoded(2_000);
    backlog.open();
    backlog.begin();
    backlog.push(Buffer.concat([flvSetup('second'), pictures(0, 1_000)]));
    expect(backlog.current).toBe(false);
    expect(takeAll(backlog)).toEqual(every(0, 2_000));
    expect(backlog.exhausted).toBe(true);
    backlog.close();
    expect(backlog.current).toBe(true);
    const { setup, from } = backlog.open();
    expect(setup.toString('latin1')).toContain('second');
    expect(from).toBe(1_900);
    expect(takeAll(backlog)).toEqual(every(0, 1_000));
    expect(backlog.behindMs).toBe(900);
  });

  it('forgets an encoder that made nothing', () => {
    const backlog = new StreamBacklog();
    backlog.begin();
    backlog.begin();
    expect(backlog.ready).toBe(false);
    backlog.push(Buffer.concat([flvSetup(), picture(0)]));
    // A connection cannot start without a key picture.
    expect(backlog.ready).toBe(false);
    // Nor may one that never got that far keep the next encoder waiting.
    backlog.begin();
    backlog.push(Buffer.concat([flvSetup('next'), picture(0, true)]));
    expect(backlog.ready).toBe(true);
    expect(backlog.open().setup.toString('latin1')).toContain('next');
  });

  it('gives up whole seconds, oldest first, and says how much, once it is full', () => {
    const backlog = encoded(3_000, { bytes: Infinity, ms: 4_000 });
    backlog.open();
    backlog.confirm(0);
    backlog.push(pictures(3_000, 6_500));
    expect(takeAll(backlog)[0]).toBe(3_000);
    expect(backlog.lostMs).toBe(3_000);
    expect(backlog.behindMs).toBe(3_400);
  });

  it('gives up an earlier encoder\'s work by size, and tells the connection that carried it', () => {
    const backlog = encoded(1_000, { bytes: 40_000, ms: Infinity });
    backlog.open();
    const { serial } = backlog;
    backlog.begin();
    backlog.push(Buffer.concat([flvSetup(), pictures(0, 1_000, 4_500)]));
    expect(backlog.serial).not.toBe(serial);
    expect(backlog.ready).toBe(true);
  });

  it('drops what nobody has seen yet when it was never connected', () => {
    const backlog = encoded(5_500);
    backlog.skipToNewest();
    expect(backlog.open().from).toBe(5_000);
    expect(backlog.lostMs).toBe(0);
  });
});
