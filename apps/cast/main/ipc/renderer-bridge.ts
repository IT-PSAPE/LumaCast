/**
 * Cast-local renderer bridge channels that sit outside the shared RPC map:
 * crash-recovery state and dropped-file path grants. Every channel is
 * sender-checked; payloads are decoded strictly before use.
 */
import { PATH_GRANT_CHANNELS, RECOVERY_CHANNELS } from '../bridge-channels';
import { type PathGrantRegistry } from '../path-grants';
import { type RecoveryStateStore } from '../recovery-state';
import { assertTrustedIpcSender } from '../security';
import { safeHandle } from './rpc';
import { ipcMain } from 'electron';

export interface RendererBridgeDeps {
  pathGrants: PathGrantRegistry;
  recoveryState: RecoveryStateStore;
  /** Reloads the main window's renderer; absent in headless registrations. */
  reloadRenderer?: () => void;
  /** NDI blackout awaited before the reload. */
  blackoutNdi?: () => void | Promise<void>;
}

/**
 * A renderer-initiated reload (the root error boundary's Reload) must go through
 * the same recovery path as a crash: arm the one-shot `recovered` flag first so
 * the fresh renderer restores the last reported live slide, then reload.
 */
export async function reloadRendererThroughRecovery(
  recoveryState: RecoveryStateStore,
  reload: (() => void) | undefined,
  blackoutNdi?: () => void | Promise<void>,
): Promise<boolean> {
  if (!reload) return false;
  // Receivers go black before the renderer (the NDI frame source) is torn
  // down, matching the crash path; a failed blackout never blocks the reload.
  try {
    await blackoutNdi?.();
  } catch (error) {
    console.error('NDI blackout failed during renderer reload', error);
  }
  recoveryState.markRecovered();
  reload();
  return true;
}

export function registerRendererBridgeChannels(deps: RendererBridgeDeps): void {
  const { pathGrants, recoveryState } = deps;

  ipcMain.on(RECOVERY_CHANNELS.reloadRenderer, (event) => {
    try {
      assertTrustedIpcSender(event);
    } catch (error) {
      console.error(`[IPC ${RECOVERY_CHANNELS.reloadRenderer}]`, error);
      return;
    }
    void reloadRendererThroughRecovery(recoveryState, deps.reloadRenderer, deps.blackoutNdi).catch((error: unknown) => {
      console.error(`[IPC ${RECOVERY_CHANNELS.reloadRenderer}]`, error);
    });
  });

  ipcMain.on(RECOVERY_CHANNELS.reportLiveState, (event, payload: unknown) => {
    try {
      assertTrustedIpcSender(event);
      recoveryState.reportLiveState(payload);
    } catch (error) {
      console.error(`[IPC ${RECOVERY_CHANNELS.reportLiveState}]`, error);
    }
  });

  safeHandle(RECOVERY_CHANNELS.takeRecoveryInfo, () => recoveryState.takeRecoveryInfo());

  // The preload derives the path with `webUtils.getPathForFile`, which only
  // resolves a real dropped `File`; the main world cannot send this channel.
  ipcMain.on(PATH_GRANT_CHANNELS.grantDroppedPath, (event, filePath: unknown) => {
    try {
      assertTrustedIpcSender(event);
      if (typeof filePath === 'string') pathGrants.grantDropped(filePath);
    } catch (error) {
      console.error(`[IPC ${PATH_GRANT_CHANNELS.grantDroppedPath}]`, error);
    }
  });
}
