/** Run bounded mutations in order and report how many items committed. */
export async function runSequentialBatches(
  total: number,
  batchSize: number,
  apply: (offset: number, count: number) => Promise<boolean>,
): Promise<number> {
  if (!Number.isInteger(total) || total < 0 || !Number.isInteger(batchSize) || batchSize < 1) {
    throw new RangeError("Mutation count must be a non-negative integer and batch size must be a positive integer.");
  }
  let completed = 0;
  for (let offset = 0; offset < total; offset += batchSize) {
    const count = Math.min(batchSize, total - offset);
    if (!await apply(offset, count)) break;
    completed += count;
  }
  return completed;
}
