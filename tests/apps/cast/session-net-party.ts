import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll } from 'vitest';
import { createSessionService } from '../../../apps/cast/main/session/service';
import type { SessionService } from '../../../apps/cast/main/session/service-contract';
import { SessionSettingsStore } from '../../../apps/cast/main/session/session-settings';
import { FakeProject, type ActiveState } from './session-net-harness';
import { seeded } from './session-net-identities';
import { VirtualNetwork, type Random, type VirtualMachine } from './session-net-virtual';

// Whole machines on the network of `session-net-virtual`. A test that uses this mocks identity, node-client and node-server with it.

let directory: string;
beforeAll(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'session-net-')); });
afterAll(() => { fs.rmSync(directory, { recursive: true, force: true }); });

export interface Player { name: string; machine: VirtualMachine; service: SessionService; project: FakeProject; readonly active: ActiveState | null }

export const isHost = ({ active }: Player): boolean => active !== null && active.roster.hostId === active.selfId;
export const isIn = (player: Player): boolean => player.active?.connection === 'connected';
export const isAwake = ({ machine }: Player): boolean => machine.condition === 'awake';
export const contents = ({ project }: Player): string => project.names().sort().join();

export class Party {
  readonly network: VirtualNetwork;
  readonly players: Player[] = [];

  constructor(readonly random: Random) {
    seeded.random = random;
    this.network = new VirtualNetwork(random);
  }

  static async of(who: number | string[], random: Random): Promise<Party> {
    const party = new Party(random);
    for (const name of (typeof who === 'number' ? ['Ana', 'Ben', 'Cat', 'Dan'].slice(0, who) : who)) party.add(name);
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
