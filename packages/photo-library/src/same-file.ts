import { open } from "node:fs/promises";

const PROBE = 64 * 1024;

/**
 * What a file on a disk is to an original on a card: the same, the same but cut short or damaged, or something else.
 * Its size, start, middle and end say so; the whole would mean reading the card a second time.
 */
export async function compare(original: string, copy: string): Promise<"same" | "damaged" | "other"> {
  const a = await open(original, "r");
  try {
    const b = await open(copy, "r");
    try {
      const [{ size }, { size: has }] = await Promise.all([a.stat(), b.stat()]);
      const equal = async (from: number, length: number) => {
        const [one, other] = await Promise.all([a, b].map(async (file) => {
          const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, from);
          return buffer.subarray(0, bytesRead);
        }));
        return one!.length === length && one!.equals(other!);
      };
      if (has > size || (has && !(await equal(0, Math.min(PROBE, has))))) return "other";
      if (has < size) return "damaged";
      // Of a small file this is all of it.
      for (const from of size > 3 * PROBE ? [Math.floor((size - PROBE) / 2), size - PROBE] : [PROBE, 2 * PROBE])
        if (from < size && !(await equal(from, Math.min(PROBE, size - from)))) return "damaged";
      return "same";
    } finally {
      await b.close();
    }
  } finally {
    await a.close();
  }
}
export const sameFile = async (original: string, copy: string) => (await compare(original, copy)) === "same";
