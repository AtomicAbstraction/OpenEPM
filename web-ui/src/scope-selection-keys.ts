/** Keep lookup requests below the security endpoint's 16 KiB body limit. */
export function scopeKeyBatches<T>(keys: readonly T[]): T[][] {
  const encoder = new TextEncoder();
  const batches: T[][] = [];
  let batch: T[] = [];
  let bytes = 2; // JSON array brackets; reserve the rest for the read envelope.
  for (const key of keys) {
    const size = encoder.encode(JSON.stringify(key)).length;
    if (size + 2 > 12_000)
      throw new Error("Selected resource key is too large.");
    if (
      batch.length === 100 ||
      bytes + size + (batch.length ? 1 : 0) > 12_000
    ) {
      batches.push(batch);
      batch = [];
      bytes = 2;
    }
    bytes += size + (batch.length ? 1 : 0);
    batch.push(key);
  }
  if (batch.length) batches.push(batch);
  return batches;
}
