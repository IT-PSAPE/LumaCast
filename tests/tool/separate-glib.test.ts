import { expect, it } from 'vitest';
import { renameGlib } from '../../tool/separate-glib.mjs';

/** The least of a Linux library: a header, a table of symbols and their names. */
function library(names: string[]) {
  const text = Buffer.from(`\0${names.join('\0')}\0`, 'latin1');
  const namesAt = 64, symbolsAt = namesAt + text.length, sectionsAt = symbolsAt + names.length * 24;
  const elf = Buffer.alloc(sectionsAt + 2 * 64);
  elf.write('\x7fELF\x02\x01', 'latin1');
  elf.writeBigUInt64LE(BigInt(sectionsAt), 40);
  elf.writeUInt16LE(64, 58);
  elf.writeUInt16LE(2, 60);
  text.copy(elf, namesAt);
  names.forEach((name, i) => elf.writeUInt32LE(text.indexOf(`\0${name}\0`, 0, 'latin1') + 1, symbolsAt + i * 24));
  // Section 0 holds the names, section 1 the symbols.
  elf.writeBigUInt64LE(BigInt(namesAt), sectionsAt + 24);
  elf.writeUInt32LE(11, sectionsAt + 64 + 4);
  elf.writeBigUInt64LE(BigInt(symbolsAt), sectionsAt + 64 + 24);
  elf.writeBigUInt64LE(BigInt(names.length * 24), sectionsAt + 64 + 32);
  return { elf, names: () => elf.toString('latin1', namesAt + 1, symbolsAt - 1).split('\0') };
}
/** How a library's own table looks names up. */
const hash = (name: string) => [...name].reduce((h, letter) => (Math.imul(h, 33) + letter.charCodeAt(0)) >>> 0, 5381);

it("renames GLib's functions and nothing else, where the library still finds them", () => {
  const before = ['g_object_unref', 'glib_major_version', 'vips_image_new', 'malloc', 'g', 'png_read'];
  const { elf, names } = library(before);
  expect(renameGlib(elf)).toBe(2);
  expect(names()).toEqual(['h>object_unref', 'hKib_major_version', 'vips_image_new', 'malloc', 'g', 'png_read']);
  expect(names().map(hash)).toEqual(before.map(hash));
  expect(renameGlib(elf)).toBe(0);
});

it('refuses a file it does not understand', () => {
  expect(() => renameGlib(Buffer.from('MZ, a Windows library'))).toThrow('Not a 64-bit Linux library.');
});
