// MediaRecorder timeslices can split EBML elements. Read the WebM stream in
// order and retain complete packets so a replay can start at a video keyframe.
type Bytes = Uint8Array<ArrayBuffer>;
type ElementHeader = { id: number; size: number | null; length: number };
type Packet = { time: number; key: boolean; bytes: Bytes; timeOffset: number };

const ID = {
  ebml: 0x1a45dfa3, segment: 0x18538067, info: 0x1549a966, tracks: 0x1654ae6b,
  cluster: 0x1f43b675, timestamp: 0xe7, simpleBlock: 0xa3, blockGroup: 0xa0,
  block: 0xa1, referenceBlock: 0xfb, duration: 0x4489, timestampScale: 0x2ad7b1,
  trackEntry: 0xae, trackNumber: 0xd7, trackType: 0x83, codec: 0x86,
};
const LEVEL_ONE = new Set([ID.info, ID.tracks, ID.cluster, 0x114d9b74, 0x1c53bb6b, 0x1254c367, 0x1941a469, 0x1043a770]);
const MAX_ELEMENT_BYTES = 16 * 1024 * 1024;
const MAX_RETAINED_BYTES = 128 * 1024 * 1024;
const KEYFRAME_GRACE_SECONDS = 5;

function invalid(): never { throw new Error('The replay encoder produced unsupported WebM data.'); }

function vintLength(first: number, max: number): number {
  for (let length = 1, mask = 0x80; length <= max; length += 1, mask >>= 1) {
    if (first & mask) return length;
  }
  return invalid();
}

function headerAt(bytes: Bytes, offset: number): ElementHeader | null {
  if (offset >= bytes.length) return null;
  const idLength = vintLength(bytes[offset]!, 4);
  if (offset + idLength >= bytes.length) return null;
  let id = 0;
  for (let i = 0; i < idLength; i += 1) id = id * 256 + bytes[offset + i]!;
  const sizeOffset = offset + idLength;
  const sizeLength = vintLength(bytes[sizeOffset]!, 8);
  if (sizeOffset + sizeLength > bytes.length) return null;
  let size = bytes[sizeOffset]! & (0xff >> sizeLength);
  let unknown = size === (0xff >> sizeLength);
  for (let i = 1; i < sizeLength; i += 1) {
    size = size * 256 + bytes[sizeOffset + i]!;
    unknown &&= bytes[sizeOffset + i] === 0xff;
  }
  if (!unknown && !Number.isSafeInteger(size)) invalid();
  return { id, size: unknown ? null : size, length: idLength + sizeLength };
}

function unsigned(bytes: Bytes, start: number, length: number): number {
  if (length < 1 || length > 8) return invalid();
  let result = 0;
  for (let i = 0; i < length; i += 1) result = result * 256 + bytes[start + i]!;
  if (!Number.isSafeInteger(result)) invalid();
  return result;
}

function join(parts: Bytes[]): Bytes {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { result.set(part, offset); offset += part.length; }
  return result;
}

function idBytes(id: number): Bytes {
  const hex = id.toString(16);
  if (hex.length % 2) return invalid();
  return Uint8Array.from(hex.match(/../g)!, (pair) => Number.parseInt(pair, 16));
}

function sizeBytes(size: number): Bytes {
  for (let length = 1; length <= 8; length += 1) {
    if (size > 2 ** (7 * length) - 2) continue;
    const result = new Uint8Array(length);
    let value = size;
    for (let i = length - 1; i >= 0; i -= 1) { result[i] = value % 256; value = Math.floor(value / 256); }
    result[0] = result[0]! | (0x80 >> (length - 1));
    return result;
  }
  return invalid();
}

function element(id: number, data: Bytes): Bytes {
  return join([idBytes(id), sizeBytes(data.length), data]);
}

function integerBytes(value: number): Bytes {
  const result: number[] = [];
  if (!Number.isSafeInteger(value) || value < 0) return invalid();
  do { result.unshift(value % 256); value = Math.floor(value / 256); } while (value > 0);
  return Uint8Array.from(result);
}

function children(data: Bytes): Array<{ header: ElementHeader; start: number; end: number }> {
  const result: Array<{ header: ElementHeader; start: number; end: number }> = [];
  for (let offset = 0; offset < data.length;) {
    const header = headerAt(data, offset);
    if (!header || header.size === null) return invalid();
    const start = offset + header.length;
    const end = start + header.size;
    if (end > data.length) return invalid();
    result.push({ header, start, end });
    offset = end;
  }
  return result;
}

export class WebmReplayBuffer {
  private pending: Bytes = new Uint8Array();
  private phase: 'ebml' | 'segment' | 'levelOne' | 'cluster' = 'ebml';
  private clusterRemaining: number | null = null;
  private clusterTime: number | null = null;
  private ebml: Bytes | null = null;
  private infoParts: Bytes[] | null = null;
  private tracks: Bytes | null = null;
  private trackNumber: number | null = null;
  private scale = 1_000_000;
  private packets: Packet[] = [];
  private retainedBytes = 0;
  private lastTime: number | null = null;
  private lastDelta: number | null = null;

  constructor(private readonly kind: 'video' | 'audio', private readonly durationSeconds: number, private readonly frameRate: number) {}

  get ready(): boolean {
    return Boolean(this.ebml && this.infoParts && this.tracks && this.packets.some((packet) => packet.key));
  }

  private get secondsPerTick(): number { return this.scale / 1_000_000_000; }

  append(input: ArrayBuffer): void {
    const incoming = new Uint8Array(input);
    if (incoming.length > MAX_ELEMENT_BYTES) invalid();
    const data = this.pending.length ? join([this.pending, incoming]) : incoming;
    let offset = 0;
    while (offset < data.length) {
      if (this.phase === 'cluster' && this.clusterRemaining === 0) {
        this.phase = 'levelOne';
        continue;
      }
      const header = headerAt(data, offset);
      if (!header) break;
      if (this.phase === 'cluster' && LEVEL_ONE.has(header.id)) {
        if (this.clusterRemaining !== null) invalid();
        this.phase = 'levelOne';
        continue;
      }
      if (this.phase === 'segment') {
        if (header.id !== ID.segment) invalid();
        offset += header.length;
        this.phase = 'levelOne';
        continue;
      }
      if (this.phase === 'levelOne' && header.id === ID.cluster) {
        this.clusterRemaining = header.size;
        this.clusterTime = null;
        this.phase = 'cluster';
        offset += header.length;
        continue;
      }
      if (header.size === null || header.size > MAX_ELEMENT_BYTES) invalid();
      const end = offset + header.length + header.size;
      if (this.phase === 'cluster' && this.clusterRemaining !== null && end - offset > this.clusterRemaining) invalid();
      if (end > data.length) break;
      const body = data.subarray(offset + header.length, end);
      const raw = data.subarray(offset, end);
      if (this.phase === 'ebml') {
        if (header.id !== ID.ebml) invalid();
        this.ebml = raw.slice();
        this.phase = 'segment';
      } else if (this.phase === 'levelOne') {
        if (header.id === ID.info) this.readInfo(body);
        else if (header.id === ID.tracks) this.readTracks(body, raw);
      } else if (this.phase === 'cluster') {
        if (header.id === ID.timestamp) this.clusterTime = unsigned(body, 0, body.length);
        else if (header.id === ID.simpleBlock || header.id === ID.blockGroup) this.readBlock(header.id, body, raw, header.length);
        if (this.clusterRemaining !== null) this.clusterRemaining -= end - offset;
      }
      offset = end;
    }
    this.pending = data.slice(offset);
    if (this.pending.length > MAX_ELEMENT_BYTES) invalid();
    this.prune();
  }

  private readInfo(body: Bytes): void {
    if (this.infoParts) invalid();
    const fields = children(body);
    const scale = fields.find(({ header }) => header.id === ID.timestampScale);
    if (scale) this.scale = unsigned(body, scale.start, scale.end - scale.start);
    if (this.scale < 1 || this.scale > 1_000_000_000) invalid();
    this.infoParts = fields.filter(({ header }) => header.id !== ID.duration && header.id !== 0xbf)
      .map(({ start, end, header }) => body.slice(start - header.length, end));
  }

  private readTracks(body: Bytes, raw: Bytes): void {
    if (this.tracks) invalid();
    const entries = children(body).filter(({ header }) => header.id === ID.trackEntry);
    if (entries.length !== 1) invalid();
    const entry = entries[0]!;
    const fields = children(body.subarray(entry.start, entry.end));
    const entryData = body.subarray(entry.start, entry.end);
    const number = fields.find(({ header }) => header.id === ID.trackNumber);
    const type = fields.find(({ header }) => header.id === ID.trackType);
    const codec = fields.find(({ header }) => header.id === ID.codec);
    if (!number || !type || !codec) invalid();
    this.trackNumber = unsigned(entryData, number.start, number.end - number.start);
    const trackType = unsigned(entryData, type.start, type.end - type.start);
    const codecName = new TextDecoder().decode(entryData.subarray(codec.start, codec.end));
    if (this.kind === 'video' ? trackType !== 1 || !['V_VP8', 'V_VP9'].includes(codecName) : trackType !== 2 || codecName !== 'A_OPUS') invalid();
    this.tracks = raw.slice();
  }

  private readBlock(id: number, body: Bytes, raw: Bytes, outerLength: number): void {
    if (this.clusterTime === null || this.trackNumber === null) invalid();
    let blockStart = 0;
    let blockEnd = body.length;
    let key = false;
    if (id === ID.blockGroup) {
      const fields = children(body);
      const block = fields.find(({ header }) => header.id === ID.block);
      if (!block) invalid();
      blockStart = block.start;
      blockEnd = block.end;
      key = !fields.some(({ header }) => header.id === ID.referenceBlock);
    }
    if (blockStart >= blockEnd) invalid();
    const trackLength = vintLength(body[blockStart]!, 8);
    if (blockStart + trackLength + 3 > blockEnd) invalid();
    const track = body[blockStart]! & (0xff >> trackLength);
    if (trackLength !== 1 || track !== this.trackNumber) invalid();
    const timeOffset = blockStart + trackLength;
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
    const time = this.clusterTime + view.getInt16(timeOffset);
    const flags = body[timeOffset + 2]!;
    if (flags & 0x06) invalid(); // Laced blocks require a separate packet decoder.
    if (id === ID.simpleBlock) key = Boolean(flags & 0x80);
    if (this.kind === 'audio') key = true;
    if (this.lastTime !== null) {
      if (time < this.lastTime) invalid();
      if (time > this.lastTime) this.lastDelta = time - this.lastTime;
    }
    this.lastTime = time;
    const bytes = raw.slice();
    this.packets.push({ time, key, bytes, timeOffset: outerLength + timeOffset });
    this.retainedBytes += bytes.length;
  }

  private prune(): void {
    if (this.lastTime === null) return;
    const cutoff = this.lastTime - this.durationSeconds / this.secondsPerTick;
    const oldest = cutoff - KEYFRAME_GRACE_SECONDS / this.secondsPerTick;
    let start = 0;
    if (this.kind === 'audio') {
      // Audio must cover the video keyframe preceding the requested cutoff.
      while (start < this.packets.length && this.packets[start]!.time < oldest) start += 1;
    } else {
      // Preserve the newest keyframe at or before the desired start, when close
      // enough. Otherwise wait for a later keyframe without retaining old data.
      for (let i = 0; i < this.packets.length; i += 1) {
        const packet = this.packets[i]!;
        if (packet.time <= cutoff && packet.key) start = i;
        if (packet.time > cutoff) break;
      }
      while (start < this.packets.length && this.packets[start]!.time < oldest) start += 1;
    }
    if (start > 0) {
      for (const packet of this.packets.splice(0, start)) this.retainedBytes -= packet.bytes.length;
    }
    if (this.retainedBytes > MAX_RETAINED_BYTES) invalid();
  }

  /** The video keyframe closest to the requested start without cutting dependencies. */
  videoStart(): number | null {
    if (!this.ready || this.lastTime === null) return null;
    const cutoff = this.lastTime - this.durationSeconds / this.secondsPerTick;
    let candidate: Packet | undefined;
    for (const packet of this.packets) {
      if (!packet.key) continue;
      if (packet.time <= cutoff) candidate = packet;
      else { candidate ??= packet; break; }
    }
    return candidate ? candidate.time * this.secondsPerTick : null;
  }

  /** Build a standalone WebM starting at the supplied track time in seconds. */
  snapshot(startSeconds: number): Blob | null {
    if (!this.ready || !this.ebml || !this.infoParts || !this.tracks || this.lastTime === null) return null;
    const origin = Math.round(startSeconds / this.secondsPerTick);
    const first = this.packets.findIndex((packet) => packet.time >= origin && packet.key);
    if (first < 0) return null;
    const selected = this.packets.slice(first);
    const lastDuration = this.lastDelta ?? Math.max(1, Math.round((this.kind === 'video' ? 1 / this.frameRate : 0.02) / this.secondsPerTick));
    const duration = new Uint8Array(8);
    new DataView(duration.buffer).setFloat64(0, this.lastTime - origin + lastDuration);
    const info = element(ID.info, join([...this.infoParts, element(ID.duration, duration)]));
    const parts: BlobPart[] = [this.ebml, Uint8Array.of(0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff), info, this.tracks];
    let clusterBase = -1;
    let blocks: Bytes[] = [];
    const flush = () => {
      if (!blocks.length) return;
      const timestamp = element(ID.timestamp, integerBytes(clusterBase));
      const size = timestamp.length + blocks.reduce((sum, block) => sum + block.length, 0);
      parts.push(idBytes(ID.cluster), sizeBytes(size), timestamp, ...blocks);
      blocks = [];
    };
    for (const packet of selected) {
      const time = packet.time - origin;
      if (clusterBase < 0 || time - clusterBase > Math.min(32767, 1 / this.secondsPerTick)) {
        flush();
        clusterBase = time;
      }
      const bytes = packet.bytes.slice();
      new DataView(bytes.buffer).setInt16(packet.timeOffset, time - clusterBase);
      blocks.push(bytes);
    }
    flush();
    return new Blob(parts, { type: this.kind === 'video' ? 'video/webm' : 'audio/webm' });
  }
}
