/** Source files whose last commit is later than the prebuilt addon's. */
export function staleSources(times: Record<string, number | null>): string[];

/** Prints a warning (never fails) when the tracked prebuilt NDI addon is stale. */
export function main(options?: { rootDir?: string }): number;
