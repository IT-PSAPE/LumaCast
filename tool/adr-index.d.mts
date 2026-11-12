export interface AdrEntry { number: string; file: string; title: string; status: string | null; area: string }
export function areaOf(file: string): string;
export function readAdrs(adrDir: string): AdrEntry[];
export function missingStatuses(adrs: AdrEntry[]): string[];
export function duplicateNumbers(adrs: AdrEntry[]): string[][];
export function renderIndex(adrs: AdrEntry[]): string;
export function main(argv?: string[], rootDir?: string): number;
