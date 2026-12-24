import fs from 'node:fs';
import path from 'node:path';
import { decoders as d, type Infer } from '@lumacast/protocol';
import { createIdentity, exportIdentity, importIdentity, type SessionIdentity } from './identity';
import { context } from './wire';

const SETTINGS_FILE = 'session-settings.json';
const decodeSettings = d.object({
  required: { version: d.finiteNumber, used: d.boolean },
  optional: { name: d.string, personKey: d.string },
}, { unknownKeys: 'ignore' });
type Settings = Infer<typeof decodeSettings>;

/**
 * Remembers in `<userData>/session-settings.json` who this machine's operator is, and that sessions have been
 * used, so machines that never open Session never listen on the network or announce themselves. An unreadable
 * file only means "not used yet".
 */
export class SessionSettingsStore {
  private readonly filePath: string;
  private settings: Settings | null = null;
  private identity: SessionIdentity | null = null;

  constructor(userDataPath: string) {
    this.filePath = path.join(userDataPath, SETTINGS_FILE);
  }

  private read(): Settings {
    if (this.settings) return this.settings;
    try {
      this.settings = decodeSettings(JSON.parse(fs.readFileSync(this.filePath, 'utf-8')), context('settings'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[Session] Settings could not be read:', error);
      this.settings = { version: 1, used: false };
    }
    return this.settings;
  }

  /** What could not be saved still holds until LumaCast quits. */
  private save(change: Partial<Settings>): void {
    this.settings = { ...this.read(), ...change };
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tempPath = `${this.filePath}.tmp`;
      // Holds a private key.
      fs.writeFileSync(tempPath, JSON.stringify(this.settings, null, 2), { encoding: 'utf-8', mode: 0o600 });
      fs.renameSync(tempPath, this.filePath);
    } catch (error) {
      console.warn('[Session] Settings could not be saved:', error);
    }
  }

  hasBeenUsed(): boolean {
    return this.read().used;
  }

  markUsed(): void {
    if (!this.hasBeenUsed()) this.save({ used: true });
  }

  get name(): string | null {
    return this.read().name ?? null;
  }

  setName(name: string): void {
    if (this.name !== name) this.save({ name });
  }

  /** The key this machine's operator is known by, made the first time it is needed. */
  person(): SessionIdentity {
    if (this.identity) return this.identity;
    const { personKey } = this.read();
    if (personKey) {
      try {
        this.identity = importIdentity(personKey);
        return this.identity;
      } catch (error) {
        console.warn('[Session] The account key could not be read:', error);
      }
    }
    this.identity = createIdentity();
    this.save({ personKey: exportIdentity(this.identity) });
    return this.identity;
  }
}
