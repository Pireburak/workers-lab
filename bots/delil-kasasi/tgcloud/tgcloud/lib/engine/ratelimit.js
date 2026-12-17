import { cache } from 'sdk';

/**
 * Fixed-window rate limiter on the atomic `cache.incr`. `cache` may drop a value when it is full,
 * which resets a window early; a refusal by the store blocks the request (fail closed).
 */
export async function rateLimit(key, limit = 20, windowSec = 60) {
  try {
    return (await cache.incr(`rl:${key}`, 1, { ttl: windowSec })) <= limit;
  } catch {
    return false;
  }
}
