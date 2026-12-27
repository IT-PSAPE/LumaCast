import { execFile } from 'node:child_process';
import { rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/**
 * The default ZIP writer follows framework symlinks, duplicating binaries
 * and changing the signed bundle layout. Supply the finished archive before
 * electron-builder checks freshness and generates its blockmap and feed.
 */
export default async function archiveMac({ targetPresentableName, file, arch }) {
  if (targetPresentableName !== 'macOS zip') return;
  const product = /^(LumaCast|LumaCloud|Lumaflux|Recast)-/.exec(path.basename(file))?.[1];
  const directory = { 1: 'mac', 3: 'mac-arm64', 4: 'mac-universal' }[arch];
  if (!product || !directory) throw new Error('Unknown macOS ZIP target: ' + path.basename(file));
  const bundle = path.join(path.dirname(file), directory, product + '.app');
  const temporary = file + '.partial';
  try {
    await run('/usr/bin/ditto', ['-c', '-k', '--keepParent', '--norsrc', bundle, temporary]);
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}
