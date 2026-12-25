import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { FOLDER_NOT_ALLOWED } from '../../shared/assistant-tools';

/** The real path of a file or folder, if it is inside one of the folders the person opened to the assistant. */
export async function assertAllowed(file: string, roots: readonly string[]): Promise<string> {
  const canonical = await realpath(file);
  for (const root of roots) {
    // A folder on an unplugged drive opens nothing.
    const open = await realpath(root).catch(() => null);
    if (!open) continue;
    const inside = path.relative(open, canonical);
    if (inside !== '..' && !inside.startsWith(`..${path.sep}`) && !path.isAbsolute(inside)) return canonical;
  }
  throw new Error(`${FOLDER_NOT_ALLOWED}: This folder is not open to assistants. The person can add it in LumaFlux under Settings › Assistant › Folders.`);
}
