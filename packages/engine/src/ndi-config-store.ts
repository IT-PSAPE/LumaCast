import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NdiOutputConfigMap } from '@lumacast/protocol';
import {
  createDefaultNdiOutputConfigs,
  migrateLegacyNdiOutputConfigs,
  normalizeNdiOutputConfigs,
} from '@lumacast/protocol';
import { CodecError, decodeStoredNdiOutputConfigMap, type CodecContext } from '@lumacast/protocol';

const CONFIG_FILE = 'ndi-output-config.json';
const CURRENT_CONFIG_VERSION = 2;

interface StoredNdiOutputConfigFile {
  version: number;
  outputs: NdiOutputConfigMap;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function ndiConfigContext(operation: string, fieldPath = 'outputs'): CodecContext {
  return { boundary: 'ndi-config', operation, path: fieldPath };
}

export class NdiConfigStore {
  private readonly filePath: string;

  // `configDir` is the directory the config file lives in (the app's
  // Electron `userData` directory in production); injected by the caller
  // so this package has no Electron dependency.
  constructor(configDir: string) {
    this.filePath = path.join(configDir, CONFIG_FILE);
  }

  /**
   * Loads and decodes the persisted config file (issue #150: a hand-edited
   * or corrupted file is a real decode boundary, not just a JSON.parse
   * check). A current-version file's `outputs` map is decoded per known field
   * (`senderName`/`withAlpha`) via `decodeStoredNdiOutputConfigMap`;
   * unrecognized keys are tolerated there, but a missing or wrong-typed known
   * field is not.
   *
   * A failed decode does NOT discard the file: this is compatibility-tolerant
   * stored preferences, not a security boundary, so it falls back to
   * `normalizeNdiOutputConfigs`, which heals field by field. Discarding the
   * whole map instead would reset BOTH outputs' sender names because one field
   * of one output was wrong, and an operator's NDI sender names are
   * configuration they chose for a live broadcast setup. The `CodecError` is
   * logged first, with its exact field path, so a bad file is diagnosable
   * rather than silently healed.
   *
   * Only an unreadable or unparseable file falls all the way back to defaults,
   * since then there is nothing left to heal.
   */
  load(): NdiOutputConfigMap {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as unknown;
    } catch {
      return createDefaultNdiOutputConfigs();
    }

    if (isRecord(parsed) && parsed.version === CURRENT_CONFIG_VERSION && 'outputs' in parsed) {
      const storedOutputs = isRecord(parsed.outputs) ? (parsed.outputs as NdiOutputConfigMap) : null;
      try {
        return decodeStoredNdiOutputConfigMap(parsed.outputs, ndiConfigContext('load'));
      } catch (error) {
        if (error instanceof CodecError) {
          console.error('[NdiConfigStore] Invalid config file, healing per field:', error.message);
        }
        return normalizeNdiOutputConfigs(storedOutputs);
      }
    }

    return migrateLegacyNdiOutputConfigs(isRecord(parsed) ? (parsed as NdiOutputConfigMap) : null);
  }

  save(configs: NdiOutputConfigMap): void {
    let ownedTemporaryPath: string | null = null;
    try {
      const payload: StoredNdiOutputConfigFile = {
        version: CURRENT_CONFIG_VERSION,
        outputs: normalizeNdiOutputConfigs(configs),
      };
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
      const fd = fs.openSync(temporaryPath, 'wx', 0o600);
      ownedTemporaryPath = temporaryPath;
      try {
        fs.writeFileSync(fd, JSON.stringify(payload, null, 2), 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temporaryPath, this.filePath);
    } catch (error) {
      if (ownedTemporaryPath !== null) {
        try { fs.rmSync(ownedTemporaryPath, { force: true }); } catch { /* Best-effort cleanup after a failed save. */ }
      }
      console.error('[NdiConfigStore] Failed to save config:', error);
    }
  }
}
