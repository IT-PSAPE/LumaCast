// Public entry for @lumacast/desktop. Main-process only: `createAppWindow`
// imports Electron. Window-chrome constants live in @lumacast/kernel, shared
// with renderers.
export { windowChromeOptions, applyTitleBarOverlay, OVERLAY_COLORS } from './window-chrome';
export type { WindowChromeOptions, CaptionOverlayColors, OverlayTheme, TitleBarOverlayTarget } from './window-chrome';
export { createAppWindow } from './app-window';
export { popupApplicationMenu } from './application-menu';
export type { AppWindowOptions } from './app-window';
export { assertJsonRequestBudget, readBoundedJsonRequest, JsonRequestLimitError } from './bounded-json';
export type { JsonRequestLimits } from './bounded-json';
export {
  createSecureWebPreferences,
  createNavigationPolicy,
  resolveDevServerOrigin,
  isTrustedRendererUrl,
  describeUrlSchemeForLogging,
} from './navigation-policy';
export type { SecureWebPreferences, PreloadlessWebPreferences, RendererTrustOptions, NavigationPolicy, NavigationPolicyOptions } from './navigation-policy';
export { createRendererRecovery, decideRendererRecovery, isRendererCrashReason, DEFAULT_LOOP_WINDOW_MS, DEFAULT_HANG_GRACE_MS } from './renderer-recovery';
export type { RendererRecovery, RendererRecoveryAction, RendererRecoveryChoice, RendererRecoveryDeps, RendererRecoveryOptions, RendererGoneDetails } from './renderer-recovery';
export { createSystemFiguresReader } from './system-figures';
export { registerSecretForRedaction, unregisterSecretForRedaction, redactString, redactValue } from './redaction';
export type { SystemFigures, SystemFiguresDeps, SystemFiguresReader } from './system-figures';
