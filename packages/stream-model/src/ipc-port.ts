/** What the preload reads from an IPC event: the transferred ports. A structural stand-in for Electron's `IpcRendererEvent`. */
export interface StreamIpcEvent {
  readonly ports: readonly MessagePort[];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Electron types listener arguments as any[]; typed handlers must stay assignable
type StreamIpcListener = (event: StreamIpcEvent, ...args: any[]) => void;

/**
 * The subset of Electron's `ipcRenderer` the Stream preload uses. Electron's own object satisfies it, so this
 * package never imports `electron` (a sandboxed preload cannot require anything else).
 */
export interface StreamIpcRenderer {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors ipcRenderer.invoke, whose result the typed StreamAPI narrows per channel
  invoke(channel: string, ...args: unknown[]): Promise<any>;
  send(channel: string, ...args: unknown[]): void;
  on(channel: string, listener: StreamIpcListener): unknown;
  removeListener(channel: string, listener: StreamIpcListener): unknown;
}
