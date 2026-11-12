export interface LaunchOptions { app: string | null; timeoutMs: number; settleMs: number }
export function parseLaunchArgs(argv: string[]): LaunchOptions;
export function profileLaunchConfig(profileDir: string, options?: { platform?: NodeJS.Platform; noSandbox?: boolean }): { args: string[]; env: Record<string, string> };
export function launchSmoke(appName: string, options?: { timeoutMs?: number; settleMs?: number; rootDir?: string }): Promise<{ app: string; windows: number; problems: string[] }>;
