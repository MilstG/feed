/**
 * Lightweight in-memory conditional HTTP cache (ETag + Last-Modified)
 * used during burst release sniping so unchanged agency pages return 304 Not Modified
 * with minimal bandwidth and latency.
 */

interface CacheEntry {
  etag?: string;
  lastModified?: string;
  updatedAt: number;
}

const MAX_ENTRIES = 256;
const cache = new Map<string, CacheEntry>();

export function conditionalHeaders(url: string): Record<string, string> {
  const entry = cache.get(url);
  if (!entry) return {};
  const headers: Record<string, string> = {};
  if (entry.etag) headers["if-none-match"] = entry.etag;
  if (entry.lastModified) headers["if-modified-since"] = entry.lastModified;
  return headers;
}

export function rememberValidators(url: string, headers: Headers): void {
  const etag = headers.get("etag") ?? undefined;
  const lastModified = headers.get("last-modified") ?? undefined;
  if (!etag && !lastModified) return;
  if (cache.size >= MAX_ENTRIES && !cache.has(url)) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(url, { etag, lastModified, updatedAt: Date.now() });
}

export function clearHttpCache(url?: string): void {
  if (url) cache.delete(url);
  else cache.clear();
}

export function httpCacheSize(): number {
  return cache.size;
}

export interface ConditionalFetchResult {
  status: number;
  notModified: boolean;
  text: string | null;
}

export async function fetchTextConditional(
  url: string,
  baseHeaders: Record<string, string>,
  timeoutMs = 10_000,
  fetchImpl: typeof fetch = fetch,
): Promise<ConditionalFetchResult> {
  const headers: Record<string, string> = {
    ...baseHeaders,
    ...conditionalHeaders(url),
  };
  const response = await fetchImpl(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status === 304) {
    await response.body?.cancel();
    return { status: 304, notModified: true, text: null };
  }
  if (!response.ok) {
    await response.body?.cancel();
    return { status: response.status, notModified: false, text: null };
  }
  rememberValidators(url, response.headers);
  return { status: response.status, notModified: false, text: await response.text() };
}
