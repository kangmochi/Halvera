export interface CoalesceResult<T> {
  readonly value: T;
  readonly coalesced: boolean;
}

/**
 * In-flight promise deduplicator (Map<string, Promise<T>>).
 * Ensures N simultaneous cold requests for the same key execute exactly 1 upstream batch
 * and clean up deterministically on resolve or reject.
 */
export class InFlightCoalescer {
  private readonly inFlight = new Map<string, Promise<unknown>>();

  async run<T>(key: string, factory: () => Promise<T>): Promise<CoalesceResult<T>> {
    const existing = this.inFlight.get(key) as Promise<T> | undefined;
    if (existing) {
      const value = await existing;
      return { value, coalesced: true };
    }

    const promise = Promise.resolve().then(factory);
    this.inFlight.set(key, promise);

    try {
      const value = await promise;
      return { value, coalesced: false };
    } finally {
      if (this.inFlight.get(key) === promise) {
        this.inFlight.delete(key);
      }
    }
  }

  get inFlightCount(): number {
    return this.inFlight.size;
  }

  has(key: string): boolean {
    return this.inFlight.has(key);
  }
}

interface CacheEntry<T> {
  readonly value: T;
  readonly expiresAtMs: number;
  readonly staleUntilMs: number;
}

/**
 * Bounded in-memory TTL cache complementing Edge CDN Cache-Control headers.
 * Serves warm hits in <1ms with 0 upstream calls and powers /api/swap/order gate checks.
 */
export class TtlCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>();
  private readonly maxEntries: number;

  constructor(maxEntries = 200) {
    this.maxEntries = maxEntries;
  }

  get(key: string, nowMs = Date.now()): { value: T; stale: boolean } | null {
    const entry = this.store.get(key);
    if (!entry) {
      return null;
    }
    if (nowMs <= entry.expiresAtMs) {
      return { value: entry.value, stale: false };
    }
    if (nowMs <= entry.staleUntilMs) {
      return { value: entry.value, stale: true };
    }
    this.store.delete(key);
    return null;
  }

  set(key: string, value: T, ttlMs: number, staleWhileRevalidateMs = 0, nowMs = Date.now()): void {
    if (!this.store.has(key) && this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, {
      value,
      expiresAtMs: nowMs + ttlMs,
      staleUntilMs: nowMs + ttlMs + staleWhileRevalidateMs,
    });
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }
}

export const globalCoalescer = new InFlightCoalescer();
