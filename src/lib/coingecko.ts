import {
  type OhlcvCandle,
  type RawPoolTrade,
  type RawTopTrader,
  type RawWalletTrade,
} from "./math/decay";
import { safeFiniteNumber } from "./math/guards";
import { normalizeSolanaMint } from "./presets";

export const COINGECKO_PRO_BASE_URL = "https://pro-api.coingecko.com/api/v3";
export const MAX_AUDIT_COINGECKO_CALLS = 22;

function assertServerOnly(): void {
  if (typeof window !== "undefined") {
    throw new Error("coingecko.ts must only be imported on the server.");
  }
}

export class CoinGeckoApiError extends Error {
  readonly status: number;
  readonly endpoint: string;

  constructor(status: number, endpoint: string, message: string) {
    super(`CoinGecko API error (${status}) on ${endpoint}: ${message}`);
    this.name = "CoinGeckoApiError";
    this.status = status;
    this.endpoint = endpoint;
  }
}

export interface TokenInfoData {
  readonly address: string;
  readonly name: string;
  readonly symbol: string;
  readonly decimals: number | null;
  readonly imageUrl: string | null;
  readonly coingeckoCoinId: string | null;
  readonly gtScore: number | null;
  readonly gtScoreDetails: {
    readonly pool: number | null;
    readonly transaction: number | null;
    readonly creation: number | null;
    readonly info: number | null;
    readonly holders: number | null;
  } | null;
  readonly mintAuthorityActive: boolean;
  readonly freezeAuthorityActive: boolean;
  readonly mintAuthorityRaw: string | null;
  readonly freezeAuthorityRaw: string | null;
  readonly holderCount: number | null;
  readonly infoTop10HolderPct: number | null;
}

export interface TokenPoolData {
  readonly address: string;
  readonly name: string;
  readonly dex: string | null;
  readonly baseTokenAddress: string | null;
  readonly quoteTokenAddress: string | null;
  readonly tokenPriceUsd: number | null;
  readonly reserveInUsd: number | null;
  readonly fdvUsd: number | null;
  readonly marketCapUsd: number | null;
  readonly volume24hUsd: number | null;
  readonly poolCreatedAt: string | null;
}

export interface PoolTradesRangeResult {
  readonly trades: readonly RawPoolTrade[];
  readonly truncated: boolean;
}

export interface LiquidityEventItem {
  readonly txHash: string | null;
  readonly blockTimestamp: number | null;
  readonly kind: string;
  readonly amountUsd: number | null;
}

export interface LiquidityEventsResult {
  readonly supported: boolean;
  readonly events: readonly LiquidityEventItem[];
  readonly totalRemovedUsd: number;
  readonly note: string | null;
}

export interface TopHolderItem {
  readonly rank: number;
  readonly address: string;
  readonly label: string | null;
  readonly amount: number | null;
  readonly percentage: number | null;
  readonly valueUsd: number | null;
}

export interface TopHoldersResult {
  readonly holders: readonly TopHolderItem[];
  readonly top10Percentage: number | null;
  readonly lastUpdatedAt: string | null;
}

export function parseTimestampSec(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value > 1e12 ? Math.floor(value / 1000) : Math.floor(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n) && n > 0) {
        return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
      }
    }
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms) && ms > 0) {
      return Math.floor(ms / 1000);
    }
  }
  return null;
}

function parseAuthorityFlag(raw: unknown): { active: boolean; raw: string | null } {
  if (raw === null || raw === undefined) {
    return { active: false, raw: null };
  }
  if (typeof raw === "boolean") {
    return { active: raw, raw: raw ? "yes" : "no" };
  }
  const str = String(raw).trim();
  const lower = str.toLowerCase();
  if (
    lower === "" ||
    lower === "no" ||
    lower === "false" ||
    lower === "null" ||
    lower === "none" ||
    lower === "revoked" ||
    lower === "unknown"
  ) {
    return { active: false, raw: str || null };
  }
  // "yes", "true", or an active authority public key string
  return { active: true, raw: str };
}

function extractTokenPriceAndSide(
  attrs: Record<string, unknown>,
  targetMint: string
): { kind: "buy" | "sell"; priceUsd: number | null } {
  const normalizedTarget = normalizeSolanaMint(targetMint);
  const fromAddr =
    typeof attrs.from_token_address === "string"
      ? normalizeSolanaMint(attrs.from_token_address)
      : null;
  const toAddr =
    typeof attrs.to_token_address === "string"
      ? normalizeSolanaMint(attrs.to_token_address)
      : null;

  const priceFrom = safeFiniteNumber(attrs.price_from_in_usd);
  const priceTo = safeFiniteNumber(attrs.price_to_in_usd);

  if (toAddr && toAddr === normalizedTarget) {
    return { kind: "buy", priceUsd: priceTo };
  }
  if (fromAddr && fromAddr === normalizedTarget) {
    return { kind: "sell", priceUsd: priceFrom };
  }

  const rawKind = String(attrs.kind ?? "").toLowerCase();
  if (rawKind === "buy") {
    return { kind: "buy", priceUsd: priceTo };
  }
  return { kind: "sell", priceUsd: priceFrom };
}

export interface CoinGeckoClientOptions {
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly maxCalls?: number;
  readonly maxRetries?: number;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Typed server-only CoinGecko Pro/Analyst API client with call budget tracking,
 * exponential backoff on 429/5xx, and native SOL normalization.
 */
export class CoinGeckoClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly maxCalls: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;
  private callCount = 0;

  constructor(options: CoinGeckoClientOptions = {}) {
    assertServerOnly();
    const key = options.apiKey ?? process.env.COINGECKO_PRO_API_KEY ?? "";
    if (!key) {
      throw new Error("Missing server environment variable COINGECKO_PRO_API_KEY");
    }
    this.apiKey = key;
    this.baseUrl = options.baseUrl ?? COINGECKO_PRO_BASE_URL;
    this.maxCalls = options.maxCalls ?? MAX_AUDIT_COINGECKO_CALLS;
    this.maxRetries = options.maxRetries ?? 2;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  get callsUsed(): number {
    return this.callCount;
  }

  get callsRemaining(): number {
    return Math.max(0, this.maxCalls - this.callCount);
  }

  private async requestJson<T>(
    endpointPath: string,
    opts: { allow400?: boolean; allow404?: boolean } = {}
  ): Promise<{ status: number; data: T | null }> {
    if (this.callCount >= this.maxCalls) {
      throw new CoinGeckoApiError(
        429,
        endpointPath,
        `Internal CoinGecko call budget exceeded (${this.maxCalls} calls max)`
      );
    }

    this.callCount += 1;
    const url = `${this.baseUrl}${endpointPath}`;

    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        const res = await this.fetchImpl(url, {
          method: "GET",
          headers: {
            "x-cg-pro-api-key": this.apiKey,
            accept: "application/json",
          },
          cache: "no-store",
        });

        if (res.ok) {
          const json = (await res.json()) as T;
          return { status: res.status, data: json };
        }

        if ((res.status === 400 && opts.allow400) || (res.status === 404 && opts.allow404)) {
          return { status: res.status, data: null };
        }

        const retryable = res.status === 429 || res.status >= 500;
        if (retryable && attempt < this.maxRetries) {
          const retryAfter = Number(res.headers.get("retry-after"));
          const backoffMs =
            Number.isFinite(retryAfter) && retryAfter > 0
              ? Math.min(retryAfter * 1000, 3000)
              : 250 * 2 ** attempt;
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }

        let errMsg = res.statusText;
        try {
          const body = (await res.json()) as { status?: { error_message?: string }; error?: string };
          errMsg = body?.status?.error_message ?? body?.error ?? errMsg;
        } catch {
          // ignore body parse failure
        }

        throw new CoinGeckoApiError(res.status, endpointPath, errMsg);
      } catch (err) {
        if (err instanceof CoinGeckoApiError) {
          throw err;
        }
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt < this.maxRetries) {
          await new Promise((r) => setTimeout(r, 250 * 2 ** attempt));
          continue;
        }
      }
    }

    throw lastError ?? new CoinGeckoApiError(502, endpointPath, "Upstream request failed");
  }

  async getTokenInfo(mint: string): Promise<TokenInfoData | null> {
    const normalized = normalizeSolanaMint(mint);
    const { data } = await this.requestJson<{
      data?: { attributes?: Record<string, unknown> };
    }>(`/onchain/networks/solana/tokens/${normalized}/info`, { allow404: true });

    const attrs = data?.data?.attributes;
    if (!attrs) return null;

    const mintAuth = parseAuthorityFlag(attrs.mint_authority);
    const freezeAuth = parseAuthorityFlag(attrs.freeze_authority);
    const gtDetails = attrs.gt_score_details as Record<string, unknown> | undefined;
    const holders = attrs.holders as
      | { count?: unknown; distribution_percentage?: { top_10?: unknown } }
      | undefined;

    return {
      address: normalized,
      name: typeof attrs.name === "string" ? attrs.name : normalized.slice(0, 8),
      symbol: typeof attrs.symbol === "string" ? attrs.symbol.replace(/^\$/, "") : "TOKEN",
      decimals: safeFiniteNumber(attrs.decimals),
      imageUrl: typeof attrs.image_url === "string" ? attrs.image_url : null,
      coingeckoCoinId:
        typeof attrs.coingecko_coin_id === "string" ? attrs.coingecko_coin_id : null,
      gtScore: safeFiniteNumber(attrs.gt_score),
      gtScoreDetails: gtDetails
        ? {
            pool: safeFiniteNumber(gtDetails.pool),
            transaction: safeFiniteNumber(gtDetails.transaction),
            creation: safeFiniteNumber(gtDetails.creation),
            info: safeFiniteNumber(gtDetails.info),
            holders: safeFiniteNumber(gtDetails.holders),
          }
        : null,
      mintAuthorityActive: mintAuth.active,
      freezeAuthorityActive: freezeAuth.active,
      mintAuthorityRaw: mintAuth.raw,
      freezeAuthorityRaw: freezeAuth.raw,
      holderCount: safeFiniteNumber(holders?.count),
      infoTop10HolderPct: safeFiniteNumber(holders?.distribution_percentage?.top_10),
    };
  }

  async getTokenPools(mint: string, page = 1): Promise<readonly TokenPoolData[]> {
    const normalized = normalizeSolanaMint(mint);
    const { data } = await this.requestJson<{
      data?: Array<{
        id?: string;
        attributes?: Record<string, unknown>;
        relationships?: Record<string, { data?: { id?: string } }>;
      }>;
    }>(`/onchain/networks/solana/tokens/${normalized}/pools?page=${page}`, {
      allow404: true,
    });

    const items = data?.data ?? [];
    return items
      .map((item): TokenPoolData | null => {
        const attrs = item.attributes ?? {};
        const addr =
          typeof attrs.address === "string"
            ? attrs.address
            : typeof item.id === "string"
              ? item.id.replace(/^solana_/, "")
              : null;
        if (!addr) return null;

        const volObj = attrs.volume_usd as Record<string, unknown> | undefined;
        const baseRel = item.relationships?.base_token?.data?.id?.replace(/^solana_/, "") ?? null;
        const quoteRel = item.relationships?.quote_token?.data?.id?.replace(/^solana_/, "") ?? null;
        const dexRel = item.relationships?.dex?.data?.id ?? null;

        return {
          address: addr,
          name: typeof attrs.name === "string" ? attrs.name : addr.slice(0, 8),
          dex: dexRel,
          baseTokenAddress: baseRel ? normalizeSolanaMint(baseRel) : null,
          quoteTokenAddress: quoteRel ? normalizeSolanaMint(quoteRel) : null,
          tokenPriceUsd:
            safeFiniteNumber(attrs.token_price_usd) ??
            safeFiniteNumber(attrs.base_token_price_usd),
          reserveInUsd: safeFiniteNumber(attrs.reserve_in_usd),
          fdvUsd: safeFiniteNumber(attrs.fdv_usd),
          marketCapUsd: safeFiniteNumber(attrs.market_cap_usd),
          volume24hUsd: safeFiniteNumber(volObj?.h24),
          poolCreatedAt:
            typeof attrs.pool_created_at === "string" ? attrs.pool_created_at : null,
        };
      })
      .filter((x): x is TokenPoolData => x !== null);
  }

  async getTopTraders(mint: string, traders = 20): Promise<readonly RawTopTrader[]> {
    const normalized = normalizeSolanaMint(mint);
    const clamped = Math.max(1, Math.min(50, Math.floor(traders)));
    const { data } = await this.requestJson<{
      data?: { attributes?: { traders?: Array<Record<string, unknown>> } };
    }>(`/onchain/networks/solana/tokens/${normalized}/top_traders?traders=${clamped}`, {
      allow400: true,
      allow404: true,
    });

    const list = data?.data?.attributes?.traders ?? [];
    return list
      .map((item): RawTopTrader | null => {
        const addr = typeof item.address === "string" ? item.address : null;
        if (!addr) return null;
        return {
          address: addr,
          totalBuyCount: safeFiniteNumber(item.total_buy_count) ?? 0,
          totalSellCount: safeFiniteNumber(item.total_sell_count) ?? 0,
          realizedPnlUsd: safeFiniteNumber(item.realized_pnl_usd),
          unrealizedPnlUsd: safeFiniteNumber(item.unrealized_pnl_usd),
          totalVolumeUsd: safeFiniteNumber(item.total_buy_usd),
        };
      })
      .filter((x): x is RawTopTrader => x !== null);
  }

  async getWalletTrades(
    walletAddress: string,
    mint: string,
    fromSec: number,
    toSec: number,
    perPage = 100
  ): Promise<readonly RawWalletTrade[]> {
    const normalized = normalizeSolanaMint(mint);
    const qs = new URLSearchParams({
      token: normalized,
      from: String(Math.floor(fromSec)),
      to: String(Math.floor(toSec)),
      per_page: String(Math.max(1, Math.min(100, perPage))),
    });
    const { data } = await this.requestJson<{
      data?: Array<{ attributes?: Record<string, unknown> }>;
    }>(`/onchain/networks/solana/wallets/${walletAddress}/trades?${qs.toString()}`, {
      allow404: true,
    });

    const rows = data?.data ?? [];
    const trades: RawWalletTrade[] = [];
    for (const row of rows) {
      const attrs = row.attributes;
      if (!attrs) continue;

      const ts = parseTimestampSec(attrs.block_timestamp);
      const txHash = typeof attrs.tx_hash === "string" ? attrs.tx_hash : "";
      const poolAddress =
        typeof attrs.pool_address === "string" ? attrs.pool_address : "";
      const { kind, priceUsd } = extractTokenPriceAndSide(attrs, normalized);
      const volumeUsd = safeFiniteNumber(attrs.volume_in_usd) ?? 0;

      if (ts === null) continue;
      trades.push({
        walletAddress,
        txHash,
        blockTimestamp: ts,
        kind,
        poolAddress,
        priceUsd: priceUsd ?? 0,
        volumeUsd,
        isAnomalous: Boolean(attrs.is_anomalous),
      });
    }
    return trades;
  }

  async getPoolRecentLargeTrades(
    poolAddress: string,
    targetMint: string,
    minVolumeUsd = 500
  ): Promise<readonly RawWalletTrade[]> {
    const normalized = normalizeSolanaMint(targetMint);
    const qs = new URLSearchParams({
      trade_volume_in_usd_greater_than: String(Math.max(0, Math.floor(minVolumeUsd))),
    });
    const { data } = await this.requestJson<{
      data?: Array<{ attributes?: Record<string, unknown> }>;
    }>(`/onchain/networks/solana/pools/${poolAddress}/trades?${qs.toString()}`, {
      allow404: true,
    });

    const rows = data?.data ?? [];
    const trades: RawWalletTrade[] = [];
    for (const row of rows) {
      const attrs = row.attributes;
      if (!attrs) continue;
      const ts = parseTimestampSec(attrs.block_timestamp);
      const txHash = typeof attrs.tx_hash === "string" ? attrs.tx_hash : "";
      const wallet =
        typeof attrs.tx_from_address === "string" ? attrs.tx_from_address : "";
      const { kind, priceUsd } = extractTokenPriceAndSide(attrs, normalized);
      const volumeUsd = safeFiniteNumber(attrs.volume_in_usd) ?? 0;
      if (ts === null || !txHash || !wallet) continue;

      trades.push({
        walletAddress: wallet,
        txHash,
        blockTimestamp: ts,
        kind,
        poolAddress,
        priceUsd: priceUsd ?? 0,
        volumeUsd,
        isAnomalous: Boolean(attrs.is_anomalous),
      });
    }
    return trades;
  }

  async getPoolTradesRange(
    poolAddress: string,
    targetMint: string,
    fromSec: number,
    toSec: number,
    perPage = 300
  ): Promise<PoolTradesRangeResult> {
    const clampedPerPage = Math.max(1, Math.min(300, perPage));
    const qs = new URLSearchParams({
      from: String(Math.floor(fromSec)),
      to: String(Math.floor(toSec)),
      per_page: String(clampedPerPage),
    });

    const { data } = await this.requestJson<{
      data?: Array<{ attributes?: Record<string, unknown> }>;
      meta?: { next_cursor?: string | null };
    }>(`/onchain/networks/solana/pools/${poolAddress}/trades/range?${qs.toString()}`, {
      allow404: true,
    });

    const rows = data?.data ?? [];
    const truncated =
      rows.length >= clampedPerPage || Boolean(data?.meta?.next_cursor);

    const trades: RawPoolTrade[] = [];
    for (const row of rows) {
      const attrs = row.attributes;
      if (!attrs) continue;
      const ts = parseTimestampSec(attrs.block_timestamp);
      const txHash = typeof attrs.tx_hash === "string" ? attrs.tx_hash : "";
      const { kind, priceUsd } = extractTokenPriceAndSide(attrs, targetMint);
      if (ts === null || !txHash || priceUsd === null || priceUsd <= 0) continue;

      trades.push({
        txHash,
        blockTimestamp: ts,
        priceUsd,
        isAnomalous: Boolean(attrs.is_anomalous),
        kind,
      });
    }

    return { trades, truncated };
  }

  async getPoolOhlcvMinute(
    poolAddress: string,
    options: { limit?: number; beforeTimestamp?: number; token?: "base" | "quote" } = {}
  ): Promise<readonly OhlcvCandle[]> {
    const qs = new URLSearchParams({
      aggregate: "1",
      limit: String(Math.max(1, Math.min(1000, options.limit ?? 1000))),
    });
    if (options.beforeTimestamp !== undefined) {
      qs.set("before_timestamp", String(Math.floor(options.beforeTimestamp)));
    }
    if (options.token) {
      qs.set("token", options.token);
    }

    const { data } = await this.requestJson<{
      data?: { attributes?: { ohlcv_list?: Array<unknown[]> } };
    }>(`/onchain/networks/solana/pools/${poolAddress}/ohlcv/minute?${qs.toString()}`, {
      allow404: true,
    });

    const list = data?.data?.attributes?.ohlcv_list ?? [];
    const candles: OhlcvCandle[] = [];
    for (const entry of list) {
      if (!Array.isArray(entry) || entry.length < 6) continue;
      const ts = parseTimestampSec(entry[0]);
      const open = safeFiniteNumber(entry[1]);
      const high = safeFiniteNumber(entry[2]);
      const low = safeFiniteNumber(entry[3]);
      const close = safeFiniteNumber(entry[4]);
      const volume = safeFiniteNumber(entry[5]) ?? 0;

      if (
        ts === null ||
        open === null ||
        high === null ||
        low === null ||
        close === null ||
        close <= 0
      ) {
        continue;
      }

      candles.push({ timestamp: ts, open, high, low, close, volume });
    }

    candles.sort((a, b) => a.timestamp - b.timestamp);
    return candles;
  }

  async getPoolLiquidityEvents(poolAddress: string): Promise<LiquidityEventsResult> {
    const { status, data } = await this.requestJson<{
      data?: Array<{ attributes?: Record<string, unknown> }>;
    }>(`/onchain/networks/solana/pools/${poolAddress}/liquidity_events`, {
      allow400: true,
      allow404: true,
    });

    if (status === 400 || status === 404 || !data) {
      return {
        supported: false,
        events: [],
        totalRemovedUsd: 0,
        note: "Liquidity events are not tracked by CoinGecko for this Solana pool/DEX.",
      };
    }

    const rows = data.data ?? [];
    const events: LiquidityEventItem[] = [];
    let totalRemovedUsd = 0;

    for (const row of rows) {
      const attrs = row.attributes;
      if (!attrs) continue;
      const kind = String(attrs.kind ?? attrs.event_type ?? "unknown").toLowerCase();
      const amountUsd =
        safeFiniteNumber(attrs.amount_in_usd) ??
        safeFiniteNumber(attrs.volume_in_usd);
      if (kind.includes("remove") || kind.includes("withdraw") || kind.includes("burn")) {
        if (amountUsd !== null && amountUsd > 0) {
          totalRemovedUsd += amountUsd;
        }
      }
      events.push({
        txHash: typeof attrs.tx_hash === "string" ? attrs.tx_hash : null,
        blockTimestamp: parseTimestampSec(attrs.block_timestamp),
        kind,
        amountUsd,
      });
    }

    return {
      supported: true,
      events,
      totalRemovedUsd,
      note: null,
    };
  }

  async getTopHolders(mint: string): Promise<TopHoldersResult> {
    const normalized = normalizeSolanaMint(mint);
    const { data } = await this.requestJson<{
      data?: {
        attributes?: {
          last_updated_at?: string;
          holders?: Array<Record<string, unknown>>;
        };
      };
    }>(`/onchain/networks/solana/tokens/${normalized}/top_holders`, {
      allow400: true,
      allow404: true,
    });

    const attrs = data?.data?.attributes;
    const rawHolders = attrs?.holders ?? [];

    const holders: TopHolderItem[] = [];
    let top10Sum = 0;
    let countedTop10 = 0;

    for (let i = 0; i < rawHolders.length; i += 1) {
      const h = rawHolders[i]!;
      const address = typeof h.address === "string" ? h.address : "";
      if (!address) continue;
      const rank = safeFiniteNumber(h.rank) ?? i + 1;
      const pct = safeFiniteNumber(h.percentage);
      if (rank <= 10 && pct !== null) {
        top10Sum += pct;
        countedTop10 += 1;
      }
      holders.push({
        rank,
        address,
        label: typeof h.label === "string" && h.label.trim() ? h.label.trim() : null,
        amount: safeFiniteNumber(h.amount),
        percentage: pct,
        valueUsd: safeFiniteNumber(h.value),
      });
    }

    return {
      holders,
      top10Percentage: countedTop10 > 0 ? top10Sum : null,
      lastUpdatedAt:
        typeof attrs?.last_updated_at === "string" ? attrs.last_updated_at : null,
    };
  }
}
