import { sign } from './identity';
import { HOST_LIMITS, Link } from './link';
import { KEPT_OUT, type SessionNode } from './node';
import type { Peer } from './node-client';
import { LANE } from './secure-channel';
import { decodeHostProject, readMessage } from './wire';

/**
 * Whether a member that says it hosts lets this machine in and sends it the project, which is all a host has to do. One
 * that only says so does not, and one that cannot is of no use. Leaves again at once.
 */
export async function givesProject({ client, clock, identity, server, timing }: SessionNode, peer: Peer, isWanted: () => boolean): Promise<boolean> {
  const opened = await client.openChannel(peer).catch(() => null);
  if (!opened) return false;
  const deadline = clock.now() + timing.lostMs * KEPT_OUT;
  return new Promise((resolve) => {
    let timer: unknown;
    const settle = (result: boolean) => {
      clock.clearTimeout(timer);
      link.handlers = { message: () => undefined, closed: () => undefined };
      link.channel.destroy();
      resolve(result);
    };
    const link: Link = new Link({ ...opened, side: 'dialer', limits: HOST_LIMITS }, () => clock.now(), {
      message: (lane, bytes) => { if (lane === LANE.project && readMessage(decodeHostProject, bytes).t === 'snapshot') settle(true); },
      closed: () => settle(false),
    });
    // The other side gives up a member that says nothing while it waits.
    const wait = () => {
      timer = clock.setTimeout(() => {
        const now = clock.now();
        if (!isWanted() || now >= deadline) settle(false);
        else {
          link.control({ t: 'ping', at: now });
          wait();
        }
      }, timing.heartbeatMs);
    };
    link.control({ t: 'auth', signature: sign(identity, 'channel-dialer', opened.transcript), port: server.port, held: null });
    link.channel.start(opened.head);
    if (!link.channel.isClosed) wait();
  });
}
