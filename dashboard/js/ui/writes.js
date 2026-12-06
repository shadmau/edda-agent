// Finding quote transactions. state.writes is newest first.

const covers = (w, poolId) => !Array.isArray(w.pools) || w.pools.includes(poolId);

/** The newest write that refreshed this pool. */
export function latestWrite(writes, poolId) {
  for (const w of writes || []) if (covers(w, poolId)) return w;
  return null;
}

/**
 * The write whose quote was live at time t, and the write that replaced it (null while it is
 * still the current one).
 */
export function writeAt(writes, poolId, t) {
  const list = writes || [];
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].t > t) lo = mid + 1;
    else hi = mid;
  }
  let i = lo;
  while (i < list.length && !covers(list[i], poolId)) i++;
  if (i >= list.length) return { write: null, next: null };
  let k = i - 1;
  while (k >= 0 && !covers(list[k], poolId)) k--;
  return { write: list[i], next: k >= 0 ? list[k] : null };
}
