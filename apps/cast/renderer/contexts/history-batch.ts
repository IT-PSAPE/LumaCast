let sequence = 0;

export function createHistoryBatchId(): string {
  sequence += 1;
  return `cast-history-${sequence}`;
}
