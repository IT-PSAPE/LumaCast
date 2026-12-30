/** Builds what an encoder writes, one tag at a time. */
export const flvHeader = Buffer.from([0x46, 0x4c, 0x56, 1, 5, 0, 0, 0, 9, 0, 0, 0, 0]);

function tag(type: number, at: number, body: Buffer): Buffer {
  const head = Buffer.alloc(11);
  head[0] = type;
  head.writeUIntBE(body.byteLength, 1, 3);
  head.writeUIntBE(at & 0xffffff, 4, 3);
  head[7] = at >>> 24;
  const trailer = Buffer.alloc(4);
  trailer.writeUInt32BE(11 + body.byteLength);
  return Buffer.concat([head, body, trailer]);
}

export const flvSetup = (name = 'setup') => Buffer.concat([
  flvHeader, tag(18, 0, Buffer.from('onMetaData')), tag(9, 0, Buffer.concat([Buffer.from([0x17, 0]), Buffer.from(name)])), tag(8, 0, Buffer.from([0xaf, 0, 1, 2])),
]);
/** A picture whose content names it, so that a test can tell what arrived. */
export const picture = (at: number, key = false, size = 0) => tag(9, at, Buffer.concat([Buffer.from([key ? 0x17 : 0x27, 1]), Buffer.from(`<${at}${key ? 'k' : ''}>`), Buffer.alloc(size)]));
/** Pictures ten times a second with a key picture every second. */
export const pictures = (from: number, to: number, size = 0) => {
  const made: Buffer[] = [];
  for (let at = from; at < to; at += 100) made.push(picture(at, at % 1_000 === 0, size));
  return Buffer.concat(made);
};
export const seen = (bytes: Buffer | null) => [...(bytes?.toString('latin1') ?? '').matchAll(/<(\d+)k?>/g)].map(([, at]) => Number(at));
