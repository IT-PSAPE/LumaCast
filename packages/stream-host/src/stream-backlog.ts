/** Nine bytes of FLV header and the size of the tag before the first. */
const FILE_HEADER_BYTES = 13;
const TAG_HEADER_BYTES = 11;
const TAG_TRAILER_BYTES = 4;
const AUDIO = 8;
const VIDEO = 9;
const SCRIPT = 18;
const AVC = 7;
const AAC = 10;

/**
 * What the sender wrote last can still be lost on the way, so a new connection starts a little before it. Viewers may
 * see a moment twice, which is better than never.
 */
const OVERLAP_MS = 2_000;

interface Tag { bytes: Buffer; at: number; key: boolean }

/** What one encoder made. The next has headers of its own, so it needs a connection of its own. */
interface Segment { serial: number; setup: Buffer[]; tags: Tag[]; ended: boolean }

export interface BacklogLimits { bytes: number; ms: number }
const LIMITS: BacklogLimits = { bytes: 256 * 1024 * 1024, ms: 2 * 60_000 };

function lastIndex(tags: readonly Tag[], fits: (tag: Tag) => boolean): number {
  let index = tags.length - 1;
  while (index >= 0 && !fits(tags[index]!)) index -= 1;
  return index;
}

/**
 * What the encoder made and the service may not have yet. The encoder writes at its own pace and a sender takes it as
 * fast as the connection allows, so a slow or lost connection loses nothing until this is full. Times are those of the
 * whole programme, across encoders.
 */
export class StreamBacklog {
  private readonly segments: Segment[] = [];
  private made = 0;
  private partial: Buffer = Buffer.alloc(0);
  /** Where the current encoder's own clock starts. */
  private origin = 0;
  /** The tag the sender takes next, in the first segment. */
  private next = 0;
  private bytes = 0;
  private newest = 0;
  private confirmed = 0;
  /** How much was given up because this was full. */
  lostMs = 0;

  constructor(private readonly limits: BacklogLimits = LIMITS) {}

  /** A new encoder starts. */
  begin(): void {
    this.end();
    this.origin = this.newest;
    this.partial = Buffer.alloc(0);
    this.segments.push({ serial: this.made += 1, setup: [], tags: [], ended: false });
  }

  /** The encoder writes nothing more. */
  end(): void {
    const current = this.segments.at(-1);
    if (!current) return;
    current.ended = true;
    // No connection could start with it, and it would keep the next one waiting.
    if (current.tags.some((tag) => tag.key)) return;
    for (const tag of current.tags) this.bytes -= tag.bytes.byteLength;
    this.segments.pop();
  }

  push(chunk: Buffer): void {
    const segment = this.segments.at(-1);
    if (!segment || segment.ended) return;
    const bytes = this.partial.byteLength > 0 ? Buffer.concat([this.partial, chunk]) : chunk;
    let at = 0;
    if (segment.setup.length === 0) {
      if (bytes.byteLength < FILE_HEADER_BYTES) { this.partial = bytes; return; }
      segment.setup.push(Buffer.from(bytes.subarray(0, FILE_HEADER_BYTES)));
      at = FILE_HEADER_BYTES;
    }
    while (bytes.byteLength - at >= TAG_HEADER_BYTES) {
      const size = TAG_HEADER_BYTES + bytes.readUIntBE(at + 1, 3) + TAG_TRAILER_BYTES;
      if (bytes.byteLength - at < size) break;
      this.add(segment, Buffer.from(bytes.subarray(at, at + size)));
      at += size;
    }
    this.partial = Buffer.from(bytes.subarray(at));
    this.trim();
  }

  /** Whether a connection has something to start with. */
  get ready(): boolean { return this.segments[0]?.tags.some((tag) => tag.key) ?? false; }

  /** The sender has taken all that its connection can carry. */
  get exhausted(): boolean {
    const segment = this.segments[0];
    return !segment || (segment.ended && this.next >= segment.tags.length);
  }

  /** Whether the sender works on what is being made now, not on what an earlier encoder left. */
  get current(): boolean { return this.segments.length === 1; }

  /** Which encoder's work comes next. It changes when a connection's own was given up. */
  get serial(): number { return this.segments[0]?.serial ?? 0; }

  get behindMs(): number { return Math.max(0, this.newest - this.confirmed); }

  /** A connection starts. Returns its headers and when in the programme it takes up. */
  open(): { setup: Buffer; from: number } {
    const segment = this.segments[0]!;
    this.next = this.keyBefore(segment, this.confirmed - OVERLAP_MS);
    const from = segment.tags[this.next]!.at;
    this.release(segment);
    return { setup: Buffer.concat(segment.setup), from };
  }

  take(): Buffer | null {
    const tag = this.segments[0]?.tags[this.next];
    if (!tag) return null;
    this.next += 1;
    return tag.bytes;
  }

  /** The service was sent everything up to here. */
  confirm(at: number): void {
    this.confirmed = Math.max(this.confirmed, Math.min(at, this.newest));
    const segment = this.segments[0];
    if (segment) this.release(segment);
  }

  /** Everything the sender took has been sent, and the next connection carries what a newer encoder made. */
  close(): void {
    const [segment] = this.segments;
    if (!segment || !this.exhausted) return;
    this.confirmed = Math.max(this.confirmed, segment.tags.at(-1)?.at ?? 0);
    for (const tag of segment.tags) this.bytes -= tag.bytes.byteLength;
    this.segments.shift();
    this.next = 0;
  }

  /** Nobody has seen any of it yet, so nobody misses what is old. */
  skipToNewest(): void {
    while (this.segments.length > 1 && this.segments[1]!.tags.length > 0) this.dropFirstSegment();
    const segment = this.segments[0];
    if (!segment) return;
    this.next = Math.max(0, lastIndex(segment.tags, (tag) => tag.key));
    this.confirmed = Math.max(this.confirmed, segment.tags[this.next]?.at ?? 0);
    this.release(segment, this.next);
  }

  private add(segment: Segment, bytes: Buffer): void {
    const type = bytes[0]! & 0x1f;
    const [format, packet] = [bytes[TAG_HEADER_BYTES] ?? 0, bytes[TAG_HEADER_BYTES + 1]];
    const isSetup = type === SCRIPT || (type === VIDEO && (format & 0x0f) === AVC && packet === 0)
      || (type === AUDIO && format >> 4 === AAC && packet === 0);
    if (isSetup) { segment.setup.push(bytes); return; }
    if (type !== VIDEO && type !== AUDIO) return;
    const at = this.origin + ((bytes[7]! << 24) | bytes.readUIntBE(4, 3));
    segment.tags.push({ bytes, at, key: type === VIDEO && format >> 4 === 1 });
    this.bytes += bytes.byteLength;
    this.newest = Math.max(this.newest, at);
  }

  private keyBefore(segment: Segment, at: number): number {
    const before = lastIndex(segment.tags, (tag) => tag.key && tag.at <= at);
    return before >= 0 ? before : Math.max(0, segment.tags.findIndex((tag) => tag.key));
  }

  /** Forgets what no connection will need again. */
  private release(segment: Segment, until = Math.min(this.next, this.keyBefore(segment, this.confirmed - OVERLAP_MS))): void {
    for (const tag of segment.tags.splice(0, until)) this.bytes -= tag.bytes.byteLength;
    this.next -= until;
  }

  private trim(): void {
    while (this.bytes > this.limits.bytes || this.behindMs > this.limits.ms) {
      const segment = this.segments[0]!;
      const following = segment.tags.findIndex((tag, index) => index > 0 && tag.key);
      if (following < 0 && this.segments.length === 1) return;
      const resumesAt = following < 0 ? this.segments[1]!.tags[0]?.at ?? this.newest : segment.tags[following]!.at;
      this.lostMs += Math.max(0, resumesAt - Math.max(this.confirmed, segment.tags[this.next]?.at ?? resumesAt));
      this.confirmed = Math.max(this.confirmed, resumesAt);
      if (following < 0) { this.dropFirstSegment(); continue; }
      this.next = Math.max(this.next, following);
      this.release(segment, following);
    }
  }

  private dropFirstSegment(): void {
    for (const tag of this.segments.shift()!.tags) this.bytes -= tag.bytes.byteLength;
    this.next = 0;
  }
}
