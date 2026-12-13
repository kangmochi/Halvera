import { describe, expect, it } from "vitest";
import {
  classifyTopTraders,
  computeAllHorizonDecayCurves,
  computeDecayCurve,
  computeMedian,
  computeWinRate,
  findOhlcvCloseAt,
  MEV_BOT_BUY_COUNT_THRESHOLD,
  NO_ENTRIES_30D_LABEL,
  OHLCV_FALLBACK_BADGE,
  replayEventFills,
  selectQualifyingBuyEvents,
  type EventReplayInput,
  type OhlcvCandle,
  type QualifyingBuyEvent,
  type RawPoolTrade,
  type RawTopTrader,
  type RawWalletTrade,
} from "../src/lib/math/decay";
import {
  assertFiniteNumber,
  assertNonNegativeFiniteNumber,
  assertPositiveFiniteNumber,
  evaluateTokenRisk,
  MathInvariantError,
  safeFiniteNumber,
} from "../src/lib/math/guards";
import {
  computeNetEv,
  computeRoundTripCost,
  computeSmax,
  evaluateEdgeGate,
  interpolateRtCostAtSize,
  usdcBaseUnitsToUsd,
  usdToUsdcBaseUnits,
  type QuoteLadderPoint,
} from "../src/lib/math/sizing";
import {
  NATIVE_SOL_RAW_MINT,
  normalizeSolanaMint,
  TOKEN_PRESETS,
  WRAPPED_SOL_MINT,
} from "../src/lib/presets";
import { InFlightCoalescer, TtlCache } from "../src/lib/security/coalesce";
import { SlidingWindowRateLimiter } from "../src/lib/security/rate-limit";
import {
  auditQuerySchema,
  quoteCurveQuerySchema,
  swapExecuteBodySchema,
  swapOrderBodySchema,
} from "../src/lib/security/schemas";
import { CoinGeckoApiError, CoinGeckoClient } from "../src/lib/coingecko";
import {
  auditResponseCache,
  runTokenAudit,
} from "../src/lib/services/audit-service";
import {
  quoteCurveCache,
  runQuoteCurve,
} from "../src/lib/services/quote-service";

const BASE_TS = 1_765_300_000; // Dec 2025/2026 epoch seconds
const NOW_TS = BASE_TS + 20_000;

function makeCandles(
  startSec: number,
  count: number,
  priceAtMinute: (minuteIndex: number) => number
): OhlcvCandle[] {
  const minuteStart = Math.floor(startSec / 60) * 60;
  const candles: OhlcvCandle[] = [];
  for (let i = 0; i < count; i += 1) {
    const p = priceAtMinute(i);
    candles.push({
      timestamp: minuteStart + i * 60,
      open: p,
      high: p * 1.01,
      low: p * 0.99,
      close: p,
      volume: 10_000,
    });
  }
  return candles;
}

describe("guards & presets", () => {
  it("enforces finite number invariants and rejects NaN/Infinity", () => {
    expect(assertFiniteNumber(0)).toBe(0);
    expect(assertFiniteNumber(-42.5)).toBe(-42.5);
    expect(() => assertFiniteNumber(Number.NaN, "x")).toThrow(MathInvariantError);
    expect(() => assertFiniteNumber(Number.POSITIVE_INFINITY, "x")).toThrow(MathInvariantError);
    expect(() => assertFiniteNumber(Number.NEGATIVE_INFINITY, "x")).toThrow(MathInvariantError);
    expect(() => assertPositiveFiniteNumber(0, "p")).toThrow(MathInvariantError);
    expect(() => assertPositiveFiniteNumber(-1, "p")).toThrow(MathInvariantError);
    expect(() => assertNonNegativeFiniteNumber(-0.001, "s")).toThrow(MathInvariantError);

    expect(safeFiniteNumber("123.45")).toBe(123.45);
    expect(safeFiniteNumber("")).toBeNull();
    expect(safeFiniteNumber("NaN")).toBeNull();
    expect(safeFiniteNumber(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it("normalizes native SOL raw mint to Wrapped SOL and verifies presets", () => {
    expect(normalizeSolanaMint(NATIVE_SOL_RAW_MINT)).toBe(WRAPPED_SOL_MINT);
    expect(TOKEN_PRESETS).toHaveLength(4);
    for (const preset of TOKEN_PRESETS) {
      expect(auditQuerySchema.safeParse({ mint: preset.mint }).success).toBe(true);
    }
  });
});

describe("decay engine — Step 1 & 2: MEV bot exclusion, anomalies & buy anchoring", () => {
  it("excludes MEV/MM bots with total_buy_count > 300 and keeps <= 300", () => {
    const rawTraders: RawTopTrader[] = [
      { address: "Bot1111111111111111111111111111111111111111", totalBuyCount: 301, realizedPnlUsd: 90_000 },
      { address: "Bot2222222222222222222222222222222222222222", totalBuyCount: 1450, realizedPnlUsd: 210_000 },
      { address: "Edge300111111111111111111111111111111111111", totalBuyCount: MEV_BOT_BUY_COUNT_THRESHOLD, realizedPnlUsd: 12_000 },
      { address: "Human11111111111111111111111111111111111111", totalBuyCount: 42, realizedPnlUsd: 18_500 },
    ];

    const res = classifyTopTraders(rawTraders);
    expect(res.excludedBotCount).toBe(2);
    expect(res.excludedBots.every((b) => b.status === "excluded_mev_bot")).toBe(true);
    expect(res.eligibleTraders).toHaveLength(2);
    expect(res.eligibleTraders.map((t) => t.address)).toEqual([
      "Edge300111111111111111111111111111111111111",
      "Human11111111111111111111111111111111111111",
    ]);
  });

  it("excludes is_anomalous & price <= 0 trades, labels >30d inactive traders, dedupes and caps at 6", () => {
    const traders = classifyTopTraders([
      { address: "TraderA111111111111111111111111111111111111", totalBuyCount: 15 },
      { address: "TraderB111111111111111111111111111111111111", totalBuyCount: 22 },
      { address: "Inactive11111111111111111111111111111111111", totalBuyCount: 10 },
      { address: "TraderC111111111111111111111111111111111111", totalBuyCount: 8 },
      { address: "TraderD111111111111111111111111111111111111", totalBuyCount: 11 },
    ]).eligibleTraders;

    const tradesByWallet = new Map<string, RawWalletTrade[]>([
      [
        "TraderA111111111111111111111111111111111111",
        [
          // Anomalous trade -> excluded & counted
          {
            walletAddress: "TraderA111111111111111111111111111111111111",
            txHash: "txAnomalous1",
            blockTimestamp: NOW_TS - 1000,
            kind: "buy",
            poolAddress: "Pool1",
            priceUsd: 2.0,
            volumeUsd: 500,
            isAnomalous: true,
          },
          // Zero price -> excluded & counted
          {
            walletAddress: "TraderA111111111111111111111111111111111111",
            txHash: "txZeroPrice",
            blockTimestamp: NOW_TS - 1100,
            kind: "buy",
            poolAddress: "Pool1",
            priceUsd: 0,
            volumeUsd: 500,
            isAnomalous: false,
          },
          // Dust buy < $100 -> ignored
          {
            walletAddress: "TraderA111111111111111111111111111111111111",
            txHash: "txDust",
            blockTimestamp: NOW_TS - 1200,
            kind: "buy",
            poolAddress: "Pool1",
            priceUsd: 1.5,
            volumeUsd: 49,
            isAnomalous: false,
          },
          // Sell -> ignored
          {
            walletAddress: "TraderA111111111111111111111111111111111111",
            txHash: "txSell",
            blockTimestamp: NOW_TS - 1300,
            kind: "sell",
            poolAddress: "Pool1",
            priceUsd: 1.6,
            volumeUsd: 900,
            isAnomalous: false,
          },
          // 3 valid buys -> max 2 per trader kept (most recent)
          {
            walletAddress: "TraderA111111111111111111111111111111111111",
            txHash: "txA_recent1",
            blockTimestamp: NOW_TS - 4000,
            kind: "buy",
            poolAddress: "Pool1",
            priceUsd: 1.0,
            volumeUsd: 1000,
            isAnomalous: false,
          },
          {
            walletAddress: "TraderA111111111111111111111111111111111111",
            txHash: "txA_recent2",
            blockTimestamp: NOW_TS - 5000,
            kind: "buy",
            poolAddress: "Pool1",
            priceUsd: 1.02,
            volumeUsd: 1200,
            isAnomalous: false,
          },
          {
            walletAddress: "TraderA111111111111111111111111111111111111",
            txHash: "txA_older3",
            blockTimestamp: NOW_TS - 9000,
            kind: "buy",
            poolAddress: "Pool1",
            priceUsd: 0.95,
            volumeUsd: 1500,
            isAnomalous: false,
          },
        ],
      ],
      [
        "TraderB111111111111111111111111111111111111",
        [
          // Duplicate (Pool1, NOW_TS - 4000) -> deduped!
          {
            walletAddress: "TraderB111111111111111111111111111111111111",
            txHash: "txB_dup",
            blockTimestamp: NOW_TS - 4000,
            kind: "buy",
            poolAddress: "Pool1",
            priceUsd: 1.0,
            volumeUsd: 500,
            isAnomalous: false,
          },
          {
            walletAddress: "TraderB111111111111111111111111111111111111",
            txHash: "txB_unique",
            blockTimestamp: NOW_TS - 6000,
            kind: "buy",
            poolAddress: "Pool2",
            priceUsd: 1.05,
            volumeUsd: 800,
            isAnomalous: false,
          },
        ],
      ],
      [
        // Only has a buy from 45 days ago -> inactive in last 30d
        "Inactive11111111111111111111111111111111111",
        [
          {
            walletAddress: "Inactive11111111111111111111111111111111111",
            txHash: "txOld45d",
            blockTimestamp: NOW_TS - 45 * 86_400,
            kind: "buy",
            poolAddress: "Pool1",
            priceUsd: 0.8,
            volumeUsd: 2000,
            isAnomalous: false,
          },
        ],
      ],
      [
        "TraderC111111111111111111111111111111111111",
        [
          {
            walletAddress: "TraderC111111111111111111111111111111111111",
            txHash: "txC1",
            blockTimestamp: NOW_TS - 7000,
            kind: "buy",
            poolAddress: "Pool1",
            priceUsd: 1.1,
            volumeUsd: 600,
            isAnomalous: false,
          },
          {
            walletAddress: "TraderC111111111111111111111111111111111111",
            txHash: "txC2",
            blockTimestamp: NOW_TS - 8000,
            kind: "buy",
            poolAddress: "Pool1",
            priceUsd: 1.12,
            volumeUsd: 700,
            isAnomalous: false,
          },
        ],
      ],
      [
        "TraderD111111111111111111111111111111111111",
        [
          {
            walletAddress: "TraderD111111111111111111111111111111111111",
            txHash: "txD1",
            blockTimestamp: NOW_TS - 8500,
            kind: "buy",
            poolAddress: "Pool1",
            priceUsd: 1.15,
            volumeUsd: 900,
            isAnomalous: false,
          },
          {
            walletAddress: "TraderD111111111111111111111111111111111111",
            txHash: "txD2",
            blockTimestamp: NOW_TS - 9500,
            kind: "buy",
            poolAddress: "Pool1",
            priceUsd: 1.18,
            volumeUsd: 900,
            isAnomalous: false,
          },
        ],
      ],
    ]);

    const selection = selectQualifyingBuyEvents(traders, tradesByWallet, NOW_TS);
    expect(selection.excludedAnomalousCount).toBe(2);
    expect(selection.inactiveTraderCount).toBe(1);

    const inactive = selection.traderStatuses.find(
      (t) => t.address === "Inactive11111111111111111111111111111111111"
    );
    expect(inactive?.status).toBe("no_entries_30d");
    expect(inactive?.label).toBe(NO_ENTRIES_30D_LABEL);

    // Total unique candidates across A(2), B(1 after dedup), C(2), D(2) = 7 -> capped at 6
    expect(selection.events).toHaveLength(6);
    expect(selection.events.some((e) => e.txHash === "txB_dup")).toBe(false);
    expect(selection.events.some((e) => e.txHash === "txD2")).toBe(false); // oldest dropped by cap=6
  });
});

describe("decay engine — Step 3 & 4: tick replay, fallbacks, open horizons & median", () => {
  it("replays exact tick fills (+0s/+5s/+15s/+60s) and badges +5m as 1m OHLCV fallback", () => {
    const T = BASE_TS;
    const event: QualifyingBuyEvent = {
      eventId: "evt1",
      walletAddress: "Trader1",
      txHash: "txAnchor0",
      blockTimestamp: T,
      poolAddress: "PoolMain",
      anchorPriceUsd: 1.0,
      volumeUsd: 2500,
    };

    const rangeTrades: RawPoolTrade[] = [
      // Anomalous tick at T+5 should be skipped!
      { txHash: "txBad5", blockTimestamp: T + 5, priceUsd: 999, isAnomalous: true },
      // Clean tick at T+6 -> picked for +5s
      { txHash: "txTick6", blockTimestamp: T + 6, priceUsd: 1.02, isAnomalous: false },
      // Clean tick at T+17 -> picked for +15s
      { txHash: "txTick17", blockTimestamp: T + 17, priceUsd: 1.05, isAnomalous: false },
      // Clean tick at T+63 -> picked for +60s
      { txHash: "txTick63", blockTimestamp: T + 63, priceUsd: 1.08, isAnomalous: false },
    ];

    const candles = makeCandles(T, 260, (minIdx) => {
      if (minIdx === 5) return 1.1; // +5m entry price
      if (minIdx === 60) return 1.2; // +1h exit price
      return 1.05;
    });

    const fills = replayEventFills({ event, rangeTrades, ohlcvCandles: candles });

    expect(fills[0].txHash).toBe("txAnchor0");
    expect(fills[0].source).toBe("tick_trade");
    expect(fills[0].fallbackBadge).toBeNull();

    expect(fills[5].txHash).toBe("txTick6");
    expect(fills[5].blockTimestamp).toBe(T + 6);
    expect(fills[5].priceUsd).toBe(1.02);
    expect(fills[5].source).toBe("tick_trade");

    expect(fills[15].txHash).toBe("txTick17");
    expect(fills[15].blockTimestamp).toBe(T + 17);
    expect(fills[15].priceUsd).toBe(1.05);

    expect(fills[60].txHash).toBe("txTick63");
    expect(fills[60].blockTimestamp).toBe(T + 63);
    expect(fills[60].priceUsd).toBe(1.08);

    expect(fills[300].txHash).toBeNull();
    expect(fills[300].source).toBe("1m_ohlcv_fallback");
    expect(fills[300].fallbackBadge).toBe(OHLCV_FALLBACK_BADGE);
    expect(fills[300].priceUsd).toBeCloseTo(1.1, 6);
  });

  it("falls back with explicit 1m OHLCV fallback badge when >300 swaps overflow or 0 swaps in 75s", () => {
    const T = BASE_TS;
    const event: QualifyingBuyEvent = {
      eventId: "evtOverflow",
      walletAddress: "Trader1",
      txHash: "txAnchorOverflow",
      blockTimestamp: T,
      poolAddress: "PoolHot",
      anchorPriceUsd: 1.0,
      volumeUsd: 3000,
    };

    const candles = makeCandles(T, 20, () => 1.04);

    // Case A: >300 swaps overflow
    const overflowTrades: RawPoolTrade[] = Array.from({ length: 301 }, (_, idx) => ({
      txHash: `tx_${idx}`,
      blockTimestamp: T + Math.floor(idx / 5),
      priceUsd: 1.01,
    }));

    const overflowFills = replayEventFills({
      event,
      rangeTrades: overflowTrades,
      ohlcvCandles: candles,
    });
    expect(overflowFills[5].source).toBe("1m_ohlcv_fallback");
    expect(overflowFills[5].fallbackBadge).toBe(OHLCV_FALLBACK_BADGE);
    expect(overflowFills[15].source).toBe("1m_ohlcv_fallback");
    expect(overflowFills[60].source).toBe("1m_ohlcv_fallback");

    // Case B: 0 swaps in window
    const emptyFills = replayEventFills({
      event,
      rangeTrades: [],
      ohlcvCandles: candles,
    });
    expect(emptyFills[5].source).toBe("1m_ohlcv_fallback");
    expect(emptyFills[5].fallbackBadge).toBe(OHLCV_FALLBACK_BADGE);
    expect(emptyFills[5].fallbackReason).toBe("zero_swaps_in_75s_window");
  });

  it("marks unelapsed horizons (T + H > now) as Open and excludes them from realized median (never 0%)", () => {
    const now = BASE_TS + 5000;
    const candles = makeCandles(BASE_TS - 10_000, 300, (m) => 1.0 + m * 0.001);

    const realizedEvent: EventReplayInput = {
      event: {
        eventId: "realized1",
        walletAddress: "Trader1",
        txHash: "txRealized",
        blockTimestamp: BASE_TS - 6000, // T + 1h = BASE_TS - 2400 <= now
        poolAddress: "Pool1",
        anchorPriceUsd: 1.0,
        volumeUsd: 1000,
      },
      rangeTrades: [
        { txHash: "t5", blockTimestamp: BASE_TS - 5994, priceUsd: 1.01 },
        { txHash: "t15", blockTimestamp: BASE_TS - 5984, priceUsd: 1.02 },
        { txHash: "t60", blockTimestamp: BASE_TS - 5939, priceUsd: 1.03 },
      ],
      ohlcvCandles: candles,
    };

    const openEvent: EventReplayInput = {
      event: {
        eventId: "open1",
        walletAddress: "Trader2",
        txHash: "txOpen",
        blockTimestamp: now - 600, // Only 10m old -> 1h horizon not elapsed!
        poolAddress: "Pool1",
        anchorPriceUsd: 1.0,
        volumeUsd: 1000,
      },
      rangeTrades: [],
      ohlcvCandles: candles,
    };

    const curve = computeDecayCurve([realizedEvent, openEvent], "1h", now);
    expect(curve.totalQualifyingEvents).toBe(2);
    expect(curve.realizedEventCount).toBe(1);
    expect(curve.openEventCount).toBe(1);
    expect(curve.lowSample).toBe(true);

    const openReplay = curve.events.find((e) => e.event.eventId === "open1");
    expect(openReplay?.horizonStatus).toBe("open");
    expect(openReplay?.horizonLabel).toBe("Open");
    expect(openReplay?.exitPriceUsd).toBeNull();
    expect(openReplay?.returnsByDelay[0]).toBeNull();

    // Realized median should reflect ONLY the 1 realized trade, NOT averaged with 0%
    const bucket0 = curve.buckets.find((b) => b.delaySec === 0)!;
    expect(bucket0.sampleSize).toBe(1);
    expect(bucket0.medianReturn).not.toBe(0);
    expect(bucket0.lowSample).toBe(true);
  });

  it("uses outlier-resistant median rather than skewed mean", () => {
    expect(computeMedian([0.02, 0.03, 5.0])).toBeCloseTo(0.03, 10);
    expect(computeMedian([0.01, 0.03, 0.05, 9.0])).toBeCloseTo(0.04, 10);
    expect(computeMedian([])).toBeNull();
    expect(computeWinRate([-0.02, 0.01, 0.05, 0])).toBeCloseTo(0.5, 10);
    expect(computeWinRate([])).toBeNull();

    // Verify all-horizon helper computes 15m, 1h, 4h cleanly
    const candles = makeCandles(BASE_TS, 260, (m) => (m === 0 ? 1.0 : 1.0 + m * 0.002));
    const evt: EventReplayInput = {
      event: {
        eventId: "allH",
        walletAddress: "T1",
        txHash: "txAllH",
        blockTimestamp: BASE_TS,
        poolAddress: "Pool1",
        anchorPriceUsd: 1.0,
        volumeUsd: 500,
      },
      rangeTrades: [
        { txHash: "a5", blockTimestamp: BASE_TS + 5, priceUsd: 1.01 },
        { txHash: "a15", blockTimestamp: BASE_TS + 15, priceUsd: 1.02 },
        { txHash: "a60", blockTimestamp: BASE_TS + 60, priceUsd: 1.03 },
      ],
      ohlcvCandles: candles,
    };
    const allCurves = computeAllHorizonDecayCurves([evt], BASE_TS + 20_000);
    expect(allCurves["15m"].realizedEventCount).toBe(1);
    expect(allCurves["1h"].realizedEventCount).toBe(1);
    expect(allCurves["4h"].realizedEventCount).toBe(1);
    expect(findOhlcvCloseAt(candles, BASE_TS + 3600)?.priceUsd).toBeCloseTo(1.12, 6);
  });
});

describe("sizing engine — Step 5 & 6: BigInt RT cost, S_max & Edge Gate", () => {
  it("computes exact BigInt USDC base units and 2-leg round-trip cost", () => {
    expect(usdToUsdcBaseUnits(250)).toBe(250_000_000n);
    expect(usdToUsdcBaseUnits(100.05)).toBe(100_050_000n);
    expect(usdcBaseUnitsToUsd(250_000_000n)).toBe(250);

    // $1,000 in -> $985 back => 1.5% RT cost
    const rt = computeRoundTripCost(1_000_000_000n, 985_000_000n);
    expect(rt).toBeCloseTo(0.015, 10);

    // Large BigInt beyond MAX_SAFE_INTEGER still accurate and finite
    const hugeIn = 10_000_000_000_000_000n;
    const hugeOut = 9_750_000_000_000_000n;
    expect(computeRoundTripCost(hugeIn, hugeOut)).toBeCloseTo(0.025, 8);

    expect(computeNetEv(0.04, 0.015)).toBeCloseTo(0.025, 10);
  });

  it("computes S_max via piecewise-linear interpolation and handles unroutable / negative edge", () => {
    const ladder: QuoteLadderPoint[] = [
      { sizeUsd: 250, routable: true, rtCost: 0.006 },
      { sizeUsd: 1_000, routable: true, rtCost: 0.010 },
      { sizeUsd: 5_000, routable: true, rtCost: 0.020 },
      { sizeUsd: 15_000, routable: true, rtCost: 0.040 },
      { sizeUsd: 50_000, routable: true, rtCost: 0.090 },
    ];

    // Median return = 3.0% -> crosses between $5k (2.0% cost, +1.0% EV) and $15k (4.0% cost, -1.0% EV) => exact midpoint $10,000
    expect(computeSmax(0.03, ladder)).toBeCloseTo(10_000, 6);

    // Negative or zero median return => S_max = $0
    expect(computeSmax(-0.01, ladder)).toBe(0);
    expect(computeSmax(0, ladder)).toBe(0);
    expect(computeSmax(null, ladder)).toBe(0);

    // Median return smaller than smallest quote RT cost (0.4% < 0.6%) => S_max = $0
    expect(computeSmax(0.004, ladder)).toBe(0);

    // Completely unroutable (NO_ROUTES_FOUND) => S_max = $0
    const unroutableLadder: QuoteLadderPoint[] = [
      { sizeUsd: 250, routable: false, rtCost: null, errorCode: "NO_ROUTES_FOUND" },
      { sizeUsd: 1_000, routable: false, rtCost: null, errorCode: "NO_ROUTES_FOUND" },
    ];
    expect(computeSmax(0.15, unroutableLadder)).toBe(0);

    // Partially unroutable: stops cleanly at last routable profitable point ($5,000)
    const partialLadder: QuoteLadderPoint[] = [
      { sizeUsd: 250, routable: true, rtCost: 0.01 },
      { sizeUsd: 5_000, routable: true, rtCost: 0.02 },
      { sizeUsd: 15_000, routable: false, rtCost: null, errorCode: "NO_ROUTES_FOUND" },
    ];
    expect(computeSmax(0.05, partialLadder)).toBe(5_000);
    expect(interpolateRtCostAtSize(2_500, partialLadder).routable).toBe(true);
    expect(interpolateRtCostAtSize(10_000, partialLadder).routable).toBe(false);
    expect(interpolateRtCostAtSize(20_000, partialLadder).routable).toBe(false);
  });

  it("evaluates Edge Gate states strictly (OPEN, WARN, BLOCKED)", () => {
    const ladder: QuoteLadderPoint[] = [
      { sizeUsd: 250, routable: true, rtCost: 0.006 },
      { sizeUsd: 1_000, routable: true, rtCost: 0.010 },
      { sizeUsd: 5_000, routable: true, rtCost: 0.020 },
      { sizeUsd: 15_000, routable: true, rtCost: 0.050 },
    ];

    // 1. OPEN: Net_EV = 4.0% - 1.0% = +3.0% > +0.5%, n = 5 >= 3, clean risk
    const open = evaluateEdgeGate({
      medianReturn: 0.04,
      sampleSize: 5,
      userSizeUsd: 1_000,
      ladder,
      risk: {
        mintAuthorityActive: false,
        freezeAuthorityActive: false,
        recentLpDrainDetected: false,
        top10HolderPct: 22,
      },
    });
    expect(open.state).toBe("OPEN");
    expect(open.requiresOverride).toBe(false);
    expect(open.netEv).toBeCloseTo(0.03, 8);

    // 2. WARN: thin positive margin (0 < Net_EV <= +0.5%)
    const warnThin = evaluateEdgeGate({
      medianReturn: 0.014,
      sampleSize: 5,
      userSizeUsd: 1_000, // RT 1.0% => Net_EV = +0.4%
      ladder,
    });
    expect(warnThin.state).toBe("WARN");
    expect(warnThin.flags).toContain("THIN_MARGIN");

    // 3. WARN: LOW SAMPLE (n < 3)
    const warnSample = evaluateEdgeGate({
      medianReturn: 0.05,
      sampleSize: 2,
      userSizeUsd: 1_000,
      ladder,
    });
    expect(warnSample.state).toBe("WARN");
    expect(warnSample.flags).toContain("LOW_SAMPLE");

    // 4. WARN: elevated holder concentration (>50%)
    const warnConc = evaluateEdgeGate({
      medianReturn: 0.05,
      sampleSize: 5,
      userSizeUsd: 1_000,
      ladder,
      risk: {
        mintAuthorityActive: false,
        freezeAuthorityActive: false,
        recentLpDrainDetected: false,
        top10HolderPct: 68,
      },
    });
    expect(warnConc.state).toBe("WARN");
    expect(warnConc.flags).toContain("HIGH_HOLDER_CONCENTRATION");

    // 5. BLOCKED: size exceeds S_max (Net_EV <= 0)
    const blockedSize = evaluateEdgeGate({
      medianReturn: 0.03,
      sampleSize: 5,
      userSizeUsd: 15_000, // RT 5.0% => Net_EV = -2.0%
      ladder,
    });
    expect(blockedSize.state).toBe("BLOCKED");
    expect(blockedSize.requiresOverride).toBe(true);
    expect(blockedSize.flags).toContain("NEGATIVE_NET_EV");
    expect(blockedSize.flags).toContain("SIZE_EXCEEDS_SMAX");

    // 6. BLOCKED: NO_ROUTES_FOUND
    const blockedUnroutable = evaluateEdgeGate({
      medianReturn: 0.08,
      sampleSize: 5,
      userSizeUsd: 1_000,
      ladder: [{ sizeUsd: 250, routable: false, rtCost: null, errorCode: "NO_ROUTES_FOUND" }],
    });
    expect(blockedUnroutable.state).toBe("BLOCKED");
    expect(blockedUnroutable.sMaxUsd).toBe(0);
    expect(blockedUnroutable.flags).toContain("NO_ROUTES_FOUND");

    // 7. BLOCKED: critical freeze authority or LP drain event
    const blockedRisk = evaluateEdgeGate({
      medianReturn: 0.08,
      sampleSize: 5,
      userSizeUsd: 1_000,
      ladder,
      risk: {
        mintAuthorityActive: false,
        freezeAuthorityActive: true,
        recentLpDrainDetected: true,
        lpDrainPct: 65,
      },
    });
    expect(blockedRisk.state).toBe("BLOCKED");
    expect(blockedRisk.flags).toContain("FREEZE_AUTHORITY_ACTIVE");
    expect(blockedRisk.flags).toContain("LP_DRAIN_EVENT");
    expect(evaluateTokenRisk({
      mintAuthorityActive: false,
      freezeAuthorityActive: true,
      recentLpDrainDetected: false,
    }).hasCriticalRisk).toBe(true);

    // 8. BLOCKED (F-A): active mint authority must be CRITICAL/BLOCKED even with high positive Net EV & revoked freeze
    const blockedMintAuth = evaluateEdgeGate({
      medianReturn: 0.08,
      sampleSize: 6,
      userSizeUsd: 1_000,
      ladder,
      risk: {
        mintAuthorityActive: true,
        freezeAuthorityActive: false,
        recentLpDrainDetected: false,
        top10HolderPct: 18,
      },
    });
    expect(blockedMintAuth.state).toBe("BLOCKED");
    expect(blockedMintAuth.requiresOverride).toBe(true);
    expect(blockedMintAuth.flags).toContain("MINT_AUTHORITY_ACTIVE");
    expect(evaluateTokenRisk({
      mintAuthorityActive: true,
      freezeAuthorityActive: false,
      recentLpDrainDetected: false,
    }).hasCriticalRisk).toBe(true);
  });
});

describe("deterministic fuzzing — zero NaN / zero Infinity invariants", () => {
  it("maintains strict finite invariants across 200 seeded random scenarios", () => {
    let seed = 0x5f3759df;
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x1_0000_0000;
    };

    for (let i = 0; i < 200; i += 1) {
      const medianReturn = nextRand() < 0.15 ? null : (nextRand() - 0.35) * 0.4;
      const sampleSize = Math.floor(nextRand() * 8);
      const userSizeUsd = Math.max(1, Math.round(nextRand() * 60_000));
      const allUnroutable = nextRand() < 0.1;

      const baseCost = 0.002 + nextRand() * 0.01;
      const ladder: QuoteLadderPoint[] = [250, 1_000, 5_000, 15_000, 50_000].map(
        (sizeUsd, idx) => {
          const routable = !allUnroutable && nextRand() > 0.08 * idx;
          return {
            sizeUsd,
            routable,
            rtCost: routable ? baseCost + idx * (0.005 + nextRand() * 0.02) : null,
          };
        }
      );

      const sMax = computeSmax(medianReturn, ladder);
      expect(Number.isFinite(sMax)).toBe(true);
      expect(sMax).toBeGreaterThanOrEqual(0);

      const gate = evaluateEdgeGate({
        medianReturn,
        sampleSize,
        userSizeUsd,
        ladder,
      });

      expect(Number.isFinite(gate.sMaxUsd)).toBe(true);
      if (gate.netEv !== null) {
        expect(Number.isFinite(gate.netEv)).toBe(true);
      }
      if (gate.rtCost !== null) {
        expect(Number.isFinite(gate.rtCost)).toBe(true);
      }
      if (!gate.routable || (gate.netEv !== null && gate.netEv <= 0)) {
        expect(gate.state).toBe("BLOCKED");
      }
    }
  });
});

describe("security primitives — schemas, sliding rate limiter, coalescer & TTL cache", () => {
  it("validates strict base58 & bounds and rejects SSRF / traversal payloads", () => {
    expect(
      auditQuerySchema.safeParse({
        mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
        horizon: "1h",
      }).success
    ).toBe(true);

    const badMints = [
      "../etc/passwd",
      "https://evil.example/token",
      "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm?foo=bar",
      "0OIl_invalid_base58_chars_12345678901234",
      "short",
    ];
    for (const bad of badMints) {
      expect(auditQuerySchema.safeParse({ mint: bad }).success).toBe(false);
    }

    expect(
      quoteCurveQuerySchema.safeParse({
        mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
        userSizeUsd: "0",
      }).success
    ).toBe(false);

    expect(
      swapOrderBodySchema.safeParse({
        mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
        taker: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr",
        sizeUsd: 100,
        delaySec: 30, // Invalid delay bucket!
        horizon: "1h",
        slippageBps: 50,
      }).success
    ).toBe(false);

    expect(
      swapExecuteBodySchema.safeParse({
        requestId: "../admin",
        signedTransaction: "AAAA".repeat(20),
      }).success
    ).toBe(false);
  });

  it("enforces sliding-window per-IP rate limiting and recovers after window expiry", () => {
    const limiter = new SlidingWindowRateLimiter({ limit: 3, windowMs: 1000 });
    expect(limiter.check("1.2.3.4", 1000).allowed).toBe(true);
    expect(limiter.check("1.2.3.4", 1100).allowed).toBe(true);
    expect(limiter.check("1.2.3.4", 1200).allowed).toBe(true);
    const blocked = limiter.check("1.2.3.4", 1300);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(1);

    // Different IP is unaffected
    expect(limiter.check("5.6.7.8", 1300).allowed).toBe(true);

    // After first hit expires at t=2001, allowed again
    expect(limiter.check("1.2.3.4", 2001).allowed).toBe(true);
  });

  it("coalesces 10 simultaneous in-flight requests into exactly 1 upstream invocation", async () => {
    const coalescer = new InFlightCoalescer();
    let invocations = 0;

    const factory = async () => {
      invocations += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return { ok: true, id: invocations };
    };

    const results = await Promise.all(
      Array.from({ length: 10 }, () => coalescer.run("mint:WIF", factory))
    );

    expect(invocations).toBe(1);
    expect(results.filter((r) => !r.coalesced)).toHaveLength(1);
    expect(results.filter((r) => r.coalesced)).toHaveLength(9);
    expect(coalescer.inFlightCount).toBe(0);

    // Cache test
    const cache = new TtlCache<string>(2);
    cache.set("a", "valA", 100, 100, 1000);
    expect(cache.get("a", 1050)).toEqual({ value: "valA", stale: false });
    expect(cache.get("a", 1150)).toEqual({ value: "valA", stale: true });
    expect(cache.get("a", 1250)).toBeNull();
  });
});

describe("Stage 2 quant & data-integrity regressions (V-C4, V-H2, V-H9..H11, V-M5, V-M8..M10, V-L6)", () => {
  it("V-H9: clamps negative 2-wave rtCost (sBack > sIn) to 0 so Net_EV never exceeds Median_R", () => {
    expect(computeRoundTripCost(1_000_000_000n, 1_012_000_000n)).toBe(0);
    expect(computeNetEv(0.001, -0.012)).toBeCloseTo(0.001, 10);

    const driftedLadder: QuoteLadderPoint[] = [
      { sizeUsd: 250, routable: true, rtCost: -0.012 },
      { sizeUsd: 1_000, routable: true, rtCost: -0.008 },
      { sizeUsd: 5_000, routable: true, rtCost: 0.005 },
    ];
    // Thin +0.10% edge must stay WARN (not falsely inflated to +1.30% OPEN!)
    const gate = evaluateEdgeGate({
      medianReturn: 0.001,
      sampleSize: 5,
      userSizeUsd: 1_000,
      ladder: driftedLadder,
    });
    expect(gate.rtCost).toBe(0);
    expect(gate.netEv).toBeCloseTo(0.001, 10);
    expect(gate.state).toBe("WARN");
    expect(gate.flags).toContain("THIN_MARGIN");
  });

  it("V-H10 & V-M5: non-monotonic quote ladders preserve true S_max while blocking unprofitable dips, with cent-level exact match", () => {
    // $2 AMM dust & $250 have higher RT cost than $1,000 RFQ
    const nonMonotonicLadder: QuoteLadderPoint[] = [
      { sizeUsd: 2, routable: true, rtCost: 0.0068 },
      { sizeUsd: 250, routable: true, rtCost: 0.0021 },
      { sizeUsd: 1_000, routable: true, rtCost: 0.0009 },
      { sizeUsd: 5_000, routable: true, rtCost: 0.010 },
    ];

    // Median_R = 0.0065 (+0.65%): $2 is unprofitable (-0.03%), $250 (+0.44%), $1000 (+0.56%), $5000 (-0.35%)
    const sMax = computeSmax(0.0065, nonMonotonicLadder);
    expect(sMax).toBeGreaterThan(3_000);
    expect(sMax).toBeLessThan(4_000);

    // $1,000 is genuinely profitable (+0.56% > +0.50%) -> OPEN
    const gate1k = evaluateEdgeGate({
      medianReturn: 0.0065,
      sampleSize: 5,
      userSizeUsd: 1_000,
      ladder: nonMonotonicLadder,
    });
    expect(gate1k.state).toBe("OPEN");

    // $2 sits inside the unprofitable dust dip -> still BLOCKED via NEGATIVE_NET_EV
    const gate2 = evaluateEdgeGate({
      medianReturn: 0.0065,
      sampleSize: 5,
      userSizeUsd: 2,
      ladder: nonMonotonicLadder,
    });
    expect(gate2.state).toBe("BLOCKED");
    expect(gate2.flags).toContain("NEGATIVE_NET_EV");

    // Cent-level exact match (< 0.005)
    expect(interpolateRtCostAtSize(1_000.004, nonMonotonicLadder).exactMatch).toBe(true);
  });

  it("V-H11 & V-M10: rejects pre-buy/trading-halt stale OHLCV candles and classifies Infinity buyCount as MEV bot", () => {
    const T = BASE_TS;
    // Only candles at T-30m (pre-buy) and T (anchor minute), followed by a 45-minute trading halt
    const haltedCandles: OhlcvCandle[] = [
      { timestamp: Math.floor(T / 60) * 60 - 1800, open: 0.5, high: 0.5, low: 0.5, close: 0.5, volume: 1000 },
      { timestamp: Math.floor(T / 60) * 60, open: 1.0, high: 1.0, low: 1.0, close: 1.0, volume: 1000 },
      { timestamp: Math.floor(T / 60) * 60 + 2700, open: 0.1, high: 0.1, low: 0.1, close: 0.1, volume: 1000 },
    ];

    const evt: EventReplayInput = {
      event: {
        eventId: "halt1",
        walletAddress: "Trader1",
        txHash: "txHalt0",
        blockTimestamp: T,
        poolAddress: "PoolHalt",
        anchorPriceUsd: 1.0,
        volumeUsd: 1000,
      },
      rangeTrades: [],
      ohlcvCandles: haltedCandles,
    };

    const fills = replayEventFills(evt);
    // +5m (T+300s) is 300s after anchor candle (>180s entry lookback) -> null, not stale anchor price
    expect(fills[300].priceUsd).toBeNull();
    expect(fills[300].source).toBeNull();

    // +15m exit (T+900s) cannot collapse back onto the T anchor candle -> missing_exit
    const curve15m = computeDecayCurve([evt], "15m", T + 3600);
    expect(curve15m.events[0]?.horizonStatus).toBe("missing_exit");
    expect(curve15m.realizedEventCount).toBe(0);

    // Pre-buy lookback rejected when minCandleTimestampSec is provided
    expect(findOhlcvCloseAt(haltedCandles, T - 600, 3600, 60, Math.floor(T / 60) * 60)).toBeNull();

    // Infinity buyCount excluded as MEV bot
    const classified = classifyTopTraders([
      { address: "InfBot1111111111111111111111111111111111111", totalBuyCount: Number.POSITIVE_INFINITY },
    ]);
    expect(classified.excludedBotCount).toBe(1);
    expect(classified.eligibleTraders).toHaveLength(0);
  });

  it("V-C4, V-H2, V-M8, V-M9 & V-H11: enforces base58 path validation, quote-token OHLCV orientation, lazy fallback, and 100% LP rug detection", async () => {
    const cg = new CoinGeckoClient({ apiKey: "test-key", fetchImpl: fetch });
    await expect(cg.getTokenInfo("../admin")).rejects.toBeInstanceOf(CoinGeckoApiError);
    await expect(cg.getPoolOhlcvMinute("bad/pool?x=1")).rejects.toBeInstanceOf(CoinGeckoApiError);

    const mint = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
    const pool = "EP2ib6dYdEeqD8MfE2ezHCxX3kP3K2eLKkirfPm5eyMx";
    const trader = "DcgVuxrYHCZQUtLgYSddqL12FKYa2qnWcGGyb1H79thc";
    const validSig = "5".repeat(88);
    const nowSec = 1_765_400_000;
    const buyTs = nowSec - 7200; // 2h ago
    const seenUrls: string[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      seenUrls.push(url);
      const ok = (body: unknown) =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });

      if (url.includes(`/tokens/${mint}/info`)) {
        return ok({ data: { attributes: { name: "QuoteToken", symbol: "QTK", decimals: 6 } } });
      }
      if (url.includes(`/tokens/${mint}/pools`)) {
        return ok({
          data: [
            {
              id: `solana_${pool}`,
              attributes: {
                address: pool,
                name: "SOL / QTK",
                base_token_price_usd: "200.0",
                quote_token_price_usd: "0.02",
                reserve_in_usd: "0", // 100% LP rug!
              },
              relationships: {
                base_token: { data: { id: "solana_So11111111111111111111111111111111111111112" } },
                quote_token: { data: { id: `solana_${mint}` } },
                dex: { data: { id: "raydium" } },
              },
            },
          ],
        });
      }
      if (url.includes(`/tokens/${mint}/top_traders`)) {
        return ok({
          data: {
            attributes: {
              traders: [
                { address: trader, total_buy_count: 10, realized_pnl_usd: "500" },
                { address: "Bot1nf1111111111111111111111111111111111111", total_buy_count: "1e400" },
              ],
            },
          },
        });
      }
      if (url.includes(`/tokens/${mint}/top_holders`)) {
        return ok({ data: { attributes: { holders: [] } } });
      }
      if (url.includes(`/wallets/${trader}/trades`)) {
        return ok({
          data: [
            {
              attributes: {
                block_timestamp: buyTs,
                tx_hash: validSig,
                pool_address: pool,
                from_token_address: "So11111111111111111111111111111111111111112",
                to_token_address: mint,
                price_from_in_usd: "200",
                price_to_in_usd: "0.02",
                volume_in_usd: "500",
                is_anomalous: false,
              },
            },
            // Unrelated token swap must be dropped by V-M9
            {
              attributes: {
                block_timestamp: buyTs - 60,
                tx_hash: "6".repeat(88),
                pool_address: pool,
                from_token_address: "So11111111111111111111111111111111111111112",
                to_token_address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
                price_from_in_usd: "200",
                price_to_in_usd: "1.0",
                volume_in_usd: "1000",
                kind: "buy",
                is_anomalous: false,
              },
            },
          ],
        });
      }
      if (url.includes(`/pools/${pool}/trades/range`)) {
        return ok({ data: [] });
      }
      if (url.includes(`/pools/${pool}/ohlcv/minute`)) {
        const startMin = Math.floor((buyTs - 600) / 60) * 60;
        const ohlcv_list = Array.from({ length: 180 }, (_, idx) => [
          startMin + idx * 60,
          0.02,
          0.021,
          0.019,
          0.0205,
          1000,
        ]);
        return ok({ data: { attributes: { ohlcv_list } } });
      }
      if (url.includes(`/pools/${pool}/liquidity_events`)) {
        return ok({
          data: [
            {
              attributes: {
                kind: "remove",
                amount_in_usd: "250000",
                block_timestamp: nowSec - 600,
                tx_hash: validSig,
              },
            },
          ],
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    auditResponseCache.clear();
    const prevCgKey = process.env.COINGECKO_PRO_API_KEY;
    process.env.COINGECKO_PRO_API_KEY = "test-key";
    try {
      const audit = await runTokenAudit(mint, "1h", {
        fetchImpl: mockFetch,
        bypassCache: true,
        nowSec,
      });

      // V-C4: quote_token pool must request token=quote and use quote_token_price_usd ($0.02, not $200)
      expect(audit.primaryPool?.tokenPriceUsd).toBeCloseTo(0.02, 6);
      const ohlcvUrl = seenUrls.find((u) => u.includes("/ohlcv/minute"));
      expect(ohlcvUrl).toContain("token=quote");

      // V-H11: lazy pool fallback NOT fired on normal active-trader path
      expect(seenUrls.some((u) => u.includes(`/pools/${pool}/trades?`))).toBe(false);

      // V-M8: 100% LP rug (reserveUsd === 0 with net removal > 0) triggers critical LP drain
      expect(audit.risk.lpDrainPct).toBe(100);
      expect(audit.risk.recentLpDrainDetected).toBe(true);

      // V-M10: "1e400" total_buy_count excluded as MEV bot
      expect(audit.traderAudit.excludedBotCount).toBe(1);
    } finally {
      if (prevCgKey === undefined) delete process.env.COINGECKO_PRO_API_KEY;
      else process.env.COINGECKO_PRO_API_KEY = prevCgKey;
    }
  });

  it("V-L6: quoteCurveCache reuses warm standard-ladder entry across $1,000 and $250", async () => {
    const mint = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
    quoteCurveCache.clear();
    let fetchCalls = 0;

    const mockJupFetch: typeof fetch = async (input) => {
      fetchCalls += 1;
      const u = new URL(String(input));
      const amount = BigInt(u.searchParams.get("amount") ?? "1000000");
      const outAmount = ((amount * 995n) / 1000n).toString();
      return new Response(
        JSON.stringify({
          inputMint: u.searchParams.get("inputMint"),
          outputMint: u.searchParams.get("outputMint"),
          inAmount: amount.toString(),
          outAmount,
          slippageBps: 50,
          priceImpactPct: "0.005",
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    };

    const prevJupKey = process.env.JUPITER_API_KEY;
    process.env.JUPITER_API_KEY = "test-jup-key";
    try {
      const first = await runQuoteCurve(mint, 1_000, 50, { fetchImpl: mockJupFetch });
      expect(first.meta.cached).toBe(false);
      expect(fetchCalls).toBe(10);

      const second = await runQuoteCurve(mint, 250, 50, { fetchImpl: mockJupFetch });
      expect(second.meta.cached).toBe(true);
      expect(second.meta.jupiterCalls).toBe(0);
      expect(second.userSizeUsd).toBe(250);
      expect(fetchCalls).toBe(10);

      // Dust size ($1) merges into cached standard ladder using ONLY 2 Jupiter calls (not 12!)
      const dust = await runQuoteCurve(mint, 1, 50, { fetchImpl: mockJupFetch });
      expect(dust.meta.cached).toBe(false);
      expect(dust.meta.jupiterCalls).toBe(2);
      expect(dust.ladder.length).toBe(6);
      expect(dust.ladder[0]?.sizeUsd).toBe(1);
      expect(fetchCalls).toBe(12);
    } finally {
      if (prevJupKey === undefined) delete process.env.JUPITER_API_KEY;
      else process.env.JUPITER_API_KEY = prevJupKey;
    }
  });
});

describe("Stage 3 quick polish regressions (GAP-3, GAP-4, GAP-6, GAP-8, GAP-10)", () => {
  it("GAP-3: fails closed on null/unknown mint & freeze authorities with UNKNOWN_AUTHORITY WARN", () => {
    const evalUnknown = evaluateTokenRisk({
      mintAuthorityActive: null,
      freezeAuthorityActive: null,
      recentLpDrainDetected: false,
    });
    expect(evalUnknown.hasElevatedRisk).toBe(true);
    expect(evalUnknown.hasCriticalRisk).toBe(false);
    expect(evalUnknown.flags).toContain("UNKNOWN_AUTHORITY");

    const gate = evaluateEdgeGate({
      medianReturn: 0.04,
      sampleSize: 5,
      userSizeUsd: 1_000,
      ladder: [{ sizeUsd: 1_000, routable: true, rtCost: 0.005 }],
      risk: {
        mintAuthorityActive: false,
        freezeAuthorityActive: null,
        recentLpDrainDetected: false,
      },
    });
    expect(gate.state).toBe("WARN");
    expect(gate.flags).toContain("UNKNOWN_AUTHORITY");
  });

  it("GAP-4 & GAP-10: enforces 60s exit-bar completion, zero-lookahead candle.open, and overflow-safe computeMedian", () => {
    const barStart = Math.floor(BASE_TS / 60) * 60;
    const candle: OhlcvCandle = {
      timestamp: barStart,
      open: 1.0,
      high: 1.5,
      low: 0.9,
      close: 1.4,
      volume: 5000,
    };

    // Inside open bar [barStart, barStart + 60) -> uses candle.open (1.0), not future candle.close (1.4)
    expect(findOhlcvCloseAt([candle], barStart + 15)?.priceUsd).toBe(1.0);
    // Once bar is closed (target >= barStart + 60) -> uses candle.close (1.4)
    expect(findOhlcvCloseAt([candle], barStart + 60)?.priceUsd).toBe(1.4);

    // Exit bar still in progress (exitTargetTs <= now < exitTargetTs + 60) -> marked "Open"
    const evt: EventReplayInput = {
      event: {
        eventId: "inProgressExit",
        walletAddress: "T1",
        txHash: "txInProg",
        blockTimestamp: barStart,
        poolAddress: "Pool1",
        anchorPriceUsd: 1.0,
        volumeUsd: 500,
      },
      rangeTrades: [],
      ohlcvCandles: makeCandles(barStart, 20, () => 1.1),
    };
    const curveNotClosed = computeDecayCurve([evt], "15m", barStart + 900 + 30);
    expect(curveNotClosed.events[0]?.horizonStatus).toBe("open");
    expect(curveNotClosed.realizedEventCount).toBe(0);

    const curveClosed = computeDecayCurve([evt], "15m", barStart + 900 + 60);
    expect(curveClosed.events[0]?.horizonStatus).toBe("realized");
    expect(curveClosed.realizedEventCount).toBe(1);

    // GAP-10 & R-L1: overflow-safe median for same-sign AND opposite-sign finite values
    const nearMax = Number.MAX_VALUE * 0.75;
    expect(computeMedian([nearMax, nearMax])).toBe(nearMax);
    expect(computeMedian([-Number.MAX_VALUE, Number.MAX_VALUE])).toBe(0);

    // R-H4: active candle with open=0 must return null (NEVER fall back to future close)
    const zeroOpenCandle: OhlcvCandle = {
      timestamp: barStart,
      open: 0,
      high: 2.0,
      low: 0.5,
      close: 2.0,
      volume: 1000,
    };
    expect(findOhlcvCloseAt([zeroOpenCandle], barStart + 15)).toBeNull();

    // R-H4: forward-tolerance lookup must return nextCandle.open (1.25), NEVER nextCandle.close (2.0)
    const futureCandle: OhlcvCandle = {
      timestamp: barStart + 60,
      open: 1.25,
      high: 2.0,
      low: 1.0,
      close: 2.0,
      volume: 1000,
    };
    expect(findOhlcvCloseAt([futureCandle], barStart + 59)?.priceUsd).toBe(1.25);
  });

  it("GAP-6 & GAP-8: counts physical HTTP retries in CoinGeckoClient, exposes liquidity truncated flag, and flags >24h stale topHolders", async () => {
    let attempts = 0;
    const retryFetch: typeof fetch = async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response(JSON.stringify({ error: "rate limited" }), {
          status: 429,
          headers: { "retry-after": "0.01" },
        });
      }
      return new Response(
        JSON.stringify({
          data: [],
          meta: { next_cursor: "cursor_next_page" },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    };

    const cg = new CoinGeckoClient({
      apiKey: "test-key",
      maxCalls: 3,
      maxRetries: 2,
      fetchImpl: retryFetch,
    });
    const liq = await cg.getPoolLiquidityEvents(
      "EP2ib6dYdEeqD8MfE2ezHCxX3kP3K2eLKkirfPm5eyMx"
    );
    expect(attempts).toBe(2);
    expect(cg.callsUsed).toBe(2); // Physical HTTP attempts counted!
    expect(liq.truncated).toBe(true);

    // Verify staleData (>24h topHolders.lastUpdatedAt) & null authorities when tokenInfo is 404
    const mint = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
    const nowSec = 1_765_500_000;
    const staleIso = new Date((nowSec - 100_000) * 1000).toISOString();
    const staleFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/info")) return new Response("Not Found", { status: 404 });
      if (url.includes("/top_holders")) {
        return new Response(
          JSON.stringify({ data: { attributes: { last_updated_at: staleIso, holders: [] } } }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    auditResponseCache.clear();
    const prevCgKey = process.env.COINGECKO_PRO_API_KEY;
    process.env.COINGECKO_PRO_API_KEY = "test-key";
    try {
      const audit = await runTokenAudit(mint, "1h", {
        fetchImpl: staleFetch,
        bypassCache: true,
        nowSec,
      });
      expect(audit.token.mintAuthorityActive).toBeNull();
      expect(audit.token.freezeAuthorityActive).toBeNull();
      expect(audit.risk.mintAuthorityActive).toBeNull();
      expect(audit.risk.freezeAuthorityActive).toBeNull();
      expect(audit.risk.staleData).toBe(true);
    } finally {
      if (prevCgKey === undefined) delete process.env.COINGECKO_PRO_API_KEY;
      else process.env.COINGECKO_PRO_API_KEY = prevCgKey;
    }
  });
});
