// Keeps a full copy of each CatRealm Radio station's track in Cache Storage so
// repeat listens play from disk instead of streaming it from Central again.
// Keyed by URL: renaming a track on Central makes clients fetch the new one,
// and entries that are no longer a station's track are dropped on save.
export const RADIO_CACHE_NAME = 'catrealm-radio';

// Caches that app-update hard reloads must leave alone (they hold no app assets).
export const PRESERVED_CACHE_NAMES: ReadonlySet<string> = new Set([RADIO_CACHE_NAME]);

const inFlight = new Map<string, Promise<boolean>>();

function hasCacheStorage(): boolean {
  return typeof caches !== 'undefined';
}

// Returns an object URL for the saved track, or null if it isn't saved yet.
// The caller owns the URL and must revoke it.
export async function getCachedRadioUrl(url: string): Promise<string | null> {
  if (!hasCacheStorage()) return null;
  try {
    const cache = await caches.open(RADIO_CACHE_NAME);
    const res = await cache.match(url);
    if (!res) return null;
    return URL.createObjectURL(await res.blob());
  } catch (err) {
    console.warn('[Radio] cache read failed:', err);
    return null;
  }
}

// Downloads the whole track once and saves it. Resolves true when it's saved.
// `keep` lists every track still in use (the stations); anything else saved is
// a stale copy and is removed.
export function saveRadioTrack(url: string, keep: readonly string[] = [url]): Promise<boolean> {
  if (!hasCacheStorage()) return Promise.resolve(false);
  const pending = inFlight.get(url);
  if (pending) return pending;
  const job = (async () => {
    try {
      const cache = await caches.open(RADIO_CACHE_NAME);
      if (await cache.match(url)) return true;
      const res = await fetch(url);
      // Only a complete 200 is worth keeping; a 206 slice would play truncated.
      if (res.status !== 200) return false;
      await cache.put(url, res);
      const keys = await cache.keys();
      const wanted = new Set([url, ...keep]);
      await Promise.all(keys.filter((req) => !wanted.has(req.url)).map((req) => cache.delete(req)));
      return true;
    } catch (err) {
      // Quota or network failure: keep streaming, try again next session.
      console.warn('[Radio] cache save failed:', err);
      return false;
    } finally {
      inFlight.delete(url);
    }
  })();
  inFlight.set(url, job);
  return job;
}

export async function getRadioCacheBytes(url: string): Promise<number | null> {
  if (!hasCacheStorage()) return null;
  try {
    const cache = await caches.open(RADIO_CACHE_NAME);
    const res = await cache.match(url);
    if (!res) return null;
    const length = Number(res.headers.get('content-length'));
    return Number.isFinite(length) && length > 0 ? length : (await res.blob()).size;
  } catch {
    return null;
  }
}

export async function clearRadioCache(): Promise<void> {
  if (hasCacheStorage()) await caches.delete(RADIO_CACHE_NAME);
}
