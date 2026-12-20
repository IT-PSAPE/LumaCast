/** A browser page serves every visible view sharing that runtime. */
export function browserFrameRateForSource(sourceId: string, scopes: {
  draftSourceIds?: ReadonlySet<string>;
  programSourceIds: ReadonlySet<string>;
  outgoingSourceIds?: ReadonlySet<string>;
  draftFrameRate?: number;
  programFrameRate?: number;
  outgoingFrameRate?: number;
}): number {
  const program = scopes.programSourceIds.has(sourceId);
  const outgoing = scopes.outgoingSourceIds?.has(sourceId) === true;
  const draft = scopes.draftSourceIds?.has(sourceId) ?? (!program && !outgoing);
  const rates = [
    ...(draft && scopes.draftFrameRate !== undefined ? [scopes.draftFrameRate] : []),
    ...(program && scopes.programFrameRate !== undefined ? [scopes.programFrameRate] : []),
    ...(outgoing && scopes.outgoingFrameRate !== undefined ? [scopes.outgoingFrameRate] : []),
  ];
  return rates.length ? Math.max(...rates) : scopes.programFrameRate ?? scopes.draftFrameRate ?? 30;
}
