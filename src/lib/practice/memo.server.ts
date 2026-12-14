/**
 * A small in-memory cache for results that cost seconds of CPU to build and change only when a file changes (a year of Day Book vouchers
 * parsed from Excel). A warm server instance answers the second request from here instead of downloading and parsing the file again.
 * The key must name the files and when they last changed, so a new upload is never answered from an old result.
 */
const store = new Map<string, { at: number; value: Promise<unknown> }>();
const MAX_ENTRIES = 12;

export function memoAsync<T>(key: string, ttlMs: number, build: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = store.get(key);
  if (hit && now - hit.at < ttlMs) return hit.value as Promise<T>;
  const value = build();
  store.set(key, { at: now, value });
  // A failed build is not kept: the next request tries again.
  value.catch(() => { if (store.get(key)?.value === value) store.delete(key); });
  while (store.size > MAX_ENTRIES) store.delete(store.keys().next().value as string);
  return value;
}

export function clearMemo(): void { store.clear(); }
