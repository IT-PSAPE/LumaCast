import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST_LIMITS, Link } from '../../../apps/cast/main/session/link';
import type { NodeServerOptions } from '../../../apps/cast/main/session/node-server';
import { Party, contents, isHost, isIn, type Player } from './session-net-party';
import { VirtualClient, randomFrom } from './session-net-virtual';

// A member says that it hosts and lets nobody in. It may be slow or it may not be a host, and only an operator can tell.

vi.mock('../../../apps/cast/main/session/identity', async (importOriginal) => (
  (await import('./session-net-identities')).withSeededIdentities(await importOriginal<typeof import('../../../apps/cast/main/session/identity')>())
));
vi.mock('../../../apps/cast/main/session/node-client', async (importOriginal) => (
  { ...await importOriginal<object>(), NodeClient: (await import('./session-net-virtual')).VirtualClient }
));
vi.mock('../../../apps/cast/main/session/node-server', async (importOriginal) => (
  { ...await importOriginal<object>(), NodeServer: (await import('./session-net-virtual')).VirtualServer }
));

const SEEDS = Array.from({ length: Number(process.env.SEEDS ?? 6) }, (_, index) => index + 1);
beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

const optionsOf = (player: Player): NodeServerOptions => player.machine.server!.options;
const idOf = (player: Player): string => optionsOf(player).identity.id;
const keptOutBy = (player: Player): string | null => player.active?.keptOutBy?.memberId ?? null;
const choose = (player: Player, without: Player): void => player.service.continueWithout({ memberId: idOf(without) });

interface Lie { epoch: number; isAnswering: boolean; followers?: ReturnType<NodeServerOptions['probe']>['followers'] }

/** A member whose software says that it hosts, whatever happens, and lets nobody in. It does nothing else. */
function makeLiar(player: Player, lie: Lie): void {
  const options = optionsOf(player);
  const { node } = (player.service as unknown as { session: { node: { client: VirtualClient } } }).session;
  Object.assign(node.client, {
    probe: async () => null, openChannel: () => Promise.reject(new Error('Not now')), tellContinued: async () => undefined,
  });
  Object.assign(options, {
    probe: () => ({
      known: true, hosting: true, hostId: options.identity.id, connected: true, epoch: lie.epoch, online: 9, doubted: false,
      changedAt: Number.MAX_SAFE_INTEGER, followers: lie.followers ?? [],
    }),
    isHosting: () => true,
    channelKey: () => 'key',
    onChannel: (channel: Parameters<NodeServerOptions['onChannel']>[0]) => {
      if (!lie.isAnswering) {
        channel.socket.destroy();
        return;
      }
      // Keeps the connection alive, and never lets anybody in.
      const { clock } = player.machine;
      const link: Link = new Link({ ...channel, side: 'listener', limits: HOST_LIMITS }, () => clock.now(), {
        message: () => { if (!link.channel.isClosed) link.control({ t: 'pong', at: clock.now(), now: clock.now() }); }, closed: () => undefined,
      });
      link.channel.start(channel.head);
    },
  });
}

async function partyWithLiar(seed: number, names: string[], lie: Lie = { epoch: 9, isAnswering: false }): Promise<{ party: Party; player: (name: string) => Player; mal: Player }> {
  const party = await Party.of(names, randomFrom(seed));
  const player = (name: string) => party.player(name);
  makeLiar(player('Mal'), lie);
  return { party, player, mal: player('Mal') };
}

/** Ben is next in line, and does not open the project until he is told to. */
function slowToOpen(player: Player): () => void {
  let open!: () => void;
  player.project.holdPromotion = new Promise((resolve) => { open = resolve; });
  return open;
}

const honest = (party: Party, ...without: Player[]) => party.players.filter((player) => !without.includes(player) && player.machine.condition === 'awake');
const agreeOn = (players: Player[], host: Player) => isHost(host) && players.every((player) => (
  player === host || (isIn(player) && player.active!.roster.hostId === idOf(host) && contents(player) === contents(host))
));

describe.each(SEEDS)('without a choice, as before (seed %i)', (seed) => {
  it('keeps the last change of a next host that takes long to open, for members that slept', async () => {
    const party = await Party.of(['Ana', 'Ben', 'Cat', 'Dan'], randomFrom(seed));
    const [ana, ben, cat, dan] = party.players as [Player, Player, Player, Player];
    party.sleep('Cat', 'Dan');
    await party.network.pass(10_000);
    ana.project.add('e', 'E');
    await party.network.until('Ben has it', () => contents(ben) === 'E');
    await party.network.pass(3_000);
    const open = slowToOpen(ben);
    party.sleep('Ana');
    await party.network.pass(10_000);
    party.wake('Cat', 'Dan');
    await party.network.pass(90_000);
    expect([cat, dan].some(isHost)).toBe(false);
    expect(keptOutBy(cat)).toBe(idOf(ben));
    open();
    await party.network.until('everybody follows Ben', () => agreeOn([ben, cat, dan], ben));
    expect(contents(dan)).toBe('E');
    expect(keptOutBy(cat)).toBeNull();
    party.wake('Ana');
    await party.network.until('Ana too', () => agreeOn(party.players, ben));
    expect(contents(ana)).toBe('E');
    await party.close();
  });

  it('keeps a change made while a member slept in the middle of connecting', async () => {
    const party = await Party.of(['Ana', 'Ben', 'Cat'], randomFrom(seed));
    const [, ben, cat] = party.players as [Player, Player, Player];
    const open = slowToOpen(ben);
    const { openChannel } = VirtualClient.prototype;
    let slept = false;
    const spy = vi.spyOn(VirtualClient.prototype, 'openChannel').mockImplementation(function dial(this: VirtualClient, peer) {
      const opened = openChannel.call(this, peer);
      if (!slept && peer.address === ben.machine.address) {
        slept = true;
        cat.machine.stop('asleep');
      }
      return opened;
    });
    party.sleep('Ana');
    await party.network.until('Cat sleeps', () => slept);
    spy.mockRestore();
    open();
    await party.network.until('Ben hosts', () => isHost(ben));
    ben.project.add('b', 'B');
    await party.network.pass(60_000);
    party.wake('Ana', 'Cat');
    await party.network.until('everybody agrees', () => party.isAgreed);
    await party.network.pass(10_000);
    expect(party.players.map(contents)).toEqual(['B', 'B', 'B']);
    await party.close();
  });
});

describe.each(SEEDS)('the choice to continue without a member (seed %i)', (seed) => {
  it.each([
    { order: ['Ana', 'Ben', 'Cat', 'Mal'], isAnswering: false }, { order: ['Ana', 'Mal', 'Ben', 'Cat'], isAnswering: true },
  ])('is offered after a while, and lets the session go on: %j', async ({ order, isAnswering }) => {
    const lie = { epoch: 9, isAnswering };
    const { party, player, mal } = await partyWithLiar(seed, order, lie);
    const [ben, cat] = [player('Ben'), player('Cat')];
    party.sleep('Ana', 'Ben', 'Cat');
    await party.network.pass(60_000);
    party.wake('Ben', 'Cat');
    await party.network.pass(18_000);
    expect([keptOutBy(ben), keptOutBy(cat)]).toEqual([null, null]);
    await party.network.until('both are asked', () => keptOutBy(ben) === idOf(mal) && keptOutBy(cat) === idOf(mal));
    await party.network.pass(60_000);
    expect([ben, cat].some(isHost)).toBe(false);

    choose(cat, mal);
    await party.network.until('Cat hosts', () => isHost(cat), 30_000);
    cat.project.add('c', 'C');
    // Ben's operator has not chosen, so his machine still tries Mal.
    lie.epoch = 30;
    await party.network.pass(60_000);
    expect(isHost(cat)).toBe(true);
    expect(isHost(ben)).toBe(false);
    choose(ben, mal);
    await party.network.until('Ben follows Cat', () => agreeOn([ben, cat], cat), 30_000);
    await party.network.pass(60_000);
    expect(agreeOn([ben, cat], cat)).toBe(true);
    expect(contents(ben)).toBe('C');

    party.wake('Ana');
    await party.network.until('Ana follows too', () => agreeOn(honest(party, mal), cat));
    await party.close();
  });

  it.each([0, 300, 2_000, 3_900])('leads to one host when two operators choose %i ms apart, with somebody else who does not', async (gap) => {
    const { party, player, mal } = await partyWithLiar(seed, ['Ana', 'Ben', 'Cat', 'Dan', 'Mal']);
    const [ben, cat, dan] = [player('Ben'), player('Cat'), player('Dan')];
    party.sleep('Ana', 'Ben', 'Cat', 'Dan');
    await party.network.pass(60_000);
    party.wake('Ben', 'Cat', 'Dan');
    await party.network.until('they are asked', () => [ben, cat, dan].every((one) => keptOutBy(one) === idOf(mal)));
    const pair = seed % 2 === 0 ? [cat, dan] : [dan, cat];
    choose(pair[0]!, mal);
    await party.network.pass(gap);
    choose(pair[1]!, mal);
    // Ben would be first, and nobody is there to choose for him. Once somebody follows the new host he joins by himself.
    await party.network.until('all three agree', () => [cat, dan].some((one) => agreeOn([ben, cat, dan], one)), 60_000);
    await party.close();
  });

  it.each(['Ben', 'Cat'])('is offered as well when one of them stayed awake, and %s chooses first', async (first) => {
    const { party, player, mal } = await partyWithLiar(seed, ['Ana', 'Mal', 'Ben', 'Cat']);
    const [ben, cat] = [player('Ben'), player('Cat')];
    party.sleep('Ben', 'Ana');
    await party.network.pass(60_000);
    party.wake('Ben');
    await party.network.until('both are asked', () => keptOutBy(ben) === idOf(mal) && keptOutBy(cat) === idOf(mal));
    choose(player(first), mal);
    await party.network.pass(30_000);
    const other = first === 'Ben' ? cat : ben;
    expect([isHost(player(first)), isHost(other)]).toEqual([true, false]);
    if (!isIn(other)) {
      await party.network.until('the other is asked', () => keptOutBy(other) === idOf(mal));
      choose(other, mal);
    }
    await party.network.until('they agree', () => agreeOn([ben, cat], player(first)));
    await party.close();
  });

  it('is never offered against a host that somebody follows', async () => {
    const party = await Party.of(['Ana', 'Ben', 'Cat', 'Dan'], randomFrom(seed));
    const [, ben, cat, dan] = party.players as [Player, Player, Player, Player];
    const { onChannel } = optionsOf(ben);
    optionsOf(ben).onChannel = (channel) => { if (channel.memberId === idOf(cat)) channel.socket.destroy(); else onChannel(channel); };
    party.sleep('Ana');
    await party.network.until('Dan follows Ben', () => isHost(ben) && agreeOn([ben, dan], ben));
    for (let waited = 0; waited < 90; waited += 1) {
      await party.network.pass(1_000);
      expect(keptOutBy(cat)).toBeNull();
    }
    expect(() => choose(cat, ben)).toThrow('The session has changed');
    await party.close();
  });

  it('comes to nothing if somebody follows that host by then', async () => {
    const party = await Party.of(['Ana', 'Ben', 'Cat', 'Dan'], randomFrom(seed));
    const [, ben, cat, dan] = party.players as [Player, Player, Player, Player];
    const refused = new Set([idOf(cat), idOf(dan)]);
    const { onChannel } = optionsOf(ben);
    optionsOf(ben).onChannel = (channel) => { if (refused.has(channel.memberId)) channel.socket.destroy(); else onChannel(channel); };
    party.sleep('Ana', 'Ben', 'Cat', 'Dan');
    await party.network.pass(60_000);
    party.wake('Ben', 'Cat', 'Dan');
    await party.network.until('Cat is asked', () => isHost(ben) && keptOutBy(cat) === idOf(ben));
    refused.delete(idOf(dan));
    await party.network.until('Dan follows Ben', () => agreeOn([ben, dan], ben));
    if (keptOutBy(cat) !== null) choose(cat, ben);
    await party.network.pass(60_000);
    expect([keptOutBy(cat), isHost(cat), isHost(ben), isIn(dan)]).toEqual([null, false, true, true]);
    refused.clear();
    await party.network.until('Cat follows Ben', () => agreeOn([ben, cat, dan], ben));
    await party.close();
  });

  it.each([{ others: 0, older: false }, { others: 1, older: false }, { others: 1, older: true }, { others: 0, older: true }])(
    'keeps the copy of a genuine host that opens afterwards: %j', async ({ others, older }) => {
      const party = await Party.of(['Ana', 'Ben', 'Cat', 'Dan'].slice(0, 3 + others), randomFrom(seed));
      const [ana, ben, cat, dan] = party.players as [Player, Player, Player, Player?];
      const slept = dan ? ['Cat', 'Dan'] : ['Cat'];
      party.sleep(...slept);
      await party.network.pass(10_000);
      ana.project.add('e', 'E');
      await party.network.until('Ben has it', () => contents(ben) === 'E');
      await party.network.pass(3_000);
      const open = slowToOpen(ben);
      party.sleep('Ana');
      await party.network.pass(10_000);
      if (older) party.network.olderVersion.add(idOf(ben));
      party.wake(...slept);
      const stuck = dan ? [cat, dan] : [cat];
      await party.network.until('they are asked', () => stuck.every((one) => keptOutBy(one) === idOf(ben)));
      for (const one of stuck) choose(one, ben);
      await party.network.until('they go on', () => stuck.some((one) => agreeOn(stuck, one)), 60_000);
      const next = stuck.find(isHost)!;
      // With and without a change that makes it the newer project of the two.
      const change = () => next.project.add('c', 'C');
      if (seed % 2 === 0) change();
      await party.network.pass(20_000);
      expect(ben.project.kept).toHaveLength(0);
      open();
      if (seed % 2 !== 0) {
        if (!older || dan) await party.network.until('Ben follows although his copy is newer', () => agreeOn([ben, ...stuck], next));
        await party.network.pass(20_000);
        change();
      }
      if (older && !dan) {
        // It cannot be told, so both go on, as they do when the network splits. Nothing is lost on either side.
        await party.network.pass(60_000);
        expect([isHost(ben), contents(ben), isHost(cat), contents(cat)]).toEqual([true, 'E', true, 'C']);
      } else {
        await party.network.until('Ben follows', () => agreeOn([ben, ...stuck], next));
        expect(ben.project.kept).toHaveLength(1);
        expect(ben.active!.keptCopy).toMatchObject({ id: ben.project.kept[0]!.id });
        await party.network.pass(60_000);
        expect(agreeOn([ben, ...stuck], next)).toBe(true);
        expect(contents(ben)).toBe('C');
      }
      await party.close();
    },
  );
});

it('names the others that have newer changes, and can be made only while it is offered', async () => {
  const { party, player, mal } = await partyWithLiar(1, ['Ana', 'Ben', 'Cat', 'Mal']);
  const [ana, ben, cat] = [player('Ana'), player('Ben'), player('Cat')];
  party.sleep('Cat');
  await party.network.pass(10_000);
  ana.project.add('e', 'E');
  await party.network.until('Ben has it', () => contents(ben) === 'E');
  party.sleep('Ana', 'Ben');
  await party.network.pass(30_000);
  expect(() => choose(ben, mal)).toThrow('The session has changed');
  party.wake('Ben', 'Cat');
  await party.network.until('both are asked', () => keptOutBy(ben) === idOf(mal) && keptOutBy(cat) === idOf(mal));
  expect(cat.active!.keptOutBy).toEqual({ memberId: idOf(mal), newerCopies: [idOf(ben)] });
  expect(ben.active!.keptOutBy).toEqual({ memberId: idOf(mal), newerCopies: [] });
  expect(() => choose(cat, ben)).toThrow('The session has changed');
  expect(() => cat.service.continueWithout({ memberId: 'nobody' })).toThrow('The session has changed');
  await party.close();
});

describe.each(SEEDS)('what the choice leaves behind (seed %i)', (seed) => {
  it('is not offered while a host that let this machine in still sends the project', async () => {
    const party = await Party.of(['Ana', 'Ben'], randomFrom(seed));
    const [ana, ben] = party.players as [Player, Player];
    let send!: () => void;
    ana.project.holdExport = new Promise((resolve) => { send = resolve; });
    party.sleep('Ben');
    await party.network.pass(10_000);
    ana.project.add('e', 'E');
    party.wake('Ben');
    for (let waited = 0; waited < 90; waited += 1) {
      await party.network.pass(1_000);
      expect(keptOutBy(ben)).toBeNull();
    }
    send();
    await party.network.until('Ben has it', () => agreeOn([ana, ben], ana));
    expect(contents(ben)).toBe('E');
    await party.close();
  });

  it('brings two together again when the only one that followed a host went on without it', async () => {
    const party = await Party.of(['Ana', 'Ben', 'Cat'], randomFrom(seed));
    const [, ben, cat] = party.players as [Player, Player, Player];
    party.sleep('Ana');
    await party.network.until('Cat follows Ben', () => isHost(ben) && agreeOn([ben, cat], ben));
    const { onChannel } = optionsOf(ben);
    const refuse = { on: true };
    optionsOf(ben).onChannel = (channel) => { if (refuse.on) channel.socket.destroy(); else onChannel(channel); };
    party.sleep('Cat');
    await party.network.pass(10_000);
    party.wake('Cat');
    ben.project.add('b', 'B');
    await party.network.until('Cat is asked', () => keptOutBy(cat) === idOf(ben));
    choose(cat, ben);
    await party.network.until('Cat hosts', () => isHost(cat));
    refuse.on = false;
    await party.network.until('Ben follows', () => agreeOn([ben, cat], cat));
    expect(ben.project.kept).toHaveLength(1);
    await party.network.pass(60_000);
    expect(agreeOn([ben, cat], cat)).toBe(true);
    await party.close();
  });

  it('brings two together again when each went on without the other', async () => {
    const party = await Party.of(['Ana', 'Ben', 'Cat'], randomFrom(seed));
    const [, ben, cat] = party.players as [Player, Player, Player];
    const refuse = { on: true };
    for (const player of [ben, cat]) {
      const { onChannel } = optionsOf(player);
      optionsOf(player).onChannel = (channel) => { if (refuse.on) channel.socket.destroy(); else onChannel(channel); };
    }
    party.sleep('Ana');
    await party.network.until('Ben hosts', () => isHost(ben));
    await party.network.until('Cat is asked', () => keptOutBy(cat) === idOf(ben));
    party.sleep('Ben');
    choose(cat, ben);
    await party.network.until('Cat hosts', () => isHost(cat), 60_000);
    cat.project.add('c', 'C');
    // Ben wakes as a host in doubt that sees another one, gives way to her, and cannot get in.
    party.wake('Ben');
    await party.network.until('Ben is asked', () => keptOutBy(ben) === idOf(cat), 120_000);
    choose(ben, cat);
    await party.network.until('Ben hosts too', () => isHost(ben) && isHost(cat), 60_000);
    ben.project.add('b', 'B');
    await party.network.pass(40_000);
    expect([isHost(ben), isHost(cat)]).toEqual([true, true]);
    refuse.on = false;
    await party.network.until('they agree', () => agreeOn([ben, cat], ben) || agreeOn([ben, cat], cat));
    const [next, other] = isHost(ben) ? [ben, cat] : [cat, ben];
    expect(contents(next)).toContain(next === ben ? 'B' : 'C');
    expect(other.project.kept.length).toBeGreaterThan(0);
    await party.network.pass(60_000);
    expect(agreeOn([ben, cat], next)).toBe(true);
    await party.close();
  });

  it('brings two together again when the one that was passed over takes over later', async () => {
    const party = await Party.of(['Ana', 'Ben', 'Cat'], randomFrom(seed));
    const [, ben, cat] = party.players as [Player, Player, Player];
    const open = slowToOpen(ben);
    party.sleep('Ana', 'Cat');
    await party.network.pass(10_000);
    party.wake('Cat');
    await party.network.until('Cat is asked', () => keptOutBy(cat) === idOf(ben));
    choose(cat, ben);
    await party.network.until('Cat hosts', () => isHost(cat));
    open();
    await party.network.until('Ben follows', () => agreeOn([ben, cat], cat));
    party.sleep('Cat');
    await party.network.until('Ben hosts', () => isHost(ben), 90_000);
    ben.project.add('b', 'B');
    await party.network.pass(10_000);
    // A host that cannot give anybody the project does not get the session either.
    let send!: () => void;
    ben.project.holdExport = new Promise((resolve) => { send = resolve; });
    party.wake('Cat');
    await party.network.pass(150_000);
    expect(isHost(cat)).toBe(true);
    send();
    await party.network.until('they agree', () => agreeOn([ben, cat], ben) || agreeOn([ben, cat], cat), 120_000);
    expect(contents(cat)).toBe('B');
    await party.close();
  });

  it('lets a second operator with a newer copy go on with that one, and keeps the first one’s', async () => {
    const party = await Party.of(['Ana', 'Ben', 'Cat', 'Dan'], randomFrom(seed));
    const [ana, ben, cat, dan] = party.players as [Player, Player, Player, Player];
    party.sleep('Cat');
    await party.network.pass(10_000);
    ana.project.add('e', 'E');
    await party.network.until('Ben and Dan have it', () => contents(ben) === 'E' && contents(dan) === 'E');
    await party.network.pass(3_000);
    makeLiar(ben, { epoch: 2, isAnswering: false });
    party.sleep('Ana');
    // Dan slept as well, so he cannot say who is to follow.
    party.sleep('Dan');
    await party.network.pass(30_000);
    party.wake('Cat', 'Dan');
    await party.network.until('both are asked', () => keptOutBy(cat) === idOf(ben) && keptOutBy(dan) === idOf(ben));
    expect(cat.active!.keptOutBy!.newerCopies).toEqual([idOf(dan)]);
    choose(cat, ben);
    await party.network.until('Cat hosts', () => isHost(cat));
    await party.network.pass(10_000);
    // Without a change by Cat, Dan's project is the newer one. With one, his is put away before he gets hers.
    const isChanged = seed % 2 === 0;
    if (isChanged) cat.project.add('c', 'C');
    await party.network.until('Dan is asked', () => keptOutBy(dan) === idOf(ben));
    choose(dan, ben);
    const [next, other] = isChanged ? [cat, dan] : [dan, cat];
    await party.network.until('they agree', () => agreeOn([cat, dan], next), 60_000);
    expect(contents(other)).toBe(isChanged ? 'C' : 'E');
    expect(other.project.kept).toHaveLength(1);
    expect(other.active!.keptCopy).toBeTruthy();
    expect(next.project.kept).toHaveLength(0);
    await party.network.pass(60_000);
    expect(agreeOn([cat, dan], next)).toBe(true);
    await party.close();
  });

  it('keeps the newer copy of somebody who did not choose, and only follows', async () => {
    const party = await Party.of(['Ana', 'Ben', 'Cat', 'Dan', 'Eve'], randomFrom(seed));
    const [ana, ben, cat, dan, eve] = party.players as [Player, Player, Player, Player, Player];
    party.sleep('Cat', 'Eve');
    await party.network.pass(10_000);
    ana.project.add('e', 'E');
    await party.network.until('Ben and Dan have it', () => contents(ben) === 'E' && contents(dan) === 'E');
    await party.network.pass(3_000);
    makeLiar(ben, { epoch: 2, isAnswering: false });
    party.sleep('Ana', 'Dan');
    await party.network.pass(30_000);
    party.wake('Cat', 'Dan', 'Eve');
    await party.network.until('they are asked', () => [cat, eve].every((one) => keptOutBy(one) === idOf(ben)));
    choose(cat, ben);
    choose(eve, ben);
    await party.network.until('all follow Cat', () => agreeOn([cat, dan, eve], cat), 60_000);
    expect([contents(dan), dan.project.kept.length, eve.project.kept.length]).toEqual(['', 1, 0]);
    expect(dan.active!.keptCopy).toBeTruthy();
    await party.close();
  });

  it('does not strand a machine that cannot host when the one it chose to go on with is gone', async () => {
    const party = await Party.of(['Ana', 'Ben', 'Cat', 'Dan'], randomFrom(seed));
    const [, ben, cat, dan] = party.players as [Player, Player, Player, Player];
    for (const { service } of party.players) {
      const { node } = (service as unknown as { session: { node: { roster: { members: { id: string }[] } } } }).session;
      node.roster = { ...node.roster, members: node.roster.members.map((member) => (member.id === idOf(cat) ? { ...member, canHost: false } : member)) };
    }
    const open = slowToOpen(ben);
    party.sleep('Ana', 'Cat', 'Dan');
    await party.network.pass(10_000);
    party.wake('Cat', 'Dan');
    await party.network.until('Dan is asked', () => keptOutBy(dan) === idOf(ben));
    const { onChannel } = optionsOf(dan);
    optionsOf(dan).onChannel = (channel) => { if (channel.memberId === idOf(cat)) channel.socket.destroy(); else onChannel(channel); };
    choose(dan, ben);
    await party.network.until('Cat is asked', () => isHost(dan) && keptOutBy(cat) === idOf(ben));
    choose(cat, ben);
    party.sleep('Dan');
    await party.network.pass(10_000);
    open();
    await party.network.until('Cat follows Ben', () => agreeOn([ben, cat], ben));
    await party.close();
  });

  it('is forgotten once the member that was passed over follows', async () => {
    const party = await Party.of(['Ana', 'Ben', 'Cat'], randomFrom(seed));
    const [, ben, cat] = party.players as [Player, Player, Player];
    const open = slowToOpen(ben);
    party.sleep('Ana', 'Cat');
    await party.network.pass(10_000);
    party.wake('Cat');
    await party.network.until('Cat is asked', () => keptOutBy(cat) === idOf(ben));
    choose(cat, ben);
    await party.network.until('Cat hosts', () => isHost(cat));
    open();
    await party.network.until('Ben follows', () => agreeOn([ben, cat], cat));
    // A split like any other: both host, and one of them gives way when they meet.
    party.network.cut(ben.machine, cat.machine);
    await party.network.until('both host', () => isHost(ben) && isHost(cat), 90_000);
    ben.project.add('b', 'B');
    await party.network.pass(10_000);
    party.network.restoreAll();
    await party.network.until('they agree', () => agreeOn([ben, cat], ben) || agreeOn([ben, cat], cat));
    await party.close();
  });

  it('is not offered to a machine that cannot host, unless somebody else does', async () => {
    const { party, player, mal } = await partyWithLiar(seed, ['Ana', 'Mal', 'Ben', 'Cat'], { epoch: 9, isAnswering: seed % 2 === 0 });
    const [ana, ben, cat] = [player('Ana'), player('Ben'), player('Cat')];
    for (const { service } of [ana, ben, cat]) {
      const { node } = (service as unknown as { session: { node: { roster: { members: { id: string }[] } } } }).session;
      node.roster = { ...node.roster, members: node.roster.members.map((member) => (member.id === idOf(cat) ? { ...member, canHost: false } : member)) };
    }
    party.sleep('Ana', 'Ben', 'Cat');
    await party.network.pass(60_000);
    party.wake('Ben', 'Cat');
    await party.network.until('Ben is asked', () => keptOutBy(ben) === idOf(mal));
    await party.network.pass(30_000);
    expect(keptOutBy(cat)).toBeNull();
    choose(ben, mal);
    await party.network.until('Ben hosts', () => isHost(ben));
    await party.network.until('Cat can choose now', () => isIn(cat) || keptOutBy(cat) === idOf(mal));
    if (!isIn(cat)) choose(cat, mal);
    await party.network.until('Cat follows Ben', () => agreeOn([ben, cat], ben));
    await party.close();
  });

  it('starts the wait again after a sleep, and counts for one outage only', async () => {
    const party = await Party.of(['Ana', 'Ben', 'Cat', 'Dan'], randomFrom(seed));
    const [ana, ben, cat, dan] = party.players as [Player, Player, Player, Player];
    const open = slowToOpen(ben);
    party.sleep('Ana', 'Cat', 'Dan');
    await party.network.pass(10_000);
    party.wake('Cat', 'Dan');
    await party.network.until('they are asked', () => [cat, dan].every((one) => keptOutBy(one) === idOf(ben)));
    party.sleep('Dan');
    await party.network.pass(10_000);
    party.wake('Dan');
    await party.network.pass(15_000);
    expect(keptOutBy(dan)).toBeNull();
    await party.network.until('Dan is asked again', () => keptOutBy(dan) === idOf(ben));
    choose(cat, ben);
    choose(dan, ben);
    await party.network.until('they go on', () => agreeOn([cat, dan], cat));
    open();
    await party.network.until('Ben follows', () => agreeOn([ben, cat, dan], cat));
    party.wake('Ana');
    await party.network.until('Ana too', () => agreeOn([ana, ben, cat, dan], cat));
    // Ben may host like anybody else now, although the others went on without him before.
    party.sleep('Cat', 'Ana');
    await party.network.until('Ben is next', () => agreeOn([ben, dan], ben), 20_000);
    await party.close();
  });

  it('leaves the first host and the others with a host each when only one goes on, and says so when one gives way', async () => {
    const party = await Party.of(['Ana', 'Ben', 'Cat'], randomFrom(seed));
    const [ana, ben, cat] = party.players as [Player, Player, Player];
    ana.project.add('a', 'A');
    await party.network.pass(5_000);
    const refused = new Set([idOf(ben), idOf(cat)]);
    const { onChannel } = optionsOf(ana);
    optionsOf(ana).onChannel = (channel) => { if (refused.has(channel.memberId)) channel.socket.destroy(); else onChannel(channel); };
    party.sleep('Ben', 'Cat');
    await party.network.pass(10_000);
    party.wake('Ben', 'Cat');
    await party.network.until('they are asked', () => [ben, cat].every((one) => keptOutBy(one) === idOf(ana)));
    choose(ben, ana);
    await party.network.until('Ben hosts', () => isHost(ben));
    // Ana started the session, so one that nobody follows does not take it from her.
    await party.network.pass(60_000);
    expect([isHost(ana), isHost(ben)]).toEqual([true, true]);
    if (!isIn(cat)) choose(cat, ana);
    await party.network.until('all follow Ben', () => agreeOn(party.players, ben), 60_000);
    expect(contents(ana)).toBe('A');
    await party.close();
  }, 30_000);
});

describe.each(SEEDS)('a member that says it went on without a host (seed %i)', (seed) => {
  /** Mal says that it hosts a later epoch, and tells the host so every second. */
  async function pester(party: Party, mal: Player, target: Player, ms: number): Promise<void> {
    const client = new VirtualClient({ identity: optionsOf(mal).identity, dialTimeoutMs: 2_000 } as ConstructorParameters<typeof VirtualClient>[0]);
    const { address } = target.machine;
    const told = vi.spyOn(optionsOf(target), 'continued');
    for (let waited = 0; waited < ms; waited += 1_000) {
      void client.tellContinued({ id: idOf(target), publicKey: '', address, port: 1 }, 1);
      await party.network.pass(1_000);
    }
    expect(told.mock.calls.length).toBeGreaterThan(5);
  }

  it.each(['started the session', 'was followed until now', 'took over just now', 'went on without it'] as const)('does not move one that %s', async (what) => {
    const lie = { epoch: 9, isAnswering: false };
    const party = await Party.of(['Ana', 'Ben', 'Cat', 'Mal'], randomFrom(seed));
    const [ana, ben, cat, mal] = party.players as [Player, Player, Player, Player];
    if (what === 'started the session') {
      makeLiar(mal, lie);
      party.sleep('Ben', 'Cat');
      await party.network.pass(30_000);
      await pester(party, mal, ana, 30_000);
      expect(isHost(ana)).toBe(true);
    } else if (what === 'was followed until now') {
      party.sleep('Ana');
      await party.network.until('Cat follows Ben', () => isHost(ben) && agreeOn([ben, cat], ben));
      await party.network.pass(60_000);
      party.sleep('Cat');
      const { epoch } = ben.active!;
      lie.epoch = epoch + 1;
      makeLiar(mal, lie);
      await pester(party, mal, ben, 15_000);
      expect([isHost(ben), ben.active!.epoch]).toEqual([true, epoch]);
    } else if (what === 'took over just now') {
      party.sleep('Ana', 'Cat');
      await party.network.until('Ben hosts', () => isHost(ben));
      const { epoch } = ben.active!;
      // Low enough that Ben would not give way to it on his own.
      lie.epoch = epoch + 1;
      makeLiar(mal, lie);
      await pester(party, mal, ben, 12_000);
      expect([isHost(ben), ben.active!.epoch]).toEqual([true, epoch]);
    } else {
      makeLiar(mal, lie);
      party.sleep('Ana', 'Ben', 'Cat');
      await party.network.pass(60_000);
      party.wake('Cat');
      await party.network.until('Cat is asked', () => keptOutBy(cat) === idOf(mal));
      choose(cat, mal);
      await party.network.until('Cat hosts', () => isHost(cat), 60_000);
      const { epoch } = cat.active!;
      lie.epoch = epoch + 1;
      await pester(party, mal, cat, 60_000);
      expect([isHost(cat), cat.active!.epoch, cat.project.kept.length]).toEqual([true, epoch, 0]);
    }
    await party.close();
  });
});

describe.each(SEEDS)('a member that really hosted before (seed %i)', (seed) => {
  const claim = async (party: Party, mal: Player, target: Player, ms: number) => {
    const client = new VirtualClient({ identity: optionsOf(mal).identity, dialTimeoutMs: 2_000 } as ConstructorParameters<typeof VirtualClient>[0]);
    for (let waited = 0; waited < ms; waited += 1_000) {
      void client.probe({ id: idOf(target), publicKey: '', address: target.machine.address, port: 1 }, { hosting: true, port: 1 });
      await party.network.pass(1_000);
    }
  };

  it.each([[], ['Dan'], ['Dan', 'Eve']])('cannot stop the choice or undo it with what others signed then (absent since: %j)', async (...absent) => {
    const party = await Party.of(['Ana', 'Mal', 'Ben', 'Cat', 'Dan', 'Eve'], randomFrom(seed));
    const [ana, mal, ben, cat] = party.players as [Player, Player, Player, Player];
    party.sleep('Ana');
    const others = party.players.filter((player) => player !== ana);
    await party.network.until('they follow Mal', () => agreeOn(others, mal));
    const { followers, epoch } = optionsOf(mal).probe({ id: idOf(ben), known: true, fresh: false, hosting: false, address: '', port: 1 });
    expect(followers).toHaveLength(4);
    makeLiar(mal, { epoch, isAnswering: seed % 2 === 0, followers });
    const gone = absent.flat();
    party.sleep('Ben', 'Cat', 'Dan', 'Eve');
    await party.network.pass(30_000);
    const back = ['Ben', 'Cat', 'Dan', 'Eve'].filter((name) => !gone.includes(name));
    party.wake(...back);
    const awake = back.map((name) => party.player(name));
    await party.network.until('all are asked', () => awake.every((one) => keptOutBy(one) === idOf(mal)));
    for (const one of awake) choose(one, mal);
    await party.network.until('one hosts', () => awake.some((one) => agreeOn(awake, one)), 60_000);
    const next = awake.find(isHost)!;
    await claim(party, mal, next, 60_000);
    expect(agreeOn(awake, next)).toBe(true);
    expect([ben, cat].map((one) => one.active!.epoch)).toEqual([epoch + 1, epoch + 1]);
    await party.close();
  });

  it('cannot undo the choice by coming in for a moment', async () => {
    const party = await Party.of(['Ana', 'Ben', 'Cat'], randomFrom(seed));
    const [, ben, cat] = party.players as [Player, Player, Player];
    const open = slowToOpen(ben);
    party.sleep('Ana', 'Cat');
    await party.network.pass(10_000);
    party.wake('Cat');
    await party.network.until('Cat is asked', () => keptOutBy(cat) === idOf(ben));
    choose(cat, ben);
    await party.network.until('Cat hosts', () => isHost(cat));
    open();
    await party.network.until('Ben follows', () => agreeOn([ben, cat], cat));
    makeLiar(ben, { epoch: 2, isAnswering: false });
    party.network.cut(ben.machine, cat.machine);
    await party.network.pass(10_000);
    party.network.restoreAll();
    await claim(party, ben, cat, 40_000);
    expect(isHost(cat)).toBe(true);
    await party.close();
  });

  it('is replaced as before while nobody is asked, without copies to look after', async () => {
    const party = await Party.of(['Ana', 'Ben', 'Cat', 'Dan'], randomFrom(seed));
    const [ana, ben, cat, dan] = party.players as [Player, Player, Player, Player];
    // Ben is next, and the only one that the last change does not reach.
    party.network.cut(ana.machine, ben.machine);
    ana.project.add('e', 'E');
    await party.network.until('the others have it', () => contents(cat) === 'E' && contents(dan) === 'E');
    party.sleep('Ana');
    await party.network.until('they follow Ben', () => agreeOn([ben, cat, dan], ben));
    expect(party.players.map(({ project }) => project.kept.length)).toEqual([0, 0, 0, 0]);
    await party.close();
  });
});
