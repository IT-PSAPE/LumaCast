// Small structural WebM fixtures. Packet payloads are markers, not encoded media.
function bytes(hex: string): number[] {
  return hex.match(/../g)!.map((pair) => Number.parseInt(pair, 16));
}

function element(id: string, payload: number[]): number[] {
  if (payload.length >= 127) throw new Error('Fixture element too large.');
  return [...bytes(id), 0x80 | payload.length, ...payload];
}

export function webmFixture(kind: 'video' | 'audio', options: { laced?: boolean; firstKey?: boolean; blockGroups?: boolean; onlyFirstKey?: boolean } = {}): Uint8Array {
  const codec = [...new TextEncoder().encode(kind === 'video' ? 'V_VP9' : 'A_OPUS')];
  const track = element('ae', [
    ...element('d7', [1]), ...element('83', [kind === 'video' ? 1 : 2]), ...element('86', codec),
  ]);
  const result = [
    ...element('1a45dfa3', []),
    ...bytes('1853806701ffffffffffffff'),
    ...element('1549a966', element('2ad7b1', [0x0f, 0x42, 0x40])),
    ...element('1654ae6b', track),
    ...bytes('1f43b675ff'),
    ...element('e7', [0]),
  ];
  for (let frame = 0; frame < 80; frame += 1) {
    const time = frame * 100;
    const key = frame % 10 === 0 && (frame === 0 || !options.onlyFirstKey) && (frame > 0 || options.firstKey !== false);
    const packet = [
      0x81, (time >> 8) & 0xff, time & 0xff,
      (key ? 0x80 : 0) | (options.laced ? 0x02 : 0), frame,
    ];
    if (options.blockGroups) {
      result.push(...element('a0', [...element('a1', packet), ...(key ? [] : element('fb', [0x9c]))]));
    } else {
      result.push(...element('a3', packet));
    }
  }
  return Uint8Array.from(result);
}
