import {
  DELAY_BUCKETS_SEC,
  HOLD_HORIZONS,
  HORIZON_SECONDS,
  type DelaySec,
  type HoldHorizon,
} from "../presets";
import {
  assertFiniteNumber,
  assertPositiveFiniteNumber,
  safeFiniteNumber,
  type FillSource,
  type HorizonOutcomeStatus,
  type TraderActivityStatus,
} from "./guards";

export const MEV_BOT_BUY_COUNT_THRESHOLD = 300;
export const MAX_NON_BOT_TRADERS = 5;
export const MAX_QUALIFYING_BUYS = 6;
export const MAX_BUYS_PER_TRADER = 2;
export const MIN_BUY_VOLUME_USD = 100;
export const LOOKBACK_WINDOW_SEC = 30 * 24 * 60 * 60;
export const RANGE_WINDOW_OVERFLOW_LIMIT = 300;
export const MIN_SAMPLE_SIZE_FOR_CONFIDENCE = 3;
export const NO_ENTRIES_30D_LABEL = "No entries in last 30d" as const;
export const OHLCV_FALLBACK_BADGE = "1m OHLCV fallback" as const;

export interface RawTopTrader {
  readonly address: string;
  readonly totalBuyCount: number;
  readonly totalSellCount?: number;
  readonly realizedPnlUsd?: number | null;
  readonly unrealizedPnlUsd?: number | null;
  readonly totalVolumeUsd?: number | null;
}

export interface ClassifiedTrader {
  readonly address: string;
  readonly totalBuyCount: number;
  readonly realizedPnlUsd: number | null;
  readonly unrealizedPnlUsd: number | null;
  readonly status: TraderActivityStatus;
  readonly label: string;
}

export interface RawWalletTrade {
  readonly walletAddress: string;
  readonly txHash: string;
  readonly blockTimestamp: number; // Unix seconds
  readonly kind: "buy" | "sell" | string;
  readonly poolAddress: string;
  readonly priceUsd: number;
  readonly volumeUsd: number;
  readonly isAnomalous: boolean;
}

export interface QualifyingBuyEvent {
  readonly eventId: string;
  readonly walletAddress: string;
  readonly txHash: string;
  readonly blockTimestamp: number; // Unix seconds (T)
  readonly poolAddress: string;
  readonly anchorPriceUsd: number;
  readonly volumeUsd: number;
}

export interface RawPoolTrade {
  readonly txHash: string;
  readonly blockTimestamp: number; // Unix seconds
  readonly priceUsd: number;
  readonly isAnomalous?: boolean;
  readonly kind?: string;
}

export interface OhlcvCandle {
  readonly timestamp: number; // Unix seconds (minute start)
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
}

export interface EventReplayInput {
  readonly event: QualifyingBuyEvent;
  /** Pool trades from /pools/{pool}/trades/range?from=T&to=T+75&per_page=300 */
  readonly rangeTrades: readonly RawPoolTrade[];
  /** True when CoinGecko range query returned per_page limit (potential truncation/overflow) */
  readonly rangeTruncated?: boolean;
  /** 1m OHLCV candles covering T through T + 4h + 10m (recent or targeted window) */
  readonly ohlcvCandles: readonly OhlcvCandle[];
}

export interface DelayFillCitation {
  readonly delaySec: DelaySec;
  readonly targetTimestamp: number; // T + d
  readonly priceUsd: number | null;
  readonly blockTimestamp: number | null;
  readonly txHash: string | null;
  readonly source: FillSource | null;
  readonly fallbackBadge: typeof OHLCV_FALLBACK_BADGE | null;
  readonly fallbackReason: string | null;
}

export interface EventHorizonReplay {
  readonly event: QualifyingBuyEvent;
  readonly horizon: HoldHorizon;
  readonly exitTargetTimestamp: number; // T + H
  readonly horizonStatus: HorizonOutcomeStatus;
  readonly horizonLabel: string;
  readonly exitPriceUsd: number | null;
  readonly exitCandleTimestamp: number | null;
  readonly fills: Readonly<Record<DelaySec, DelayFillCitation>>;
  readonly returnsByDelay: Readonly<Record<DelaySec, number | null>>;
}

export interface DelayBucketStats {
  readonly delaySec: DelaySec;
  readonly medianReturn: number | null;
  readonly winRate: number | null;
  readonly sampleSize: number;
  readonly lowSample: boolean;
  readonly tickFillCount: number;
  readonly fallbackFillCount: number;
  readonly openEventCount: number;
}

export interface DecayCurveResult {
  readonly horizon: HoldHorizon;
  readonly buckets: readonly DelayBucketStats[];
  readonly events: readonly EventHorizonReplay[];
  readonly totalQualifyingEvents: number;
  readonly realizedEventCount: number;
  readonly openEventCount: number;
  readonly fallbackFillCount: number;
  readonly lowSample: boolean;
}

export interface BuySelectionOptions {
  readonly maxTraders?: number;
  readonly maxBuysPerTrader?: number;
  readonly maxEvents?: number;
  readonly minVolumeUsd?: number;
  readonly lookbackWindowSec?: number;
}

export interface TraderClassificationResult {
  readonly eligibleTraders: readonly ClassifiedTrader[];
  readonly excludedBots: readonly ClassifiedTrader[];
  readonly excludedBotCount: number;
}

/**
 * Step 1: MEV/Bot Exclusion.
 * Tags and excludes wallets with total_buy_count > 300.
 */
export function classifyTopTraders(
  traders: readonly RawTopTrader[],
  maxNonBotTraders = MAX_NON_BOT_TRADERS
): TraderClassificationResult {
  const eligibleTraders: ClassifiedTrader[] = [];
  const excludedBots: ClassifiedTrader[] = [];

  for (const trader of traders) {
    const buyCount =
      trader.totalBuyCount === Number.POSITIVE_INFINITY
        ? Number.MAX_SAFE_INTEGER
        : (safeFiniteNumber(trader.totalBuyCount) ?? 0);
    const realizedPnlUsd = safeFiniteNumber(trader.realizedPnlUsd);
    const unrealizedPnlUsd = safeFiniteNumber(trader.unrealizedPnlUsd);

    if (buyCount > MEV_BOT_BUY_COUNT_THRESHOLD) {
      excludedBots.push({
        address: trader.address,
        totalBuyCount: buyCount,
        realizedPnlUsd,
        unrealizedPnlUsd,
        status: "excluded_mev_bot",
        label: `Excluded MEV/MM bot (${Math.round(buyCount)} buys > ${MEV_BOT_BUY_COUNT_THRESHOLD})`,
      });
    } else if (eligibleTraders.length < maxNonBotTraders) {
      eligibleTraders.push({
        address: trader.address,
        totalBuyCount: buyCount,
        realizedPnlUsd,
        unrealizedPnlUsd,
        status: "active",
        label: "Active trader",
      });
    }
  }

  return {
    eligibleTraders,
    excludedBots,
    excludedBotCount: excludedBots.length,
  };
}

export interface BuySelectionResult {
  readonly events: readonly QualifyingBuyEvent[];
  readonly traderStatuses: readonly ClassifiedTrader[];
  readonly excludedAnomalousCount: number;
  readonly inactiveTraderCount: number;
}

/**
 * Step 2: Event-Study Buy Anchoring.
 * Selects clean 30-day buy events (kind === "buy", volume >= $100, !isAnomalous, price > 0),
 * up to 2 per trader, deduplicated by (pool_address, T), capped at 6 most recent.
 * Inactive traders (>30d with 0 qualifying buys) are explicitly labeled "No entries in last 30d".
 */
export function selectQualifyingBuyEvents(
  eligibleTraders: readonly ClassifiedTrader[],
  tradesByWallet: ReadonlyMap<string, readonly RawWalletTrade[]>,
  nowSec: number,
  options: BuySelectionOptions = {}
): BuySelectionResult {
  const safeNow = assertPositiveFiniteNumber(nowSec, "nowSec");
  const maxTraders = options.maxTraders ?? MAX_NON_BOT_TRADERS;
  const maxBuysPerTrader = options.maxBuysPerTrader ?? MAX_BUYS_PER_TRADER;
  const maxEvents = options.maxEvents ?? MAX_QUALIFYING_BUYS;
  const minVolumeUsd = options.minVolumeUsd ?? MIN_BUY_VOLUME_USD;
  const lookbackSec = options.lookbackWindowSec ?? LOOKBACK_WINDOW_SEC;
  const minTimestamp = safeNow - lookbackSec;

  const selectedTraders = eligibleTraders.slice(0, maxTraders);
  const traderStatuses: ClassifiedTrader[] = [];
  const candidateEvents: QualifyingBuyEvent[] = [];

  let excludedAnomalousCount = 0;
  let inactiveTraderCount = 0;

  for (const trader of selectedTraders) {
    const rawTrades = tradesByWallet.get(trader.address) ?? [];
    const traderQualifying: QualifyingBuyEvent[] = [];

    for (const trade of rawTrades) {
      const ts = safeFiniteNumber(trade.blockTimestamp);
      if (ts === null || ts < minTimestamp || ts > safeNow) {
        continue;
      }

      const price = safeFiniteNumber(trade.priceUsd);
      const volume = safeFiniteNumber(trade.volumeUsd);

      if (trade.isAnomalous || price === null || price <= 0) {
        excludedAnomalousCount += 1;
        continue;
      }

      if (trade.kind !== "buy") {
        continue;
      }

      if (volume === null || volume < minVolumeUsd) {
        continue;
      }

      if (!trade.txHash || !trade.poolAddress) {
        excludedAnomalousCount += 1;
        continue;
      }

      traderQualifying.push({
        eventId: `${trade.poolAddress}:${Math.floor(ts)}:${trade.txHash.slice(0, 12)}`,
        walletAddress: trader.address,
        txHash: trade.txHash,
        blockTimestamp: Math.floor(ts),
        poolAddress: trade.poolAddress,
        anchorPriceUsd: assertPositiveFiniteNumber(price, "anchorPriceUsd"),
        volumeUsd: assertPositiveFiniteNumber(volume, "volumeUsd"),
      });
    }

    if (traderQualifying.length === 0) {
      inactiveTraderCount += 1;
      traderStatuses.push({
        ...trader,
        status: "no_entries_30d",
        label: NO_ENTRIES_30D_LABEL,
      });
      continue;
    }

    traderStatuses.push({
      ...trader,
      status: "active",
      label: `${traderQualifying.length} qualifying buy${traderQualifying.length === 1 ? "" : "s"} (30d)`,
    });

    // Most recent first per trader, up to maxBuysPerTrader
    traderQualifying.sort((a, b) => b.blockTimestamp - a.blockTimestamp);
    for (let i = 0; i < Math.min(traderQualifying.length, maxBuysPerTrader); i += 1) {
      const item = traderQualifying[i];
      if (item) {
        candidateEvents.push(item);
      }
    }
  }

  // Most recent across all traders, deduplicated by (pool_address, T)
  candidateEvents.sort((a, b) => b.blockTimestamp - a.blockTimestamp);

  const seenPoolTimestamp = new Set<string>();
  const dedupedEvents: QualifyingBuyEvent[] = [];

  for (const evt of candidateEvents) {
    const key = `${evt.poolAddress}:${evt.blockTimestamp}`;
    if (seenPoolTimestamp.has(key)) {
      continue;
    }
    seenPoolTimestamp.add(key);
    dedupedEvents.push(evt);
    if (dedupedEvents.length >= maxEvents) {
      break;
    }
  }

  return {
    events: dedupedEvents,
    traderStatuses,
    excludedAnomalousCount,
    inactiveTraderCount,
  };
}

const sortedOhlcvCache = new WeakMap<
  readonly OhlcvCandle[],
  readonly OhlcvCandle[]
>();

/**
 * Ensures OHLCV candles are sorted ascending by timestamp with strictly valid finite close > 0.
 * Uses a WeakMap cache by array identity so shared OHLCV windows across events/horizons are O(1).
 */
export function prepareSortedOhlcv(candles: readonly OhlcvCandle[]): readonly OhlcvCandle[] {
  const cached = sortedOhlcvCache.get(candles);
  if (cached) {
    return cached;
  }

  if (candles.length <= 1) {
    let result = candles;
    if (candles.length === 1) {
      const c = candles[0];
      if (!c || !Number.isFinite(c.timestamp) || !Number.isFinite(c.close) || c.close <= 0) {
        result = [];
      }
    }
    sortedOhlcvCache.set(candles, result);
    return result;
  }

  let isSortedAndClean = true;
  let prevTs = -Infinity;
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    if (!c || !Number.isFinite(c.timestamp) || !Number.isFinite(c.close) || c.close <= 0) {
      isSortedAndClean = false;
      break;
    }
    if (c.timestamp < prevTs) {
      isSortedAndClean = false;
      break;
    }
    prevTs = c.timestamp;
  }

  const result = isSortedAndClean
    ? candles
    : candles
        .filter((c) => Number.isFinite(c.timestamp) && Number.isFinite(c.close) && c.close > 0)
        .slice()
        .sort((a, b) => a.timestamp - b.timestamp);

  sortedOhlcvCache.set(candles, result);
  return result;
}

/**
 * O(log M) binary search lookup for the 1m OHLCV close price at targetTimestampSec.
 * Prefers the latest candle with candle.timestamp <= targetTimestampSec (the active minute bar or
 * latest prior traded minute within maxLookbackSec); falls back to the nearest subsequent bar within
 * maxForwardToleranceSec if the candle series starts slightly after targetTimestampSec.
 */
export function findOhlcvCloseAt(
  sortedCandles: readonly OhlcvCandle[],
  targetTimestampSec: number,
  maxLookbackSec = 3600,
  maxForwardToleranceSec = 60,
  minCandleTimestampSec?: number
): { priceUsd: number; candleTimestamp: number } | null {
  const len = sortedCandles.length;
  if (len === 0) {
    return null;
  }

  const target = assertPositiveFiniteNumber(targetTimestampSec, "targetTimestampSec");

  // Binary search for largest index with timestamp <= target
  let lo = 0;
  let hi = len - 1;
  let bestIdx = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const candle = sortedCandles[mid];
    if (!candle) {
      break;
    }
    if (candle.timestamp <= target) {
      bestIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (bestIdx !== -1) {
    const candidate = sortedCandles[bestIdx];
    if (
      candidate &&
      target - candidate.timestamp <= maxLookbackSec &&
      (minCandleTimestampSec === undefined || candidate.timestamp >= minCandleTimestampSec)
    ) {
      // CoinGecko 1m OHLCV timestamp is candle OPEN time [C, C+60).
      // When target falls inside an unclosed minute bar, NEVER fall back to future candle.close.
      if (target < candidate.timestamp + 60) {
        if (Number.isFinite(candidate.open) && candidate.open > 0) {
          return {
            priceUsd: assertPositiveFiniteNumber(candidate.open, "ohlcv.open"),
            candleTimestamp: candidate.timestamp,
          };
        }
        return null;
      }
      return {
        priceUsd: assertPositiveFiniteNumber(candidate.close, "ohlcv.close"),
        candleTimestamp: candidate.timestamp,
      };
    }
  }

  // Check nearest candle just after target within narrow tolerance (e.g. minute alignment).
  // Use nextCandle.open ONLY (never nextCandle.close, which leaks up to +60s of future price).
  const nextIdx = bestIdx + 1;
  if (nextIdx < len) {
    const nextCandle = sortedCandles[nextIdx];
    if (
      nextCandle &&
      nextCandle.timestamp - target <= maxForwardToleranceSec &&
      (minCandleTimestampSec === undefined || nextCandle.timestamp >= minCandleTimestampSec) &&
      Number.isFinite(nextCandle.open) &&
      nextCandle.open > 0
    ) {
      return {
        priceUsd: assertPositiveFiniteNumber(nextCandle.open, "ohlcv.open"),
        candleTimestamp: nextCandle.timestamp,
      };
    }
  }

  return null;
}

/**
 * Prepares clean pool trades sorted ascending by blockTimestamp for O(log K) delay lookup.
 */
function prepareCleanRangeTrades(trades: readonly RawPoolTrade[]): readonly RawPoolTrade[] {
  const clean: RawPoolTrade[] = [];
  let sorted = true;
  let prevTs = -Infinity;

  for (let i = 0; i < trades.length; i += 1) {
    const t = trades[i];
    if (!t) continue;
    if (t.isAnomalous) continue;
    if (!t.txHash) continue;
    if (!Number.isFinite(t.blockTimestamp) || t.blockTimestamp <= 0) continue;
    if (!Number.isFinite(t.priceUsd) || t.priceUsd <= 0) continue;

    if (t.blockTimestamp < prevTs) {
      sorted = false;
    }
    prevTs = t.blockTimestamp;
    clean.push(t);
  }

  if (!sorted) {
    clean.sort((a, b) => a.blockTimestamp - b.blockTimestamp);
  }
  return clean;
}

/**
 * O(log K) binary search for the first clean swap with blockTimestamp >= targetTs.
 */
function findFirstTradeAtOrAfter(
  sortedCleanTrades: readonly RawPoolTrade[],
  targetTs: number
): RawPoolTrade | null {
  let lo = 0;
  let hi = sortedCleanTrades.length - 1;
  let resultIdx = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const trade = sortedCleanTrades[mid];
    if (!trade) break;
    if (trade.blockTimestamp >= targetTs) {
      resultIdx = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  return resultIdx === -1 ? null : (sortedCleanTrades[resultIdx] ?? null);
}

/**
 * Deterministic median over finite numbers. Returns null for empty arrays.
 */
export function computeMedian(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }

  const copy = new Array<number>(values.length);
  for (let i = 0; i < values.length; i += 1) {
    copy[i] = assertFiniteNumber(values[i], `values[${i}]`);
  }
  copy.sort((a, b) => a - b);

  const mid = copy.length >>> 1;
  if (copy.length % 2 === 1) {
    return assertFiniteNumber(copy[mid], "median");
  }
  const left = copy[mid - 1]!;
  const right = copy[mid]!;
  const midVal =
    (left < 0) !== (right < 0)
      ? left / 2 + right / 2
      : left + (right - left) / 2;
  return assertFiniteNumber(midVal, "median");
}

/**
 * Deterministic win rate (fraction of strictly positive returns). Returns null for empty arrays.
 */
export function computeWinRate(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  let wins = 0;
  for (let i = 0; i < values.length; i += 1) {
    const v = assertFiniteNumber(values[i], `values[${i}]`);
    if (v > 0) {
      wins += 1;
    }
  }
  return assertFiniteNumber(wins / values.length, "winRate");
}

/**
 * Resolves all 5 execution-delay fills (+0s, +5s, +15s, +60s, +5m) for a single buy event.
 */
export function replayEventFills(
  input: EventReplayInput,
  preSortedCandles?: readonly OhlcvCandle[]
): Readonly<Record<DelaySec, DelayFillCitation>> {
  const { event, rangeTrades, rangeTruncated } = input;
  const T = assertPositiveFiniteNumber(event.blockTimestamp, "event.blockTimestamp");
  const anchorPrice = assertPositiveFiniteNumber(
    event.anchorPriceUsd,
    "event.anchorPriceUsd"
  );

  const sortedCandles = preSortedCandles ?? prepareSortedOhlcv(input.ohlcvCandles);
  const isOverflow =
    rangeTruncated === true || rangeTrades.length > RANGE_WINDOW_OVERFLOW_LIMIT;
  const cleanRangeTrades = isOverflow ? [] : prepareCleanRangeTrades(rangeTrades);

  const fills = {} as Record<DelaySec, DelayFillCitation>;

  for (let i = 0; i < DELAY_BUCKETS_SEC.length; i += 1) {
    const d = DELAY_BUCKETS_SEC[i]!;
    const targetTs = T + d;

    // +0s uses the trader's own anchor buy fill with exact tx_hash + block_timestamp
    if (d === 0) {
      fills[0] = {
        delaySec: 0,
        targetTimestamp: T,
        priceUsd: anchorPrice,
        blockTimestamp: T,
        txHash: event.txHash,
        source: "tick_trade",
        fallbackBadge: null,
        fallbackReason: null,
      };
      continue;
    }

    // +5m (300s) always uses targeted 1m OHLCV close with explicit fallback badge
    if (d === 300) {
      const buyMinuteTs = Math.floor(T / 60) * 60;
      const ohlcv = findOhlcvCloseAt(sortedCandles, targetTs, 180, 60, buyMinuteTs);
      fills[300] = {
        delaySec: 300,
        targetTimestamp: targetTs,
        priceUsd: ohlcv ? ohlcv.priceUsd : null,
        blockTimestamp: ohlcv ? ohlcv.candleTimestamp : null,
        txHash: null,
        source: ohlcv ? "1m_ohlcv_fallback" : null,
        fallbackBadge: ohlcv ? OHLCV_FALLBACK_BADGE : null,
        fallbackReason: ohlcv
          ? "delay_300s_ohlcv_window"
          : "missing_ohlcv_for_300s",
      };
      continue;
    }

    // +5s, +15s, +60s: prefer tick-level trade from /pools/{pool}/trades/range
    if (!isOverflow && cleanRangeTrades.length > 0) {
      const tick = findFirstTradeAtOrAfter(cleanRangeTrades, targetTs);
      if (tick) {
        fills[d] = {
          delaySec: d,
          targetTimestamp: targetTs,
          priceUsd: assertPositiveFiniteNumber(tick.priceUsd, "tick.priceUsd"),
          blockTimestamp: Math.floor(tick.blockTimestamp),
          txHash: tick.txHash,
          source: "tick_trade",
          fallbackBadge: null,
          fallbackReason: null,
        };
        continue;
      }
    }

    // Fallback to 1m OHLCV when >300 swaps overflow OR 0 clean swaps occur at >= T + d
    const fallbackReason = isOverflow
      ? "range_overflow_gt_300_swaps"
      : cleanRangeTrades.length === 0
        ? "zero_swaps_in_75s_window"
        : "no_tick_after_delay_in_window";
    const buyMinuteTs = Math.floor(T / 60) * 60;
    const ohlcv = findOhlcvCloseAt(sortedCandles, targetTs, 180, 60, buyMinuteTs);
    fills[d] = {
      delaySec: d,
      targetTimestamp: targetTs,
      priceUsd: ohlcv ? ohlcv.priceUsd : null,
      blockTimestamp: ohlcv ? ohlcv.candleTimestamp : null,
      txHash: null,
      source: ohlcv ? "1m_ohlcv_fallback" : null,
      fallbackBadge: ohlcv ? OHLCV_FALLBACK_BADGE : null,
      fallbackReason,
    };
  }

  return fills;
}

/**
 * Step 3 & 4: Computes the deterministic delay-decay curve across all 5 delay buckets
 * for a standardized forward hold horizon H in {15m, 1h, 4h}.
 *
 * - Events with T + H > nowSec are marked "Open" and excluded from realized median (never 0%).
 * - Delayed return: R_i(d, H) = (P_exit(T_i + H) - P_entry(T_i + d)) / P_entry(T_i + d)
 * - Aggregates using Median (outlier-resistant), Win Rate, and sample size n.
 */
export function computeDecayCurve(
  inputs: readonly EventReplayInput[],
  horizon: HoldHorizon,
  nowSec: number
): DecayCurveResult {
  const safeNow = assertPositiveFiniteNumber(nowSec, "nowSec");
  const horizonSec = HORIZON_SECONDS[horizon];

  const returnsByBucket: Record<DelaySec, number[]> = {
    0: [],
    5: [],
    15: [],
    60: [],
    300: [],
  };
  const tickCounts: Record<DelaySec, number> = { 0: 0, 5: 0, 15: 0, 60: 0, 300: 0 };
  const fallbackCounts: Record<DelaySec, number> = { 0: 0, 5: 0, 15: 0, 60: 0, 300: 0 };

  const eventReplays: EventHorizonReplay[] = [];
  let realizedEventCount = 0;
  let openEventCount = 0;
  let totalFallbackFillCount = 0;

  for (let i = 0; i < inputs.length; i += 1) {
    const input = inputs[i]!;
    const sortedCandles = prepareSortedOhlcv(input.ohlcvCandles);
    const fills = replayEventFills(input, sortedCandles);
    const exitTargetTs = input.event.blockTimestamp + horizonSec;

    const returnsByDelay: Record<DelaySec, number | null> = {
      0: null,
      5: null,
      15: null,
      60: null,
      300: null,
    };

    for (let j = 0; j < DELAY_BUCKETS_SEC.length; j += 1) {
      const d = DELAY_BUCKETS_SEC[j]!;
      const fill = fills[d];
      if (fill.source === "tick_trade") {
        tickCounts[d] += 1;
      } else if (fill.source === "1m_ohlcv_fallback") {
        fallbackCounts[d] += 1;
        totalFallbackFillCount += 1;
      }
    }

    // Unelapsed horizon (or in-progress exit 1m bar): mark "Open" and exclude from realized median (never 0%)
    if (exitTargetTs + 60 > safeNow) {
      openEventCount += 1;
      eventReplays.push({
        event: input.event,
        horizon,
        exitTargetTimestamp: exitTargetTs,
        horizonStatus: "open",
        horizonLabel: "Open",
        exitPriceUsd: null,
        exitCandleTimestamp: null,
        fills,
        returnsByDelay,
      });
      continue;
    }

    const minExitCandleTs = Math.floor((input.event.blockTimestamp + 300) / 60) * 60;
    const exitCandle = findOhlcvCloseAt(sortedCandles, exitTargetTs, 600, 60, minExitCandleTs);
    if (!exitCandle) {
      eventReplays.push({
        event: input.event,
        horizon,
        exitTargetTimestamp: exitTargetTs,
        horizonStatus: "missing_exit",
        horizonLabel: "Missing exit candle",
        exitPriceUsd: null,
        exitCandleTimestamp: null,
        fills,
        returnsByDelay,
      });
      continue;
    }

    realizedEventCount += 1;
    const pExit = exitCandle.priceUsd;

    for (let j = 0; j < DELAY_BUCKETS_SEC.length; j += 1) {
      const d = DELAY_BUCKETS_SEC[j]!;
      const fill = fills[d];
      if (fill.priceUsd !== null && fill.priceUsd > 0) {
        const ret = assertFiniteNumber(
          (pExit - fill.priceUsd) / fill.priceUsd,
          `return[d=${d}]`
        );
        returnsByDelay[d] = ret;
        returnsByBucket[d].push(ret);
      }
    }

    eventReplays.push({
      event: input.event,
      horizon,
      exitTargetTimestamp: exitTargetTs,
      horizonStatus: "realized",
      horizonLabel: `Realized (+${horizon})`,
      exitPriceUsd: pExit,
      exitCandleTimestamp: exitCandle.candleTimestamp,
      fills,
      returnsByDelay,
    });
  }

  const buckets: DelayBucketStats[] = DELAY_BUCKETS_SEC.map((d) => {
    const vals = returnsByBucket[d];
    const sampleSize = vals.length;
    return {
      delaySec: d,
      medianReturn: computeMedian(vals),
      winRate: computeWinRate(vals),
      sampleSize,
      lowSample: sampleSize < MIN_SAMPLE_SIZE_FOR_CONFIDENCE,
      tickFillCount: tickCounts[d],
      fallbackFillCount: fallbackCounts[d],
      openEventCount,
    };
  });

  return {
    horizon,
    buckets,
    events: eventReplays,
    totalQualifyingEvents: inputs.length,
    realizedEventCount,
    openEventCount,
    fallbackFillCount: totalFallbackFillCount,
    lowSample: realizedEventCount < MIN_SAMPLE_SIZE_FOR_CONFIDENCE,
  };
}

/**
 * Computes decay curves for all 3 standardized forward hold horizons (15m, 1h, 4h)
 * in a single pass with zero extra upstream calls.
 */
export function computeAllHorizonDecayCurves(
  inputs: readonly EventReplayInput[],
  nowSec: number
): Readonly<Record<HoldHorizon, DecayCurveResult>> {
  const result = {} as Record<HoldHorizon, DecayCurveResult>;
  for (const horizon of HOLD_HORIZONS) {
    result[horizon] = computeDecayCurve(inputs, horizon, nowSec);
  }
  return result;
}
