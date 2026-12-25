/** "1 photo", "1,200 photos". */
export const plural = (count: number, one = 'photo', many = `${one}s`) => `${count.toLocaleString('en')} ${count === 1 ? one : many}`;

/** What a file or folder is called, or `null` when the path names none. Takes paths of either system. */
export const lastPathPart = (path: string): string | null => path.split(/[\\/]/).filter(Boolean).at(-1) ?? null;
