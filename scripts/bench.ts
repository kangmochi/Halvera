import fs from "node:fs";
import path from "node:path";
import {
  classifyTopTraders,
  computeDecayCurve,
  selectQualifyingBuyEvents,
  type EventReplayInput,
  type OhlcvCandle,
  type RawPoolTrade,
  type RawTopTrader,
  type RawWalletTrade,
} from "../src/lib/math/decay";
import { evaluateEdgeGate, type QuoteLadderPoint } from "../src/lib/math/sizing";
import { DELAY_BUCKETS_SEC, TOKEN_PRESETS } from "../src/lib/presets";
import {
  auditResponseCache,
  runTokenAudit,
} from "../src/lib/services/audit-service";
import {
  quoteCurveCache,
  runQuoteCurve,
} from "../src/lib/services/quote-service";

function loadEnvLocal(): void {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]!]) {
      process.env[m[1]!] = m[2]!.trim().replace(/^["']|["']$/g, "");
    }
  }
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)]!;
}

/**
 * Benchmark 1: Math Engine Throughput
 * 500 trades across 20 traders x 5 delays (< 5 ms target).
 */
function benchmarkMathEngine(): {
  medianMs: number;
  minMs: number;
  maxMs: number;
  tradesEvaluated: number;
  tradersEvaluated: number;
  delaysEvaluated: number;
  passed: boolean;
} {
  const baseTs = 1_765_000_000;
  const nowSec = baseTs + 30_000;

  const rawTraders: RawTopTrader[] = Array.from({ length: 20 }, (_, i) => ({
    address: `Trader${String(i).padStart(2, "0")}1111111111111111111111111111111111`,
    totalBuyCount: 25 + i,
    realizedPnlUsd: 50_000 - i * 1_000,
  }));

  const sharedCandles: OhlcvCandle[] = Array.from({ length: 300 }, (_, m) => {
    const p = 1.0 + Math.sin(m / 12) * 0.06 + m * 0.0005;
    return {
      timestamp: baseTs + m * 60,
      open: p,
      high: p * 1.01,
      low: p * 0.99,
      close: p,
      volume: 25_000,
    };
  });

  const tradesByWallet = new Map<string, RawWalletTrade[]>();
  const rangeByEventId = new Map<string, RawPoolTrade[]>();

  // 20 traders x 25 buys = 500 trades across 5 delays
  for (let t = 0; t < 20; t += 1) {
    const addr = rawTraders[t]!.address;
    const list: RawWalletTrade[] = [];
    for (let k = 0; k < 25; k += 1) {
      const ts = baseTs + (t * 25 + k) * 15;
      const txHash = `benchTx_${t}_${k}`;
      const poolAddress = "BenchPool1111111111111111111111111111111111";
      list.push({
        walletAddress: addr,
        txHash,
        blockTimestamp: ts,
        kind: "buy",
        poolAddress,
        priceUsd: 1.0 + (k % 5) * 0.004,
        volumeUsd: 1000 + k * 50,
        isAnomalous: false,
      });
      const eventId = `${poolAddress}:${ts}:${txHash.slice(0, 12)}`;
      rangeByEventId.set(eventId, [
        { txHash: `${txHash}_5`, blockTimestamp: ts + 6, priceUsd: 1.01 },
        { txHash: `${txHash}_15`, blockTimestamp: ts + 17, priceUsd: 1.018 },
        { txHash: `${txHash}_60`, blockTimestamp: ts + 62, priceUsd: 1.024 },
      ]);
    }
    tradesByWallet.set(addr, list);
  }

  const ladder: QuoteLadderPoint[] = [
    { sizeUsd: 250, routable: true, rtCost: 0.004 },
    { sizeUsd: 1_000, routable: true, rtCost: 0.007 },
    { sizeUsd: 5_000, routable: true, rtCost: 0.015 },
    { sizeUsd: 15_000, routable: true, rtCost: 0.032 },
    { sizeUsd: 50_000, routable: true, rtCost: 0.075 },
  ];

  const runOnce = () => {
    const classified = classifyTopTraders(rawTraders, 20);
    const selected = selectQualifyingBuyEvents(
      classified.eligibleTraders,
      tradesByWallet,
      nowSec,
      { maxTraders: 20, maxBuysPerTrader: 25, maxEvents: 500 }
    );
    const inputs: EventReplayInput[] = selected.events.map((evt) => ({
      event: evt,
      rangeTrades: rangeByEventId.get(evt.eventId) ?? [],
      ohlcvCandles: sharedCandles,
    }));
    const curve = computeDecayCurve(inputs, "1h", nowSec);
    const b15 = curve.buckets.find((b) => b.delaySec === 15);
    const gate = evaluateEdgeGate({
      medianReturn: b15?.medianReturn ?? null,
      sampleSize: b15?.sampleSize ?? 0,
      userSizeUsd: 1_000,
      ladder,
    });
    return { events: curve.events.length, gate };
  };

  // Warmup V8 TurboFan JIT (5 passes)
  let warm = runOnce();
  for (let w = 0; w < 4; w += 1) {
    warm = runOnce();
  }

  // Measure 9 runs and take median
  const samples: number[] = [];
  for (let r = 0; r < 9; r += 1) {
    const t0 = performance.now();
    runOnce();
    samples.push(performance.now() - t0);
  }

  const medianMs = Math.round(percentile(samples, 50) * 1000) / 1000;
  const minMs = Math.round(Math.min(...samples) * 1000) / 1000;
  const maxMs = Math.round(Math.max(...samples) * 1000) / 1000;

  return {
    medianMs,
    minMs,
    maxMs,
    tradesEvaluated: warm.events,
    tradersEvaluated: 20,
    delaysEvaluated: DELAY_BUCKETS_SEC.length,
    passed: medianMs < 5 && warm.events === 500,
  };
}

async function main() {
  loadEnvLocal();
  const hasLiveKeys = Boolean(
    process.env.COINGECKO_PRO_API_KEY && process.env.JUPITER_API_KEY
  );

  const mathBench = benchmarkMathEngine();

  if (!hasLiveKeys) {
    console.log(JSON.stringify({ mathBench, liveSkipped: true }, null, 2));
    if (!mathBench.passed) process.exit(1);
    return;
  }

  auditResponseCache.clear();
  quoteCurveCache.clear();

  const livePresets = TOKEN_PRESETS.slice(0, 3); // WIF, POPCAT, FARTCOIN
  const coldLatencies: number[] = [];
  const warmLatencies: number[] = [];
  let maxCgCalls = 0;
  let maxJupCalls = 0;
  let warmUpstreamCalls = 0;
  let totalNonFallbackFills = 0;
  let validNonFallbackFills = 0;
  let totalFallbackFills = 0;

  const tokenResults: Array<Record<string, unknown>> = [];

  for (const preset of livePresets) {
    // Cold Audit
    const tAudit0 = performance.now();
    const coldAudit = await runTokenAudit(preset.mint, "1h");
    const coldAuditMs = Math.round(performance.now() - tAudit0);
    coldLatencies.push(coldAuditMs);
    maxCgCalls = Math.max(maxCgCalls, coldAudit.meta.coingeckoCalls);

    // Warm Audit
    const tWarm0 = performance.now();
    const warmAudit = await runTokenAudit(preset.mint, "1h");
    const warmAuditMs = Math.round((performance.now() - tWarm0) * 100) / 100;
    warmLatencies.push(warmAuditMs);
    warmUpstreamCalls += warmAudit.meta.coingeckoCalls;

    // Citation completeness audit
    for (const evt of coldAudit.activeCurve.events) {
      for (const d of DELAY_BUCKETS_SEC) {
        const fill = evt.fills[d];
        if (fill.source === "tick_trade") {
          totalNonFallbackFills += 1;
          const valid =
            Boolean(fill.txHash) &&
            fill.blockTimestamp !== null &&
            fill.blockTimestamp >= evt.event.blockTimestamp + d &&
            fill.priceUsd !== null &&
            Number.isFinite(fill.priceUsd) &&
            fill.priceUsd > 0;
          if (valid) validNonFallbackFills += 1;
        } else if (fill.source === "1m_ohlcv_fallback") {
          totalFallbackFills += 1;
        }
      }
    }

    // Cold Quote Curve
    const tQuote0 = performance.now();
    const quote = await runQuoteCurve(preset.mint, 1_000, 50);
    const quoteMs = Math.round(performance.now() - tQuote0);
    maxJupCalls = Math.max(maxJupCalls, quote.meta.jupiterCalls);

    // Warm Quote Curve
    const tWarmQuote0 = performance.now();
    const warmQuote = await runQuoteCurve(preset.mint, 1_000, 50);
    const warmQuoteMs = Math.round((performance.now() - tWarmQuote0) * 100) / 100;
    warmUpstreamCalls += warmQuote.meta.jupiterCalls;

    tokenResults.push({
      symbol: preset.symbol,
      coldAuditMs,
      cgCalls: coldAudit.meta.coingeckoCalls,
      warmAuditMs,
      quoteMs,
      jupCalls: quote.meta.jupiterCalls,
      warmQuoteMs,
      realizedEvents: coldAudit.activeCurve.realizedEventCount,
      excludedBots: coldAudit.traderAudit.excludedBotCount,
      anchorMode: coldAudit.anchorMode,
    });
  }

  // Benchmark 4: 10 Simultaneous Cold Requests Concurrency Coalescing (JUP)
  auditResponseCache.clear();
  const jupPreset = TOKEN_PRESETS[3]!;
  const tCoal0 = performance.now();
  const coalResults = await Promise.all(
    Array.from({ length: 10 }, () => runTokenAudit(jupPreset.mint, "1h"))
  );
  const coalDurationMs = Math.round(performance.now() - tCoal0);
  const upstreamBatches = coalResults.filter((r) => !r.meta.coalesced).length;
  const totalCoalCgCalls = coalResults.reduce((acc, r) => acc + r.meta.coingeckoCalls, 0);

  const coldAuditP95Ms = Math.round(percentile(coldLatencies, 95));
  const warmCacheP95Ms = Math.round(percentile(warmLatencies, 95) * 100) / 100;
  const citationCompletenessPct =
    totalNonFallbackFills > 0
      ? Math.round((validNonFallbackFills / totalNonFallbackFills) * 10000) / 100
      : 100;

  const targets = {
    mathThroughputUnder5ms: mathBench.passed,
    coldAuditP95Under3000ms: coldAuditP95Ms <= 3000,
    coingeckoCallsUnder22: maxCgCalls <= 22,
    jupiterCallsUnder12: maxJupCalls <= 12,
    warmCacheP95Under100msAndZeroCalls: warmCacheP95Ms < 100 && warmUpstreamCalls === 0,
    coalescingSingleBatch: upstreamBatches === 1 && totalCoalCgCalls <= 22,
    citationCompleteness100Pct:
      totalNonFallbackFills > 0 && validNonFallbackFills === totalNonFallbackFills,
  };

  const report = {
    mathBench,
    livePresets: tokenResults,
    aggregates: {
      coldAuditP95Ms,
      maxCgCalls,
      maxJupCalls,
      warmCacheP95Ms,
      warmUpstreamCalls,
      coalescing: {
        token: jupPreset.symbol,
        simultaneousRequests: 10,
        upstreamBatches,
        coalescedHits: 10 - upstreamBatches,
        totalCgCallsAcrossAll10: totalCoalCgCalls,
        durationMs: coalDurationMs,
      },
      citations: {
        validNonFallbackFills,
        totalNonFallbackFills,
        totalFallbackFills,
        completenessPct: citationCompletenessPct,
      },
    },
    targets,
    allPassed: Object.values(targets).every(Boolean),
  };

  console.log(JSON.stringify(report, null, 2));

  if (!report.allPassed) {
    console.error("[bench] One or more benchmark targets failed!");
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("[bench] Fatal error:", err);
  process.exit(1);
});
