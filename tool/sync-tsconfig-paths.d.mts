export interface PathFormat { file: string; entry(name: string): string; join: string; trailing?: string; comment(text: string): string }
export const FORMATS: Record<'json' | 'tsconfig' | 'vitest', PathFormat>;
export function listPackages(rootDir?: string): string[];
export function renderTable(text: string, format: PathFormat, packages: string[]): string | null;
export function appTableDrift(rootDir: string, packages: string[]): Array<{ file: string; missing: string[]; extra: string[] }>;
export function main(argv: string[], rootDir?: string): number;
