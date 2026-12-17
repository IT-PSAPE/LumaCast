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
  /** Use the workbench gate even when the root error boundary has unmounted the studio. */
  reloadRenderer?: () => Promise<void> | undefined;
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
    void deps.reloadRenderer?.()?.catch((error: unknown) => {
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
