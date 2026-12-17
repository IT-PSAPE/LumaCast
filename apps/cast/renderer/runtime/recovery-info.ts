import { castApi, type RecoveryInfo } from '@renderer/runtime/cast-gateway';

// The main process hands recovery info out once per renderer boot. React
// StrictMode runs effects twice in development, so the one-shot request is
// memoised for the lifetime of this renderer.
let recoveryInfoRequest: Promise<RecoveryInfo> | null = null;
export function requestRecoveryInfo(): Promise<RecoveryInfo> {
  recoveryInfoRequest ??= castApi.takeRecoveryInfo?.() ?? Promise.resolve({ recovered: false, liveState: null });
  return recoveryInfoRequest;
}
export function resetRecoveryInfoRequestForTests(): void {
  recoveryInfoRequest = null;
}
