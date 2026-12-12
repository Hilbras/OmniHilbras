import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { enrichWithModelsDev, type ModelsDevCatalog, parseModelsDevCatalog } from '@omnihilbras/providers';

/**
 * Runtime cache for the public models.dev price list.
 *
 * The gateway reads this only to fill models whose provider catalog states no price. It is fetched in
 * the background, cached for a day and never blocks a request: a missing or stale file simply leaves
 * those models unpriced instead of inventing a rate.
 */
const CACHE_FILE = 'models-dev.json';
const CACHE_VERSION = 1;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 60_000;

let catalog: ModelsDevCatalog | undefined;
let refreshing: Promise<boolean> | undefined;

interface CacheFile {
  version: number;
  catalog: ModelsDevCatalog;
}

function cachePath(dir: string): string {
  return join(dir, CACHE_FILE);
}

/** Load yesterday's snapshot synchronously so startup repricing can use it. */
export function loadModelsDevCache(dir: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(cachePath(dir), 'utf8')) as Partial<CacheFile>;
    if (parsed.version !== CACHE_VERSION || !parsed.catalog || typeof parsed.catalog !== 'object') return false;
    if (!parsed.catalog.providers || typeof parsed.catalog.providers !== 'object') return false;
    catalog = parsed.catalog;
    return true;
  } catch {
    return false;
  }
}

/** True when no snapshot is loaded or the loaded one is older than a day. */
export function modelsDevCacheStale(): boolean {
  if (!catalog) return true;
  const fetchedAt = Date.parse(catalog.fetchedAt);
  return !Number.isFinite(fetchedAt) || Date.now() - fetchedAt > MAX_AGE_MS;
}

/**
 * Download and replace the snapshot. Failures are non-fatal and leave the previous snapshot in place.
 *
 * Concurrent callers share one request, so two probes cannot download the same 7 MB document twice.
 */
export function refreshModelsDev(dir: string): Promise<boolean> {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const response = await fetch('https://models.dev/api.json', {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) return false;
      const parsed = parseModelsDevCatalog((await response.json()) as unknown);
      if (!parsed) return false;
      catalog = parsed;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const target = cachePath(dir);
      const temporary = `${target}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify({ version: CACHE_VERSION, catalog: parsed } satisfies CacheFile), {
        mode: 0o600,
      });
      renameSync(temporary, target);
      return true;
    } catch {
      return false;
    } finally {
      refreshing = undefined;
    }
  })();
  return refreshing;
}

/** Fill catalog rows that state no price. Returns the input untouched when no snapshot is loaded. */
export function enrichModelMeta(
  providerId: string,
  meta: Record<string, Record<string, unknown>> | undefined,
): Record<string, Record<string, unknown>> | undefined {
  if (!catalog || !meta) return meta;
  return enrichWithModelsDev(catalog, providerId, meta).meta;
}

export function modelsDevCatalog(): ModelsDevCatalog | undefined {
  return catalog;
}
