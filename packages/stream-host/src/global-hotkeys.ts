import { globalShortcut, type WebContents } from 'electron';
import type { StreamGlobalHotkeys, StreamHotkeyAction } from '@lumacast/stream-model';
import { IPC_CHANNELS, normalizeGlobalShortcut, unavailableGlobalShortcut } from '@lumacast/stream-model';

interface ShortcutRegistry {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
}

const ACTIONS: Array<keyof StreamGlobalHotkeys> = ['toggleStreaming', 'toggleRecording', 'toggleReplayBuffer', 'saveReplay'];
const REPEAT_QUIET_MS = 700;
const ACTION_LABELS: Record<keyof StreamGlobalHotkeys, string> = {
  toggleStreaming: 'Toggle streaming', toggleRecording: 'Toggle recording',
  toggleReplayBuffer: 'Toggle replay buffer', saveReplay: 'Save replay',
};

function actionLabel(action: string): string {
  if (action in ACTION_LABELS) return ACTION_LABELS[action as keyof StreamGlobalHotkeys];
  if (action.startsWith('switchScene:')) return `scene ${action.slice('switchScene:'.length)}`;
  if (action.startsWith('toggleSourceVisibility:')) return `source ${action.slice('toggleSourceVisibility:'.length)}`;
  return action;
}

export class GlobalHotkeyManager {
  private registered: Record<string, string> = {};
  private desired: Record<string, string> = {};
  private captureActive = false;
  private captureFallback: Record<string, string> = {};
  private registrationEpoch = 0;
  private lastPress = new Map<string, number>();

  constructor(
    private readonly getContents: () => WebContents | null,
    private readonly shortcuts: ShortcutRegistry = globalShortcut,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  set(
    settings: StreamGlobalHotkeys,
    sceneSwitchHotkeys: Record<string, string> = {},
    sourceVisibilityHotkeys: Record<string, string> = {},
  ): void {
    if (!settings || typeof settings !== 'object') throw new Error('Invalid global shortcut settings.');
    if (!sceneSwitchHotkeys || typeof sceneSwitchHotkeys !== 'object' || Array.isArray(sceneSwitchHotkeys)) throw new Error('Invalid scene shortcut settings.');
    if (!sourceVisibilityHotkeys || typeof sourceVisibilityHotkeys !== 'object' || Array.isArray(sourceVisibilityHotkeys)) throw new Error('Invalid source shortcut settings.');
    const next: Record<string, string> = {};
    const owners = new Map<string, string>();
    for (const action of ACTIONS) {
      const value = settings[action];
      if (typeof value !== 'string') throw new Error('Invalid global shortcut settings.');
      next[action] = normalizeGlobalShortcut(value, this.platform);
    }
    for (const [sceneId, value] of Object.entries(sceneSwitchHotkeys)) {
      if (!sceneId || sceneId.length > 128 || /[\u0000-\u001f\u007f]/.test(sceneId) || typeof value !== 'string') {
        throw new Error('Invalid scene shortcut settings.');
      }
      next[`switchScene:${sceneId}`] = normalizeGlobalShortcut(value, this.platform);
    }
    for (const [sourceId, value] of Object.entries(sourceVisibilityHotkeys)) {
      if (!sourceId || sourceId.length > 128 || /[\u0000-\u001f\u007f]/.test(sourceId) || typeof value !== 'string') {
        throw new Error('Invalid source shortcut settings.');
      }
      next[`toggleSourceVisibility:${sourceId}`] = normalizeGlobalShortcut(value, this.platform);
    }
    for (const [action, accelerator] of Object.entries(next)) {
      if (!accelerator) continue;
      const identity = accelerator.toLowerCase();
      const owner = owners.get(identity);
      if (owner) throw new Error(`${accelerator} is already assigned to ${actionLabel(owner)}.`);
      owners.set(identity, action);
    }
    const activeNext = Object.fromEntries(Object.entries(next).filter(([, accelerator]) => accelerator !== ''));
    if (this.captureActive) {
      this.desired = activeNext;
      return;
    }
    this.install(activeNext);
    this.desired = activeNext;
  }

  /** Temporarily releases only this manager's accelerators while a recorder has focus. */
  setCaptureActive(active: boolean): void {
    if (active === this.captureActive) {
      if (!active) this.install(this.desired);
      return;
    }
    if (active) {
      this.captureFallback = this.registered;
      this.captureActive = true;
      this.unregister();
      this.lastPress.clear();
      return;
    }
    this.captureActive = false;
    try {
      this.install(this.desired);
    } catch (error) {
      // Capture releases the whole set. Another app may have taken just one
      // key in the meantime. Keep the other live controls available.
      const missing = this.registerAll(this.captureFallback, true);
      this.captureFallback = {};
      if (missing) {
        throw new Error(`${error instanceof Error ? error.message : 'Could not register global shortcuts.'} The previous shortcuts could not all be restored.`, { cause: error });
      }
      throw error;
    }
    this.captureFallback = {};
  }

  unregisterAll(): void {
    this.desired = {};
    this.captureFallback = {};
    this.unregister();
    this.lastPress.clear();
  }

  private dispatch(action: string): void {
    if (this.captureActive) return;
    // Electron exposes neither keyup nor repeat. Require a quiet interval
    // before another live action; each repeat callback extends that interval.
    const now = Date.now();
    const previous = this.lastPress.get(action) ?? -Infinity;
    this.lastPress.set(action, now);
    if (now - previous < REPEAT_QUIET_MS) return;
    const contents = this.getContents();
    if (contents && !contents.isDestroyed()) contents.send(IPC_CHANNELS.globalHotkey, action as StreamHotkeyAction);
  }

  private registerAll(bindings: Record<string, string>, restoreAvailable = false): string | null {
    let missing: string | null = null;
    const epoch = ++this.registrationEpoch;
    const installed: Record<string, string> = {};
    for (const [action, accelerator] of Object.entries(bindings)) {
      let didRegister: boolean;
      try { didRegister = this.shortcuts.register(accelerator, () => {
        if (this.registrationEpoch === epoch) this.dispatch(action);
      }); }
      catch { didRegister = false; }
      if (!didRegister) {
        if (restoreAvailable) {
          missing ??= accelerator;
          continue;
        }
        this.registrationEpoch++;
        for (const active of Object.values(installed)) this.shortcuts.unregister(active);
        return accelerator;
      }
      installed[action] = accelerator;
    }
    this.registered = installed;
    return missing;
  }

  private install(next: Record<string, string>): void {
    if (Object.keys(next).length === Object.keys(this.registered).length
      && Object.entries(next).every(([action, accelerator]) => accelerator === this.registered[action])) return;
    const previous = this.registered;
    this.unregister();
    const failed = this.registerAll(next);
    if (!failed) {
      this.lastPress.clear();
      return;
    }
    this.registered = {};
    if (this.registerAll(previous, true)) throw new Error(`${failed} is in use, and the previous shortcuts could not all be restored.`);
    throw new Error(unavailableGlobalShortcut(failed, this.platform));
  }

  private unregister(): void {
    this.registrationEpoch++;
    for (const accelerator of Object.values(this.registered)) this.shortcuts.unregister(accelerator);
    this.registered = {};
  }
}
