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
      this.hits.delete(key);
      this.hits.set(key, active);
      return {
        allowed: false,
        limit: this.limit,
        remaining: 0,
        resetAtMs,
        retryAfterSec,
      };
    }

    // Sweep expired buckets before falling back to LRU eviction to prevent spoofed-IP churn
    if (!this.hits.has(key) && this.hits.size >= this.maxKeys) {
      for (const [k, timestamps] of this.hits) {
        if (timestamps.length === 0 || timestamps[timestamps.length - 1]! <= windowStart) {
          this.hits.delete(k);
        }
      }
      if (this.hits.size >= this.maxKeys) {
        const firstKey = this.hits.keys().next().value;
        if (firstKey !== undefined) {
          this.hits.delete(firstKey);
        }
      }
    }

    active.push(nowMs);
    this.hits.delete(key);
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

const VALID_IP_TOKEN_REGEX = /^[0-9a-fA-F:.]{2,64}$/;

function normalizeIpCandidate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let candidate = raw.trim();
  if (!candidate || candidate.length > 64) return null;
  if (candidate.toLowerCase().startsWith("::ffff:")) {
    candidate = candidate.slice(7);
  }
  if (!VALID_IP_TOKEN_REGEX.test(candidate)) return null;
  return candidate;
}

function extractRightmostForwardedIp(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const parts = headerValue.split(",");
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const normalized = normalizeIpCandidate(parts[i]);
    if (normalized) return normalized;
  }
  return null;
}

/**
 * Extracts the trusted client IP without trusting leftmost spoofable x-forwarded-for entries.
 * Priority: x-real-ip (overwritten by Vercel at ingress) -> rightmost x-vercel-forwarded-for
 * -> rightmost x-forwarded-for -> 127.0.0.1.
 */
export function extractClientIp(headers: Headers): string {
  const realIp = normalizeIpCandidate(headers.get("x-real-ip"));
  if (realIp) {
    return realIp;
  }
  const vercelForwarded = extractRightmostForwardedIp(headers.get("x-vercel-forwarded-for"));
  if (vercelForwarded) {
    return vercelForwarded;
  }
  const forwarded = extractRightmostForwardedIp(headers.get("x-forwarded-for"));
  if (forwarded) {
    return forwarded;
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
