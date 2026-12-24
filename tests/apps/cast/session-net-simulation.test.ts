import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionIdentity } from '../../../apps/cast/main/session/identity';
import { createSessionService } from '../../../apps/cast/main/session/service';
import type { SessionService } from '../../../apps/cast/main/session/service-contract';
import { SessionSettingsStore } from '../../../apps/cast/main/session/session-settings';
import { FakeProject, type ActiveState } from './session-net-harness';
import { VirtualNetwork, randomFrom, type Random, type VirtualMachine } from './session-net-virtual';

// Whole sessions on a clock that jumps ahead, with the timing people really get.

const seeded = vi.hoisted(() => ({ random: Math.random }));

vi.mock('../../../apps/cast/main/session/identity', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../apps/cast/main/session/identity')>();
  const crypto = await import('node:crypto');
  // The key, and with it the id that decides ties, comes from the seed.
  const createIdentity = (): SessionIdentity => {
    const secret = Buffer.from(Array.from({ length: 32 }, () => Math.floor(seeded.random() * 256)));
    const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), secret]);
    const privateKey = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
    const publicKey = crypto.createPublicKey(privateKey).export({ format: 'jwk' }).x!;
    return { id: actual.memberIdOf(publicKey), publicKey, privateKey };
  };
  return { ...actual, createIdentity };
});
vi.mock('../../../apps/cast/main/session/node-client', async (importOriginal) => (
  { ...await importOriginal<object>(), NodeClient: (await import('./session-net-virtual')).VirtualClient }
));
vi.mock('../../../apps/cast/main/session/node-server', async (importOriginal) => (
  { ...await importOriginal<object>(), NodeServer: (await import('./session-net-virtual')).VirtualServer }
));

let directory: string;
beforeAll(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'session-net-')); });
afterAll(() => { fs.rmSync(directory, { recursive: true, force: true }); });
beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

interface Player { name: string; machine: VirtualMachine; service: SessionService; project: FakeProject; readonly active: ActiveState | null }

const isHost = ({ active }: Player): boolean => active !== null && active.roster.hostId === active.selfId;
const isIn = (player: Player): boolean => player.active?.connection === 'connected';
const isAwake = ({ machine }: Player): boolean => machine.condition === 'awake';
const contents = ({ project }: Player): string => project.names().sort().join();

class Party {
  readonly network: VirtualNetwork;
  readonly players: Player[] = [];

  constructor(readonly random: Random) {
    seeded.random = random;
    this.network = new VirtualNetwork(random);
  }

  static async of(size: number, random: Random): Promise<Party> {
    const party = new Party(random);
    for (const name of ['Ana', 'Ben', 'Cat', 'Dan'].slice(0, size)) party.add(name);
    const [first, ...others] = party.players as [Player, ...Player[]];
    await first.service.start({ name: 'Sunday' });
    for (const player of others) {
      player.service.discover();
      const listing = () => { const state = player.service.getState(); return state.phase === 'off' ? state.listings[0] : undefined; };
      await party.network.until('the session is listed', () => listing() !== undefined);
      void player.service.join({ listingId: listing()!.id });
      await party.network.until('the host is asked', () => first.active!.joinRequests.length > 0);
      void first.service.answerJoin({ requestId: first.active!.joinRequests[0]!.id, accept: true, roles: [] });
      await party.network.until(`${player.name} is in`, () => isIn(player));
    }
    await party.network.pass(3_000);
    return party;
  }

  private add(name: string): void {
    const machine = this.network.machine(name, Math.round((this.random() - 0.5) * 4_000));
    // Everybody has their own name and key. Each run then starts alike, listening from the beginning.
    const userDataPath = fs.mkdtempSync(path.join(directory, 'machine-'));
    const settings = new SessionSettingsStore(userDataPath);
    settings.markUsed();
    settings.setName(name);
    const project = new FakeProject(userDataPath);
    const service = createSessionService({
      userDataPath, project, discovery: this.network.discovery(machine), clock: machine.clock,
      bindAddress: machine.address, localAddresses: () => [machine.address],
      onEvent: () => undefined, isBroadcasting: () => false,
    });
    this.players.push({
      name, machine, service, project,
      get active() { const state = service.getState(); return state.phase === 'active' ? state : null; },
    });
  }

  player(name: string): Player {
    return this.players.find((player) => player.name === name)!;
  }

  sleep(...names: string[]): void {
    for (const name of names) this.player(name).machine.stop('asleep');
  }

  wake(...names: string[]): void {
    for (const name of names) this.player(name).machine.goOn({ late: this.random() < 0.5, networkFirst: this.random() < 0.5 });
  }

  /** One host, everybody else connected to it, and the same project everywhere. */
  get isAgreed(): boolean {
    const hosts = this.players.filter(isHost);
    return hosts.length === 1 && this.players.every((player) => (
      isIn(player) && player.active!.roster.hostId === hosts[0]!.active!.selfId && contents(player) === contents(hosts[0]!)
    ));
  }

  async close(): Promise<void> {
    await Promise.all([Promise.all(this.players.map((player) => player.service.dispose())), this.network.pass(5_000)]);
  }

  describe(): string {
    return this.players.map((player) => {
      const { active } = player;
      const host = active?.roster.members.find((member) => member.id === active.roster.hostId)?.name;
      return `${player.name}(${active ? `${active.connection} ${active.epoch} ${host}` : JSON.stringify(player.service.getState())}: ${contents(player)})`;
    }).join(' ');
  }
}

/** Everybody ends up with one host and this project, and stays that way. */
async function expectAgreed(party: Party, project: string): Promise<void> {
  await party.network.until('everybody agrees', () => party.isAgreed, 30_000).catch((error: Error) => { throw new Error(`${error.message}: ${party.describe()}`); });
  await party.network.pass(10_000);
  expect(party.isAgreed).toBe(true);
  expect(party.players.map(contents)).toEqual(party.players.map(() => project));
  await party.close();
}

// Each seed gives other ids, delays and ways of waking.
describe.each(Array.from({ length: 12 }, (_, index) => index + 1))('two machines that both slept (seed %i)', (seed) => {
  const start = (size: number) => Party.of(size, randomFrom(seed));

  it.each([0, 3_000, 15_000])('give way to the third, which carried on, when they wake %i ms apart', async (apart) => {
    const party = await start(3);
    const [ana, ben, cat] = party.players as [Player, Player, Player];
    party.sleep('Ana');
    await party.network.until('Ben hosts', () => isHost(ben) && isIn(cat) && cat.active!.roster.hostId === ben.active!.selfId);
    ben.project.add('b', 'B');
    await party.network.pass(2_000);
    party.sleep('Ben');
    await party.network.until('Cat hosts', () => isHost(cat));
    cat.project.add('c', 'C');
    party.wake('Ana');
    await party.network.pass(apart);
    party.wake('Ben');
    await expectAgreed(party, 'B,C');
    expect(isHost(ana)).toBe(false);
  });

  it.each([true, false])('do not gather behind the old host while the third has newer changes (the member came back once: %s)', async (cameBack) => {
    const party = await start(3);
    const [ana, , cat] = party.players as [Player, Player, Player];
    if (cameBack) party.sleep('Cat');
    await party.network.pass(10_000);
    party.sleep('Ben');
    await party.network.pass(10_000);
    if (cameBack) party.wake('Cat');
    ana.project.add('a', 'A');
    await party.network.until('Cat has it', () => contents(cat) === 'A');
    await party.network.pass(3_000);
    party.sleep('Ana');
    await party.network.until('Cat hosts', () => isHost(cat));
    cat.project.add('c', 'C');
    await party.network.pass(1_000);
    party.wake('Ben', 'Ana');
    await expectAgreed(party, 'A,C');
  });

  it.each([true, false])('keep the newest change when nobody else was there (the member made it: %s)', async (byMember) => {
    const party = await start(2);
    const [ana, ben] = party.players as [Player, Player];
    party.sleep('Ben');
    await party.network.pass(10_000);
    ana.project.add('a', 'A');
    await party.network.pass(1_000);
    party.sleep('Ana');
    await party.network.pass(10_000);
    party.wake('Ben');
    await party.network.until('Ben hosts', () => isHost(ben));
    if (byMember) ben.project.add('b', 'B');
    await party.network.pass(3_000);
    party.wake('Ana');
    await expectAgreed(party, byMember ? 'B' : 'A');
  });
});

/** What happened, and what is wrong with how it ended, if anything. */
async function play(seed: number): Promise<{ story: string[]; problem: string | null }> {
  const random = randomFrom(seed);
  const size = 2 + Math.floor(random() * 3);
  const party = await Party.of(size, random);
  const { network, players } = party;
  const story = [`${size} machines`];
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  network.loss = random() * 0.2;
  let wasCut = false;
  let last: string | null = null;
  /** Everybody who has the last change sleeps while others carry on together, who cannot know about it. */
  let isMissed = false;
  let edits = 0;

  /**
   * Somebody at the host, or at a machine connected to it, changes the project. Only once the session has settled:
   * what is done in the seconds in which machines still look for each other may be done at a host about to give way.
   */
  const edit = async () => {
    const host = players.find((player) => isAwake(player) && isHost(player));
    const isSettled = (player: Player) => network.now - player.machine.since > 4_000;
    const follows = (player: Player) => isIn(player) && player.active!.roster.hostId === host!.active!.selfId;
    if (!host || !isSettled(host) || !players.every((player) => player === host || follows(player) || (!isAwake(player) && isSettled(player)))) return;
    const follower = players.find((player) => player !== host && isAwake(player) && follows(player));
    const name = `E${edits += 1}`;
    if (follower && random() < 0.5) {
      let done = false;
      follower.service.write('add', [name, name]).then(() => { done = true; }, () => undefined);
      await network.pass(500);
      if (!done) return;
      story.push(`${follower.name} edits ${name} through ${host.name}`);
    } else {
      host.project.add(name, name);
      story.push(`${host.name} edits ${name}`);
      await network.pass(500);
    }
    last = name;
    isMissed = false;
  };
  const checkMissed = () => {
    const awake = players.filter(isAwake);
    if (awake.length > 1 && !awake.some(({ project }) => project.names().includes(last ?? ''))) isMissed = true;
  };

  const steps = 4 + Math.floor(random() * 6);
  for (let step = 0; step < steps; step += 1) {
    const player = pick(players);
    const { machine, name } = player;
    const chance = random();
    if (machine.condition === 'asleep') {
      story.push(`${name} wakes`);
      party.wake(name);
    } else if (chance < 0.5) {
      story.push(`${name} sleeps`);
      party.sleep(name);
    } else if (chance < 0.65) {
      const other = pick(players.filter((candidate) => candidate !== player));
      if (network.isCut(machine, other.machine)) {
        story.push(`${name} and ${other.name} are linked again`);
        network.restore(machine, other.machine);
      } else {
        story.push(`${name} and ${other.name} are cut off from each other`);
        wasCut = true;
        network.cut(machine, other.machine);
      }
    } else if (chance < 0.85) {
      const all = random() < 0.3;
      const ms = Math.round(random() * 6_000);
      const held = players.filter((candidate) => isAwake(candidate) && (all || candidate === player));
      story.push(`${held.map((candidate) => candidate.name).join(', ')} held up for ${ms}`);
      for (const candidate of held) candidate.machine.stop('held-up');
      await network.pass(ms);
      for (const candidate of held) candidate.machine.goOn({ late: true, networkFirst: random() < 0.5 });
    }
    checkMissed();
    const ms = Math.round(random() ** 2 * 25_000);
    story.push(`${ms}`);
    await network.pass(ms);
    await edit();
  }
  for (const player of players) if (!isAwake(player)) party.wake(player.name);
  network.restoreAll();
  story.push('all back');
  let problem: string | null = null;
  try {
    await network.until('everybody agrees', () => party.isAgreed);
    await network.pass(10_000);
    if (!party.isAgreed) problem = 'did not stay agreed';
    else if (last !== null && !wasCut && !isMissed && !players[0]!.project.names().includes(last)) problem = `lost ${last}`;
  } catch (error) {
    problem = (error as Error).message;
  }
  if (problem) problem += ` | ${party.describe()}`;
  await party.close();
  return { story, problem };
}

describe('sessions whose machines sleep, stall and lose each other', () => {
  const first = Number(process.env.SESSION_SEED ?? 1);
  const count = Number(process.env.SESSION_SEEDS ?? 60);

  it(`end with one host, one project and the last change, from seed ${first}`, async () => {
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...parts) => { errors.push(parts.map(String).join(' ')); });
    const failures: string[] = [];
    for (let seed = first; seed < first + count; seed += 1) {
      const { story, problem } = await play(seed);
      if (problem) failures.push(`seed ${seed}: ${problem}\n  ${story.join(', ')}`);
    }
    expect(failures.join('\n')).toBe('');
    expect(errors).toEqual([]);
  }, 600_000);
});
