import { runInBackground } from '../../../shared/http/background';

/**
 * Short-lived cache for report results, in two layers:
 *
 * 1. This isolate's memory (also merges concurrent requests for the same key into one computation).
 * 2. The Cloudflare Cache API of the data center, shared by every isolate there. With smart
 *    placement the Worker mostly runs next to Firestore, so this is close to one shared cache.
 *    Outside Workers (Node, tests) `caches` does not exist and only the memory layer is used.
 *
 * Keys must include the tenant id. Entries are never invalidated early: a report may be up to
 * `ttlSeconds` old.
 */
const memory = new Map<string, { expiresAt: number; value: Promise<unknown> }>();
const MAX_MEMORY_ENTRIES = 1000;

interface SharedEntry<T> {
  expiresAt: number;
  value: T;
}

type EdgeCache = {
  match(key: string): Promise<Response | undefined>;
  put(key: string, response: Response): Promise<void>;
};

function edgeCache(): EdgeCache | null {
  const storage = (globalThis as { caches?: { default?: EdgeCache } }).caches;
  return storage?.default ?? null;
}

function cacheUrl(key: string): string {
  // Requests to the API host always reach the Worker first, so these entries are not public.
  const origin = (process.env.PUBLIC_API_URL || 'https://mainapi.odivon.com').replace(/\/+$/, '');
  return `${origin}/__report-cache/${encodeURIComponent(key)}`;
}

async function readShared<T>(key: string): Promise<SharedEntry<T> | null> {
  const cache = edgeCache();
  if (!cache) return null;
  try {
    const response = await cache.match(cacheUrl(key));
    if (!response) return null;
    const entry = (await response.json()) as SharedEntry<T>;
    return entry.expiresAt > Date.now() ? entry : null;
  } catch {
    return null;
  }
}

async function writeShared<T>(key: string, entry: SharedEntry<T>, ttlSeconds: number): Promise<void> {
  const cache = edgeCache();
  if (!cache) return;
  try {
    await cache.put(
      cacheUrl(key),
      new Response(JSON.stringify(entry), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${ttlSeconds}` },
      }),
    );
  } catch {
    // A cache that cannot be written only costs a recomputation.
  }
}

function prune(now: number) {
  if (memory.size < MAX_MEMORY_ENTRIES) return;
  for (const [key, entry] of memory) if (entry.expiresAt <= now) memory.delete(key);
  while (memory.size >= MAX_MEMORY_ENTRIES) memory.delete(memory.keys().next().value as string);
}

/** `compute()`'s result, reused for `ttlSeconds` by every request for the same key. */
export function cachedReport<T>(key: string, ttlSeconds: number, compute: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = memory.get(key);
  if (hit && hit.expiresAt > now) return hit.value as Promise<T>;
  prune(now);
  const entry = { expiresAt: now + ttlSeconds * 1000, value: Promise.resolve() as Promise<unknown> };
  entry.value = (async () => {
    const shared = await readShared<T>(key);
    if (shared) {
      entry.expiresAt = shared.expiresAt;
      return shared.value;
    }
    const value = await compute();
    void runInBackground(writeShared(key, { expiresAt: entry.expiresAt, value }, ttlSeconds));
    return value;
  })();
  entry.value.catch(() => {
    if (memory.get(key) === entry) memory.delete(key);
  });
  memory.set(key, entry);
  return entry.value as Promise<T>;
}

/** Tests only. */
export function clearReportCache() {
  memory.clear();
}
