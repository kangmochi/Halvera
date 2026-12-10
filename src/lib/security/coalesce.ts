export interface CoalesceResult<T> {
  readonly value: T;
  readonly coalesced: boolean;
}

export class CoalescerCapacityError extends Error {
  readonly maxInFlight: number;

  constructor(maxInFlight: number) {
    super(`In-flight coalescer capacity exceeded (${maxInFlight} concurrent keys max)`);
    this.name = "CoalescerCapacityError";
    this.maxInFlight = maxInFlight;
  }
}

/**
 * In-flight promise deduplicator (Map<string, Promise<T>>).
 * Ensures N simultaneous cold requests for the same key execute exactly 1 upstream batch
 * and clean up deterministically on resolve or reject.
 */
export class InFlightCoalescer {
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly maxInFlight: number;

  constructor(maxInFlight = 256) {
    if (!Number.isInteger(maxInFlight) || maxInFlight <= 0) {
      throw new Error("InFlightCoalescer maxInFlight must be a positive integer");
    }
    this.maxInFlight = maxInFlight;
  }

  async run<T>(key: string, factory: () => Promise<T>): Promise<CoalesceResult<T>> {
    const existing = this.inFlight.get(key) as Promise<T> | undefined;
    if (existing) {
      const value = await existing;
      return { value, coalesced: true };
    }

    if (this.inFlight.size >= this.maxInFlight) {
      throw new CoalescerCapacityError(this.maxInFlight);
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
      // Promote fresh hit to MRU tail for true O(1) LRU behavior
      this.store.delete(key);
      this.store.set(key, entry);
      return { value: entry.value, stale: false };
    }
    if (nowMs <= entry.staleUntilMs) {
      return { value: entry.value, stale: true };
    }
    this.store.delete(key);
    return null;
  }

  set(key: string, value: T, ttlMs: number, staleWhileRevalidateMs = 0, nowMs = Date.now()): void {
    // Always delete first so re-writes of existing/stale keys move to the MRU tail
    this.store.delete(key);

    if (this.store.size >= this.maxEntries) {
      // Sweep entries past staleUntilMs first
      for (const [k, entry] of this.store) {
        if (nowMs > entry.staleUntilMs) {
          this.store.delete(k);
        }
      }
      // Next sweep stale entries past expiresAtMs before evicting fresh hot entries
      if (this.store.size >= this.maxEntries) {
        for (const [k, entry] of this.store) {
          if (nowMs > entry.expiresAtMs) {
            this.store.delete(k);
          }
        }
      }
      // Finally evict LRU entry if still at capacity
      if (this.store.size >= this.maxEntries) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey !== undefined) {
          this.store.delete(oldestKey);
        }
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
