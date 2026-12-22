import fs from 'node:fs';
import path from 'node:path';
import { decoders as d } from '@lumacast/protocol';
import { context } from './wire';

const SETTINGS_FILE = 'session-settings.json';
const decodeSettings = d.object({ required: { version: d.finiteNumber, used: d.boolean } }, { unknownKeys: 'ignore' });

/**
 * Remembers in `<userData>/session-settings.json` that sessions have been used, so machines that never
 * open the Session dialog never listen on the network. An unreadable file only means "not used yet".
 */
export class SessionSettingsStore {
  private readonly filePath: string;

  constructor(userDataPath: string) {
    this.filePath = path.join(userDataPath, SETTINGS_FILE);
  }

  hasBeenUsed(): boolean {
    try {
      return decodeSettings(JSON.parse(fs.readFileSync(this.filePath, 'utf-8')), context('settings')).used;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[Session] Settings could not be read:', error);
      return false;
    }
  }

  markUsed(): void {
    if (this.hasBeenUsed()) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tempPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tempPath, JSON.stringify({ version: 1, used: true }, null, 2), 'utf-8');
      fs.renameSync(tempPath, this.filePath);
    } catch (error) {
      console.warn('[Session] Settings could not be saved:', error);
    }
  }
}
