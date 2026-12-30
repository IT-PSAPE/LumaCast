export interface MatroskaVideo { width: number; height: number; frameRate: number; /** The encoder's avcC record. */ description: Uint8Array }
export interface MatroskaAudio { sampleRate: number; channels: number }
/** `at` is in milliseconds from the start of the stream. */
export interface MatroskaBlock { track: 'video' | 'audio'; at: number; key: boolean; data: Uint8Array }

type Part = Uint8Array | readonly Part[];

const UNKNOWN_SIZE = new Uint8Array([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
const TRACK_NUMBER = { video: 1, audio: 2 };
/** Block times are signed 16-bit offsets from their cluster's. */
const MAX_OFFSET_MS = 30_000;

const flatten = (part: Part): Uint8Array[] => part instanceof Uint8Array ? [part] : part.flatMap(flatten);
const sizeOf = (parts: readonly Uint8Array[]): number => parts.reduce((total, { byteLength }) => total + byteLength, 0);

function join(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(sizeOf(parts));
  let at = 0;
  for (const part of parts) { bytes.set(part, at); at += part.byteLength; }
  return bytes;
}

function unsigned(value: number): Uint8Array {
  const bytes: number[] = [];
  for (let rest = value; bytes.length === 0 || rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return new Uint8Array(bytes);
}

const text = (value: string) => new TextEncoder().encode(value);

function float(value: number): Uint8Array {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, value);
  return bytes;
}

/** Always eight bytes long, which every reader accepts. */
function size(value: number): Uint8Array {
  const bytes = new Uint8Array(8);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x01000000 + Math.floor(value / 2 ** 32));
  view.setUint32(4, value % 2 ** 32);
  return bytes;
}

function element(id: number, content: Part): Uint8Array[] {
  const parts = flatten(content);
  return [unsigned(id), size(sizeOf(parts)), ...parts];
}

/** The start of a live stream whose length nobody knows yet. Sound is 16-bit PCM. */
export function matroskaHeader(video: MatroskaVideo, audio: MatroskaAudio | null): Uint8Array<ArrayBuffer> {
  const tracks: Part[] = [element(0xae, [
    element(0xd7, unsigned(TRACK_NUMBER.video)), element(0x73c5, unsigned(TRACK_NUMBER.video)), element(0x83, unsigned(1)), element(0x9c, unsigned(0)),
    element(0x23e383, unsigned(Math.round(1e9 / video.frameRate))),
    element(0x86, text('V_MPEG4/ISO/AVC')), element(0x63a2, video.description),
    element(0xe0, [element(0xb0, unsigned(video.width)), element(0xba, unsigned(video.height))]),
  ])];
  if (audio) tracks.push(element(0xae, [
    element(0xd7, unsigned(TRACK_NUMBER.audio)), element(0x73c5, unsigned(TRACK_NUMBER.audio)), element(0x83, unsigned(2)), element(0x9c, unsigned(0)),
    element(0x86, text('A_PCM/INT/LIT')),
    element(0xe1, [element(0xb5, float(audio.sampleRate)), element(0x9f, unsigned(audio.channels)), element(0x6264, unsigned(16))]),
  ]));
  return join(flatten([
    element(0x1a45dfa3, [
      element(0x4286, unsigned(1)), element(0x42f7, unsigned(1)), element(0x42f2, unsigned(4)), element(0x42f3, unsigned(8)),
      element(0x4282, text('matroska')), element(0x4287, unsigned(4)), element(0x4285, unsigned(2)),
    ]),
    unsigned(0x18538067), UNKNOWN_SIZE,
    element(0x1549a966, [element(0x2ad7b1, unsigned(1_000_000)), element(0x4d80, text('LumaCast')), element(0x5741, text('LumaCast'))]),
    element(0x1654ae6b, tracks),
  ]));
}

/** One piece of the stream, with its blocks in the order of their times. */
export function matroskaCluster(blocks: readonly MatroskaBlock[]): Uint8Array<ArrayBuffer> {
  const ordered = [...blocks].sort((a, b) => a.at - b.at);
  const pieces: Uint8Array[] = [];
  while (ordered.length > 0) {
    const start = Math.max(0, Math.round(ordered[0]!.at));
    const end = ordered.findIndex(({ at }) => at - start > MAX_OFFSET_MS);
    const parts: Part[] = ordered.splice(0, end < 0 ? ordered.length : end).map(({ track, at, key, data }) => {
      const head = new Uint8Array(4);
      const view = new DataView(head.buffer);
      view.setUint8(0, 0x80 | TRACK_NUMBER[track]);
      view.setInt16(1, Math.round(at) - start);
      view.setUint8(3, key ? 0x80 : 0);
      return element(0xa3, [head, data]);
    });
    pieces.push(...element(0x1f43b675, [element(0xe7, unsigned(start)), ...parts]));
  }
  return join(pieces);
}
