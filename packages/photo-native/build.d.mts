/** Whether the addon exists and is newer than its sources. */
export function isBuilt(): boolean;
/** Compiles the addon. Throws when that fails. */
export function build(options?: { force?: boolean; arch?: string }): void;
