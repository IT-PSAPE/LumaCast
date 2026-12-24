import dgram from 'node:dgram';
import os from 'node:os';
import type { Decoder } from '@lumacast/protocol';
import type { SessionDiscoveryTransport } from './service-contract';
import { sign, verify, type SessionIdentity } from './identity';
import {
  context, decodeBeacon, decodeDeclineNote, decodeInviteNote, decodePresence,
  type Beacon, type DeclineNote, type InviteNote, type Presence,
} from './wire';

export const DISCOVERY_PORT = 47_821;
const MULTICAST_ADDRESS = '239.255.76.67';
const MAGIC_BYTES = 4;
const SIGNATURE_BYTES = 64;
/** Fits one unfragmented datagram. */
const MAX_NOTE_BYTES = 1_200;
const REFRESH_MS = 15_000;
const RETRY_MS = 5_000;

interface NoteKind<T> {
  magic: string;
  label: string;
  decode: Decoder<T>;
  /** Whose signature it needs. */
  signer(note: T): string;
}

export const NOTES = {
  beacon: { magic: 'LCS1', label: 'beacon', decode: decodeBeacon, signer: (note) => note.hostKey } satisfies NoteKind<Beacon>,
  presence: { magic: 'LCP1', label: 'presence', decode: decodePresence, signer: (note) => note.personKey } satisfies NoteKind<Presence>,
  invite: { magic: 'LCI1', label: 'invite', decode: decodeInviteNote, signer: (note) => note.hostKey } satisfies NoteKind<InviteNote>,
  decline: { magic: 'LCD1', label: 'decline', decode: decodeDeclineNote, signer: (note) => note.personKey } satisfies NoteKind<DeclineNote>,
};

export function encodeNote<T extends object>(kind: NoteKind<T>, note: T, identity: SessionIdentity): Buffer {
  const body = Buffer.from(JSON.stringify(note));
  return Buffer.concat([Buffer.from(kind.magic), Buffer.from(sign(identity, kind.label, body), 'base64url'), body]);
}

/**
 * Null for anything malformed, of another kind, or not signed by the key it names. A valid note still only says
 * that somebody holding that key once sent it: it may be replayed from anywhere, so it is never more than a hint.
 */
export function decodeNote<T extends object>(kind: NoteKind<T>, data: Uint8Array): T | null {
  if (data.byteLength > MAX_NOTE_BYTES || data.byteLength <= MAGIC_BYTES + SIGNATURE_BYTES) return null;
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (bytes.toString('latin1', 0, MAGIC_BYTES) !== kind.magic) return null;
  const signature = bytes.subarray(MAGIC_BYTES, MAGIC_BYTES + SIGNATURE_BYTES).toString('base64url');
  const body = bytes.subarray(MAGIC_BYTES + SIGNATURE_BYTES);
  try {
    const note = kind.decode(JSON.parse(body.toString('utf8')), context(kind.label));
    return verify(kind.signer(note), signature, kind.label, body) ? note : null;
  } catch {
    return null;
  }
}

export const encodeBeacon = (beacon: Beacon, identity: SessionIdentity): Buffer => encodeNote(NOTES.beacon, beacon, identity);
export const decodeBeaconDatagram = (data: Uint8Array): Beacon | null => decodeNote(NOTES.beacon, data);

function localInterfaces(): os.NetworkInterfaceInfoIPv4[] {
  return Object.values(os.networkInterfaces()).flatMap((entries) => entries ?? [])
    .filter((entry): entry is os.NetworkInterfaceInfoIPv4 => entry.family === 'IPv4' && !entry.internal);
}

export function localAddresses(): string[] {
  return localInterfaces().map((entry) => entry.address);
}

function broadcastAddress({ address, netmask }: os.NetworkInterfaceInfoIPv4): string {
  const mask = netmask.split('.').map(Number);
  return address.split('.').map((part, index) => (Number(part) & mask[index]!) | (~mask[index]! & 255)).join('.');
}

/** Multicast and broadcast, because access points often drop one of them. Once told to listen, it keeps trying until closed. */
export function createDatagramDiscovery(port = DISCOVERY_PORT, retryMs = RETRY_MS): SessionDiscoveryTransport {
  let listener: dgram.Socket | null = null;
  let timer: NodeJS.Timeout | null = null;
  let warned = false;
  const joined = new Set<string>();
  /** One socket per network interface: the operating system would otherwise send on only one of them. */
  const senders = new Map<string, dgram.Socket>();

  function joinGroups(): void {
    const addresses = localAddresses();
    for (const address of joined) if (!addresses.includes(address)) joined.delete(address);
    for (const address of addresses) {
      if (joined.has(address)) continue;
      try {
        listener?.addMembership(MULTICAST_ADDRESS, address);
        joined.add(address);
      } catch {
        // An interface can go away between listing and joining; broadcast still reaches the others.
      }
    }
  }

  function closeSender(address: string): void {
    senders.get(address)?.close();
    senders.delete(address);
  }

  function senderFor(address: string): dgram.Socket {
    const existing = senders.get(address);
    if (existing) return existing;
    const socket = dgram.createSocket('udp4');
    senders.set(address, socket);
    socket.on('error', () => {
      if (senders.get(address) === socket) closeSender(address);
    });
    socket.unref();
    socket.bind(0, address, () => {
      try {
        socket.setBroadcast(true);
        socket.setMulticastInterface(address);
        socket.setMulticastTTL(1);
      } catch {
        closeSender(address);
      }
    });
    return socket;
  }

  function stopListening(): void {
    if (timer) clearTimeout(timer);
    timer = null;
    listener?.close();
    listener = null;
    joined.clear();
  }

  function listen(onMessage: (data: Uint8Array, address: string) => void): void {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    listener = socket;
    socket.on('error', (error) => {
      if (listener !== socket) return;
      if (!warned) console.warn('[Session] Cannot look for sessions on the network yet:', error.message);
      warned = true;
      stopListening();
      timer = setTimeout(() => listen(onMessage), retryMs);
      timer.unref();
    });
    socket.on('message', (data, from) => onMessage(data, from.address));
    socket.bind(port, () => {
      if (listener !== socket) return;
      warned = false;
      joinGroups();
      // Networks come and go while the app runs.
      timer = setInterval(joinGroups, REFRESH_MS);
      timer.unref();
    });
  }

  return {
    listen(onMessage) {
      if (!listener && !timer) listen(onMessage);
    },
    send(data) {
      const interfaces = localInterfaces();
      const present = new Set(interfaces.map(({ address }) => address));
      for (const address of [...senders.keys()]) if (!present.has(address)) closeSender(address);
      for (const entry of interfaces) {
        const socket = senderFor(entry.address);
        for (const target of [MULTICAST_ADDRESS, broadcastAddress(entry)]) socket.send(data, port, target, () => undefined);
      }
    },
    close() {
      stopListening();
      for (const address of [...senders.keys()]) closeSender(address);
    },
  };
}
