/**
 * API Response Caching Utilities
 * Provides simple caching for frequently accessed API endpoints
 */

/**
 * Cache configuration for different endpoints
 */
export const CACHE_CONFIG = {
  // Album lists - changes infrequently
  albums: {
    ttl: 60, // 60 seconds
    key: 'cache:albums:list',
  },
  // Playlist metadata
  playlists: {
    ttl: 60,
    key: 'cache:playlists:list',
  },
  // User preferences
  preferences: {
    ttl: 300, // 5 minutes
    key: 'cache:user:preferences',
  },
  // Storage stats
  storage: {
    ttl: 120, // 2 minutes
    key: 'cache:storage:stats',
  },
  // Films list
  films: {
    ttl: 60,
    key: 'cache:films:list',
  },
};

const cacheStatesByNamespace = new WeakMap();

function acquireCacheState(kv, cacheKey) {
  let states = cacheStatesByNamespace.get(kv);
  if (!states) {
    states = new Map();
    cacheStatesByNamespace.set(kv, states);
  }
  let state = states.get(cacheKey);
  if (!state) {
    state = { generation: 0, pendingWrites: new Set(), activeOperations: 0, states, cacheKey };
    states.set(cacheKey, state);
  }
  state.activeOperations += 1;
  return state;
}

function pruneCacheState(state) {
  if (state.activeOperations === 0 && state.pendingWrites.size === 0
    && state.states.get(state.cacheKey) === state) {
    state.states.delete(state.cacheKey);
  }
}

function releaseCacheState(state) {
  state.activeOperations -= 1;
  pruneCacheState(state);
}

function trackPendingCacheWrite(state, writePromise) {
  const tracked = Promise.resolve(writePromise).finally(() => {
    state.pendingWrites.delete(tracked);
    pruneCacheState(state);
  });
  state.pendingWrites.add(tracked);
  return tracked;
}

async function waitForPendingCacheWrites(state) {
  await Promise.allSettled([...state.pendingWrites]);
}

/**
 * Get cached response or fetch and cache
 * @param {object} kv - KV namespace
 * @param {string} cacheKey - Cache key
 * @param {Function} fetcher - Function that returns the data
 * @param {number} ttl - Time to live in seconds
 * @returns {Promise<any>}
 */
export async function getCachedOrFetch(kv, cacheKey, fetcher, ttl = 60) {
  if (!kv) {
    // No KV available, fetch directly
    return fetcher();
  }

  const state = acquireCacheState(kv, cacheKey);
  const generation = state.generation;
  try {
    // Try to get from cache
    const cached = await kv.get(cacheKey, { type: 'json' });
    if (cached !== null) {
      console.log(`[Cache] Hit: ${cacheKey}`);
      return cached;
    }

    // Cache miss, fetch data
    console.log(`[Cache] Miss: ${cacheKey}`);
    const data = await fetcher();

    // A mutation may have invalidated this snapshot while the fetch was pending.
    if (state.generation === generation) {
      const writePromise = kv.put(cacheKey, JSON.stringify(data), {
        expirationTtl: ttl,
      }).catch(err => {
        console.warn(`[Cache] Failed to store: ${cacheKey}`, err);
      });
      trackPendingCacheWrite(state, writePromise);
    }

    return data;
  } catch (error) {
    console.error(`[Cache] Error: ${cacheKey}`, error);
    // On error, fetch directly
    return fetcher();
  } finally {
    releaseCacheState(state);
  }
}

/**
 * Invalidate cache for a specific key
 * @param {object} kv - KV namespace
 * @param {string} cacheKey - Cache key to invalidate
 */
export async function invalidateCache(kv, cacheKey) {
  if (!kv) return;

  const state = acquireCacheState(kv, cacheKey);
  try {
    state.generation += 1;
    await waitForPendingCacheWrites(state);
    await kv.delete(cacheKey);
    console.log(`[Cache] Invalidated: ${cacheKey}`);
  } catch (error) {
    console.warn(`[Cache] Failed to invalidate: ${cacheKey}`, error);
  } finally {
    releaseCacheState(state);
  }
}

/**
 * Invalidate multiple cache keys
 * @param {object} kv - KV namespace
 * @param {string[]} cacheKeys - Array of cache keys
 */
export async function invalidateMultiple(kv, cacheKeys) {
  if (!kv) return;

  await Promise.all(
    cacheKeys.map(key => invalidateCache(kv, key))
  );
}

/**
 * Create a cached response with appropriate headers
 * @param {any} data - Response data
 * @param {number} maxAge - Cache max-age in seconds
 * @returns {Response}
 */
export function createCachedResponse(data, maxAge = 60) {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': `public, max-age=${maxAge}, stale-while-revalidate=${maxAge * 2}`,
      'CDN-Cache-Control': `public, max-age=${maxAge}`,
    },
  });
}

/**
 * Middleware to add cache headers to responses
 * @param {number} maxAge - Cache max-age in seconds
 * @returns {Function} - Middleware function
 */
export function withCacheHeaders(maxAge = 60) {
  return async (context) => {
    const response = await context.next();

    // Only cache successful GET requests
    if (context.request.method !== 'GET' || response.status !== 200) {
      return response;
    }

    const headers = new Headers(response.headers);
    headers.set('Cache-Control', `public, max-age=${maxAge}, stale-while-revalidate=${maxAge * 2}`);
    headers.set('CDN-Cache-Control', `public, max-age=${maxAge}`);

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}

/**
 * Generate cache key with user context
 * @param {string} baseKey - Base cache key
 * @param {string} userId - User identifier
 * @returns {string}
 */
export function userCacheKey(baseKey, userId) {
  return `${baseKey}:user:${userId}`;
}

/**
 * Generate cache key with query parameters
 * @param {string} baseKey - Base cache key
 * @param {object} params - Query parameters
 * @returns {string}
 */
export function paramsCacheKey(baseKey, params) {
  const sortedParams = Object.keys(params)
    .sort()
    .map(key => `${key}=${params[key]}`)
    .join('&');
  return `${baseKey}:${sortedParams}`;
}

/**
 * Example usage:
 *
 * // In /api/manage/albums.js
 * import { getCachedOrFetch, CACHE_CONFIG, invalidateCache } from '../utils/apiCache.js';
 *
 * export async function onRequestGet(context) {
 *   const albums = await getCachedOrFetch(
 *     context.env.img_url,
 *     CACHE_CONFIG.albums.key,
 *     async () => {
 *       // Fetch albums from database
 *       return fetchAlbumsFromDB(context.env);
 *     },
 *     CACHE_CONFIG.albums.ttl
 *   );
 *
 *   return new Response(JSON.stringify(albums), {
 *     headers: { 'Content-Type': 'application/json' }
 *   });
 * }
 *
 * // When albums are modified, invalidate cache
 * export async function onRequestPost(context) {
 *   // ... create album ...
 *   await invalidateCache(context.env.img_url, CACHE_CONFIG.albums.key);
 *   return new Response('OK');
 * }
 */
