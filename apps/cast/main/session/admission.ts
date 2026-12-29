import { sign } from './identity';
import { HOST_LIMITS, Link } from './link';
import type { SessionNode } from './node';
import type { Peer } from './node-client';
import { LANE } from './secure-channel';
import { decodeHostControl, readMessage } from './wire';

/** Whether a member that says it hosts lets this machine in, which one that only says so does not. Leaves again at once. */
export async function letsIn({ client, clock, identity, server, timing }: SessionNode, peer: Peer): Promise<boolean> {
  const opened = await client.openChannel(peer).catch(() => null);
  if (!opened) return false;
  return new Promise((resolve) => {
    const settle = (isIn: boolean) => {
      clock.clearTimeout(timer);
      link.handlers = { message: () => undefined, closed: () => undefined };
      link.channel.destroy();
      resolve(isIn);
    };
    const link: Link = new Link({ ...opened, side: 'dialer', limits: HOST_LIMITS }, () => clock.now(), {
      message: (lane, bytes) => { if (lane === LANE.control && readMessage(decodeHostControl, bytes).t === 'admitted') settle(true); },
      closed: () => settle(false),
    });
    const timer = clock.setTimeout(() => settle(false), timing.lostMs);
    link.control({ t: 'auth', signature: sign(identity, 'channel-dialer', opened.transcript), port: server.port, held: null });
    link.channel.start(opened.head);
  });
}
