// Original synthetic uncompressed Bayer DNG, with no embedded preview.
// TIFF/DNG tags describe a 16-bit RGGB sensor and an identity color matrix. With
// `linear` every pixel has all three colours, as in files that were demosaiced before.
export function dng(orientation = 1, width = 64, height = 48, linear = false) {
  const samples = linear ? 3 : 1;
  const entries: { tag: number; type: number; count: number; data: Buffer }[] = [];
  const add = (tag: number, type: 1 | 2 | 3 | 4 | 5 | 10, values: string | number[]) => {
    const size = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 4, 10: 4 }[type];
    const data =
      typeof values === 'string'
        ? Buffer.from(values + '\0')
        : Buffer.alloc(values.length * size);
    if (typeof values !== 'string')
      values.forEach((value, index) => {
        if (size === 1) data.writeUInt8(value, index);
        else if (size === 2) data.writeUInt16LE(value, index * 2);
        else data.writeInt32LE(value, index * 4);
      });
    entries.push({
      tag,
      type,
      count: data.length / size / ([5, 10].includes(type) ? 2 : 1),
      data,
    });
  };
  add(254, 4, [0]);
  add(256, 4, [width]);
  add(257, 4, [height]);
  add(258, 3, Array(samples).fill(16));
  add(259, 3, [1]);
  add(262, 3, [linear ? 34892 : 32803]);
  add(271, 2, 'Lumaflux');
  add(272, 2, 'Synthetic RAW');
  add(273, 4, [0]);
  add(274, 3, [orientation]);
  add(277, 3, [samples]);
  add(278, 4, [height]);
  add(279, 4, [width * height * samples * 2]);
  add(284, 3, [1]);
  if (!linear) {
    add(33421, 3, [2, 2]);
    add(33422, 1, [0, 1, 1, 2]);
  }
  add(50706, 1, [1, 4, 0, 0]);
  add(50707, 1, [1, 1, 0, 0]);
  add(50708, 2, 'Lumaflux Synthetic RAW');
  add(50717, 4, Array(samples).fill(65535));
  add(50721, 10, [1, 1, 0, 1, 0, 1, 0, 1, 1, 1, 0, 1, 0, 1, 0, 1, 1, 1]);
  add(50728, 5, [1, 1, 1, 1, 1, 1]);
  add(50778, 3, [21]);
  entries.sort((left, right) => left.tag - right.tag);
  let offset = 8 + 2 + entries.length * 12 + 4;
  const extra = entries.reduce(
    (sum, entry) =>
      sum +
      (entry.data.length > 4
        ? entry.data.length + (entry.data.length % 2)
        : 0),
    0,
  );
  const pixelsOffset = offset + extra;
  const output = Buffer.alloc(pixelsOffset + width * height * samples * 2);
  output.write('II');
  output.writeUInt16LE(42, 2);
  output.writeUInt32LE(8, 4);
  output.writeUInt16LE(entries.length, 8);
  entries.forEach((entry, index) => {
    const position = 10 + index * 12;
    output.writeUInt16LE(entry.tag, position);
    output.writeUInt16LE(entry.type, position + 2);
    output.writeUInt32LE(entry.count, position + 4);
    if (entry.tag === 273) entry.data.writeUInt32LE(pixelsOffset);
    if (entry.data.length <= 4) entry.data.copy(output, position + 8);
    else {
      output.writeUInt32LE(offset, position + 8);
      entry.data.copy(output, offset);
      offset += entry.data.length + (entry.data.length % 2);
    }
  });
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      for (let sample = 0; sample < samples; sample++)
        output.writeUInt16LE(
          5000 + x * 160 + y * 80,
          pixelsOffset + ((y * width + x) * samples + sample) * 2,
        );
  return output;
}
