/**
 * v2.30.2: the last data a page showed (mail list / thread / GM inbox, the profile), so
 * reopening it paints the previous data at once and only refreshes it (no blank → rows flash).
 * Scoped to the account: another user id drops everything. Memory only.
 */
let owner: number | null = null;
const store = new Map<string, unknown>();

export function cached<T>(uid: number | undefined, key: string): T | null {
  if (uid === undefined || uid !== owner) return null;
  return (store.get(key) as T | undefined) ?? null;
}

export function remember(uid: number | undefined, key: string, value: unknown): void {
  if (uid === undefined) return;
  if (uid !== owner) {
    store.clear();
    owner = uid;
  }
  store.set(key, value);
}
