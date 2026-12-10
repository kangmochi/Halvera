export interface RateLimitConfig {
  readonly limit: number;
  readonly windowMs: number;
  readonly maxKeys?: number;
}

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly resetAtMs: number;
  readonly retryAfterSec: number;
}

const DEFAULT_MAX_KEYS = 10_000;

/**
 * Deterministic in-memory sliding-window rate limiter keyed by client IP + route bucket.
 */
export class SlidingWindowRateLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly hits = new Map<string, number[]>();

  constructor(config: RateLimitConfig) {
    if (!Number.isInteger(config.limit) || config.limit <= 0) {
      throw new Error("RateLimitConfig.limit must be a positive integer");
    }
    if (!Number.isFinite(config.windowMs) || config.windowMs <= 0) {
      throw new Error("RateLimitConfig.windowMs must be positive");
    }
    this.limit = config.limit;
    this.windowMs = config.windowMs;
    this.maxKeys = config.maxKeys ?? DEFAULT_MAX_KEYS;
  }

  check(key: string, nowMs = Date.now()): RateLimitResult {
    const windowStart = nowMs - this.windowMs;
    const existing = this.hits.get(key) ?? [];

    // Prune timestamps outside the active sliding window
    let firstValidIdx = 0;
    while (firstValidIdx < existing.length && existing[firstValidIdx]! <= windowStart) {
      firstValidIdx += 1;
    }
    const active = firstValidIdx > 0 ? existing.slice(firstValidIdx) : existing;

    if (active.length >= this.limit) {
      const oldestInWindow = active[0] ?? nowMs;
      const resetAtMs = oldestInWindow + this.windowMs;
      const retryAfterSec = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
      this.hits.set(key, active);
      return {
        allowed: false,
        limit: this.limit,
        remaining: 0,
        resetAtMs,
        retryAfterSec,
      };
    }

    // Evict oldest key if map reaches cap to avoid unbounded memory growth
    if (!this.hits.has(key) && this.hits.size >= this.maxKeys) {
      const firstKey = this.hits.keys().next().value;
      if (firstKey !== undefined) {
        this.hits.delete(firstKey);
      }
    }

    active.push(nowMs);
    this.hits.set(key, active);

    const oldest = active[0] ?? nowMs;
    const resetAtMs = oldest + this.windowMs;
    return {
      allowed: true,
      limit: this.limit,
      remaining: Math.max(0, this.limit - active.length),
      resetAtMs,
      retryAfterSec: 0,
    };
  }

  reset(key?: string): void {
    if (key !== undefined) {
      this.hits.delete(key);
      return;
    }
    this.hits.clear();
  }
}

export function extractClientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first && first.length <= 64) {
      return first;
    }
  }
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp && realIp.length <= 64) {
    return realIp;
  }
  return "127.0.0.1";
}

export function buildRateLimitHeaders(result: RateLimitResult): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(result.limit),
    "X-RateLimit-Remaining": String(result.remaining),
    "X-RateLimit-Reset": String(Math.ceil(result.resetAtMs / 1000)),
  };
  if (!result.allowed) {
    headers["Retry-After"] = String(result.retryAfterSec);
  }
  return headers;
}

// Per-route sliding-window instances (per IP, 60s windows)
export const auditRateLimiter = new SlidingWindowRateLimiter({
  limit: 20,
  windowMs: 60_000,
});

export const quoteCurveRateLimiter = new SlidingWindowRateLimiter({
  limit: 30,
  windowMs: 60_000,
});

export const swapOrderRateLimiter = new SlidingWindowRateLimiter({
  limit: 15,
  windowMs: 60_000,
});

export const swapExecuteRateLimiter = new SlidingWindowRateLimiter({
  limit: 10,
  windowMs: 60_000,
});
