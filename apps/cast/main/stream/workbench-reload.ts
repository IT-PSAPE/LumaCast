import type { BrowserWindow } from 'electron';

/** The menu and renderer error boundary share the same confirmation, flush and recovery gate. */
export const workbenchReloadHandlers = new WeakMap<BrowserWindow, (ignoreCache?: boolean) => Promise<void>>();
