/** Runs `work` over the items, a few at a time, in order. Stops taking new ones when `stopped`. */
export async function each<T>(items: Iterable<T>, width: number, work: (item: T) => Promise<void>, stopped: () => boolean = () => false) {
  const queue = items[Symbol.iterator]();
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (!stopped()) {
        const next = queue.next();
        if (next.done) return;
        await work(next.value);
      }
    }),
  );
}
