import { canOpenFiles, createInstalledApps, type InstalledApps } from '@lumacast/installed-apps';
import type { RecordingEditor } from '@lumacast/stream-host';
import { suiteApp } from '@lumacast/suite';

const recast = suiteApp('recast');
/** The notification about a saved recording waits for the answer. */
const LOOK_TIMEOUT_MS = 2000;

/** Hands saved recordings to the installed Recast. A copy too old to open files counts as not installed. */
export function createRecastEditor(apps: InstalledApps): RecordingEditor {
  const find = async () => {
    const installed = await apps.find(recast);
    return installed && canOpenFiles(recast, installed) ? installed : null;
  };
  return {
    async available() {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((resolve) => { timeout = setTimeout(() => resolve(null), LOOK_TIMEOUT_MS); });
      try { return await Promise.race([find(), late]) !== null; }
      catch { return false; }
      finally { clearTimeout(timeout); }
    },
    async open(file) {
      // Looked for again: it can have been updated or removed since the button appeared.
      const installed = await find();
      if (!installed) throw new Error('Recast is not installed any more.');
      try { await apps.open(recast, installed, [file]); }
      catch (error) {
        console.error('[stream] Recast could not be started', error);
        throw new Error('Recast could not be started.', { cause: error });
      }
    },
  };
}

export function createInstalledRecastEditor(homeDir: string, appDataDir: string): RecordingEditor {
  const { platform, arch } = process;
  if ((platform !== 'darwin' && platform !== 'win32' && platform !== 'linux') || (arch !== 'x64' && arch !== 'arm64')) {
    return { available: async () => false, open: async () => { throw new Error('Recast is not available on this computer.'); } };
  }
  return createRecastEditor(createInstalledApps({ platform, arch, homeDir, appDataDir }));
}
