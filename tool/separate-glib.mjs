// Gives sharp's Linux build a GLib of its own. Run before an app that uses
// sharp in Electron is started or packaged; on other systems it does nothing.
//
//   node tool/separate-glib.mjs
//
// Electron is linked to the system's GLib and sharp's prebuilt libvips carries
// another inside. Linux looks functions up by name across the whole program,
// so libvips ends up calling the system's: that leaks every picture with some
// versions of GLib and crashes with others (2.88, Ubuntu 26.04). macOS and
// Windows look names up per library. Here sharp's copy gets names nobody else
// has, in place: g_free becomes h>free.
import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packages = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', '@img');
const SYMBOLS = 11; // the section type of the names a library shares with others

/** Renames GLib's functions in a library, those it has and those it calls. Returns how many. */
export function renameGlib(elf) {
  if (elf.toString('latin1', 0, 4) !== '\x7fELF' || elf[4] !== 2 || elf[5] !== 1) throw new Error('Not a 64-bit Linux library.');
  const long = (at) => Number(elf.readBigUInt64LE(at));
  const sections = long(40), sectionSize = elf.readUInt16LE(58), sectionCount = elf.readUInt16LE(60);
  const section = (i) => sections + i * sectionSize;
  const symbols = Array.from({ length: sectionCount }, (_, i) => section(i)).find((at) => elf.readUInt32LE(at + 4) === SYMBOLS);
  if (symbols === undefined) throw new Error('The library lists no names.');
  const names = long(section(elf.readUInt32LE(symbols + 40)) + 24);
  const first = long(symbols + 24), end = first + long(symbols + 32);
  const found = new Set();
  for (let at = first; at < end; at += 24) {
    const name = names + elf.readUInt32LE(at);
    if (/^(g_|glib_)/.test(elf.toString('latin1', name, name + 5))) found.add(name);
  }
  for (const name of found) {
    // The library finds names through a hash, hash * 33 + letter. One more here
    // and 33 less there leaves it the same, so its tables stay right.
    elf[name] += 1;
    elf[name + 1] -= 33;
  }
  return found.size;
}

export function separateGlib() {
  if (process.platform !== 'linux') return;
  for (const name of readdirSync(packages).filter((name) => /^sharp-(libvips-)?linux/.test(name))) {
    const folder = path.join(packages, name, 'lib');
    for (const file of readdirSync(folder).filter((file) => /\.node$|\.so(\.|$)/.test(file))) {
      const library = path.join(folder, file), elf = readFileSync(library);
      if (!renameGlib(elf)) continue; // done before
      // In one step, so that a running program keeps the file it has open.
      writeFileSync(`${library}.${process.pid}`, elf);
      renameSync(`${library}.${process.pid}`, library);
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) separateGlib();
