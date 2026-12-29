import { beforeEach, describe, expect, it, vi } from 'vitest';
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

interface Lie { epoch: number; isAnswering: boolean }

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
      changedAt: Number.MAX_SAFE_INTEGER, followers: [],
    }),
    isHosting: () => true,
    channelKey: () => 'key',
    onChannel: ({ socket }: { socket: { destroy(): void } }) => { if (!lie.isAnswering) socket.destroy(); },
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
