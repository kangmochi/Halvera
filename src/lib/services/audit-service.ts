import {
  CoinGeckoClient,
  MAX_AUDIT_COINGECKO_CALLS,
  parseTimestampSec,
  type LiquidityEventsResult,
  type TokenInfoData,
  type TokenPoolData,
  type TopHoldersResult,
} from "../coingecko";
import {
  classifyTopTraders,
  computeAllHorizonDecayCurves,
  LOOKBACK_WINDOW_SEC,
  MAX_BUYS_PER_TRADER,
  MAX_NON_BOT_TRADERS,
  MAX_QUALIFYING_BUYS,
  NO_ENTRIES_30D_LABEL,
  selectQualifyingBuyEvents,
  type ClassifiedTrader,
  type DecayCurveResult,
  type EventReplayInput,
  type OhlcvCandle,
  type QualifyingBuyEvent,
  type RawWalletTrade,
} from "../math/decay";
import { type TokenRiskAssessment } from "../math/guards";
import {
  COINGECKO_ATTRIBUTION_TEXT,
  COINGECKO_ATTRIBUTION_URL,
  findPresetByMint,
  HALVERA_DISCLAIMER,
  normalizeSolanaMint,
  type HoldHorizon,
} from "../presets";
import { fetchMintDecimalsFromRpc } from "../rpc";
import { globalCoalescer, TtlCache } from "../security/coalesce";

export const AUDIT_CACHE_TTL_MS = 60_000;
export const AUDIT_CACHE_SWR_MS = 300_000;

export { COINGECKO_ATTRIBUTION_TEXT, COINGECKO_ATTRIBUTION_URL, HALVERA_DISCLAIMER };

export type AuditAnchorMode = "top_traders_30d" | "pool_whale_flow_24h" | "none";

export interface AuditResponse {
  readonly mint: string;
  readonly horizon: HoldHorizon;
  readonly token: {
    readonly address: string;
    readonly name: string;
    readonly symbol: string;
    readonly decimals: number | null;
    readonly imageUrl: string | null;
    readonly gtScore: number | null;
    readonly gtScoreDetails: TokenInfoData["gtScoreDetails"];
    readonly mintAuthorityActive: boolean | null;
    readonly freezeAuthorityActive: boolean | null;
    readonly mintAuthorityRaw: string | null;
    readonly freezeAuthorityRaw: string | null;
    readonly holderCount: number | null;
  };
  readonly primaryPool: TokenPoolData | null;
  readonly ohlcvBackdrop: readonly OhlcvCandle[];
  readonly anchorMode: AuditAnchorMode;
  readonly anchorModeNote: string | null;
  readonly traderAudit: {
    readonly totalTopTradersScanned: number;
    readonly excludedBotCount: number;
    readonly inactiveTraderCount: number;
    readonly excludedAnomalousCount: number;
    readonly excludedBots: readonly ClassifiedTrader[];
    readonly evaluatedTraders: readonly ClassifiedTrader[];
  };
  readonly risk: TokenRiskAssessment;
  readonly liquidityEvents: LiquidityEventsResult;
  readonly topHolders: TopHoldersResult;
  readonly activeCurve: DecayCurveResult;
  readonly curvesByHorizon: Readonly<Record<HoldHorizon, DecayCurveResult>>;
  readonly attribution: {
    readonly text: typeof COINGECKO_ATTRIBUTION_TEXT;
    readonly url: typeof COINGECKO_ATTRIBUTION_URL;
    readonly disclaimer: typeof HALVERA_DISCLAIMER;
  };
  readonly meta: {
    readonly coingeckoCalls: number;
    readonly cached: boolean;
    readonly coalesced: boolean;
    readonly durationMs: number;
    readonly generatedAt: string;
  };
}

// Module-level TTL cache (keyed by normalized mint — all 3 horizons stored together)
export const auditResponseCache = new TtlCache<AuditResponse>(100);

function selectPoolWhaleFallbackEvents(
  poolTrades: readonly RawWalletTrade[],
  botAddresses: ReadonlySet<string>,
  nowSec: number
): { events: QualifyingBuyEvent[]; excludedAnomalousCount: number } {
  let excludedAnomalousCount = 0;

  // Count frequency per wallet and detect atomic same-block/2s buy+sell MEV sandwiches
  const walletFreq = new Map<string, number>();
  const walletBuyTimes = new Map<string, number[]>();
  const walletSellTimes = new Map<string, number[]>();
  for (const t of poolTrades) {
    walletFreq.set(t.walletAddress, (walletFreq.get(t.walletAddress) ?? 0) + 1);
    if (Number.isFinite(t.blockTimestamp) && t.blockTimestamp > 0) {
      const map = t.kind === "buy" ? walletBuyTimes : t.kind === "sell" ? walletSellTimes : null;
      if (map) {
        const arr = map.get(t.walletAddress) ?? [];
        arr.push(t.blockTimestamp);
        map.set(t.walletAddress, arr);
      }
    }
  }

  const atomicSandwichWallets = new Set<string>();
  for (const [wallet, buys] of walletBuyTimes.entries()) {
    const sells = walletSellTimes.get(wallet);
    if (!sells) continue;
    let isSandwich = false;
    for (const bt of buys) {
      for (const st of sells) {
        if (Math.abs(bt - st) <= 2) {
          isSandwich = true;
          break;
        }
      }
      if (isSandwich) break;
    }
    if (isSandwich) {
      atomicSandwichWallets.add(wallet);
    }
  }

  const minTimestamp = nowSec - LOOKBACK_WINDOW_SEC;
  const cleanBuys: QualifyingBuyEvent[] = [];
  for (const t of poolTrades) {
    if (
      !Number.isFinite(t.blockTimestamp) ||
      t.blockTimestamp < minTimestamp ||
      t.blockTimestamp > nowSec
    ) {
      continue;
    }
    if (t.isAnomalous || !Number.isFinite(t.priceUsd) || t.priceUsd <= 0) {
      excludedAnomalousCount += 1;
      continue;
    }
    if (t.kind !== "buy") continue;
    if (!Number.isFinite(t.volumeUsd) || t.volumeUsd < 250) continue;
    if (!t.txHash || !t.poolAddress) {
      excludedAnomalousCount += 1;
      continue;
    }
    if (botAddresses.has(t.walletAddress)) continue;
    if (atomicSandwichWallets.has(t.walletAddress)) continue;
    if ((walletFreq.get(t.walletAddress) ?? 0) > 10) continue;

    cleanBuys.push({
      eventId: `${t.poolAddress}:${Math.floor(t.blockTimestamp)}:${t.txHash.slice(0, 12)}`,
      walletAddress: t.walletAddress,
      txHash: t.txHash,
      blockTimestamp: Math.floor(t.blockTimestamp),
      poolAddress: t.poolAddress,
      anchorPriceUsd: t.priceUsd,
      volumeUsd: t.volumeUsd,
    });
  }

  // Prefer events at least 4h old (all 3 horizons realized), then >=1h old, then most recent
  const mature4h = cleanBuys
    .filter((e) => e.blockTimestamp <= nowSec - 14_400)
    .sort((a, b) => b.blockTimestamp - a.blockTimestamp);
  const mature1h = cleanBuys
    .filter(
      (e) =>
        e.blockTimestamp > nowSec - 14_400 && e.blockTimestamp <= nowSec - 3_600
    )
    .sort((a, b) => b.blockTimestamp - a.blockTimestamp);
  const recent = cleanBuys
    .filter((e) => e.blockTimestamp > nowSec - 3_600)
    .sort((a, b) => b.blockTimestamp - a.blockTimestamp);

  const ordered = [...mature4h, ...mature1h, ...recent];

  const perWalletCount = new Map<string, number>();
  const seenPoolTs = new Set<string>();
  const selected: QualifyingBuyEvent[] = [];

  for (const evt of ordered) {
    const key = `${evt.poolAddress}:${evt.blockTimestamp}`;
    if (seenPoolTs.has(key)) continue;
    const count = perWalletCount.get(evt.walletAddress) ?? 0;
    if (count >= MAX_BUYS_PER_TRADER) continue;

    seenPoolTs.add(key);
    perWalletCount.set(evt.walletAddress, count + 1);
    selected.push(evt);
    if (selected.length >= MAX_QUALIFYING_BUYS) break;
  }

  return { events: selected, excludedAnomalousCount };
}

function candlesCoverEvent(
  candles: readonly OhlcvCandle[],
  eventTimestampSec: number,
  nowSec: number
): boolean {
  if (candles.length === 0) return false;
  const earliest = candles[0]!.timestamp;
  const latest = candles[candles.length - 1]!.timestamp;
  const neededEnd = Math.min(nowSec, eventTimestampSec + 14_400);
  const buyMinuteStart = Math.floor(eventTimestampSec / 60) * 60;
  return earliest <= buyMinuteStart + 60 && latest >= neededEnd - 180;
}

export interface RunAuditOptions {
  readonly fetchImpl?: typeof fetch;
  readonly bypassCache?: boolean;
  readonly nowSec?: number;
}

export async function runTokenAudit(
  mint: string,
  horizon: HoldHorizon = "1h",
  options: RunAuditOptions = {}
): Promise<AuditResponse> {
  const startedAt = performance.now();
  const normalizedMint = normalizeSolanaMint(mint);
  const cacheKey = `audit:${normalizedMint}`;

  if (!options.bypassCache) {
    const cached = auditResponseCache.get(cacheKey);
    if (cached && !cached.stale) {
      const durationMs = Math.max(0, Math.round((performance.now() - startedAt) * 100) / 100);
      return {
        ...cached.value,
        horizon,
        activeCurve: cached.value.curvesByHorizon[horizon],
        meta: {
          ...cached.value.meta,
          coingeckoCalls: 0,
          cached: true,
          coalesced: false,
          durationMs,
        },
      };
    }
  }

  const { value: freshAudit, coalesced } = await globalCoalescer.run(
    cacheKey,
    async (): Promise<AuditResponse> => {
      const batchStart = performance.now();
      const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
      const from30d = nowSec - LOOKBACK_WINDOW_SEC;
      const preset = findPresetByMint(normalizedMint);

      const cg = new CoinGeckoClient({
        maxCalls: MAX_AUDIT_COINGECKO_CALLS,
        fetchImpl: options.fetchImpl,
      });

      // Phase A: 4 parallel core metadata calls (topHolders does not depend on pools!)
      const [tokenInfo, pools, topTraders, topHolders] = await Promise.all([
        cg.getTokenInfo(normalizedMint),
        cg.getTokenPools(normalizedMint, 1),
        cg.getTopTraders(normalizedMint, 20),
        cg.getTopHolders(normalizedMint),
      ]);

      const primaryPool = pools[0] ?? null;
      const poolTokenSideMap = new Map<string, "base" | "quote">();
      for (const p of pools) {
        const isQuoteSide =
          p.quoteTokenAddress === normalizedMint &&
          p.baseTokenAddress !== normalizedMint;
        poolTokenSideMap.set(p.address, isQuoteSide ? "quote" : "base");
      }

      const decimalsPromise =
        tokenInfo?.decimals !== null && tokenInfo?.decimals !== undefined
          ? Promise.resolve(tokenInfo.decimals)
          : preset?.decimals !== undefined
            ? Promise.resolve(preset.decimals)
            : fetchMintDecimalsFromRpc(normalizedMint, options.fetchImpl);

      // Step 1: MEV/Bot exclusion (>300 buys)
      const classification = classifyTopTraders(topTraders, MAX_NON_BOT_TRADERS);
      const botAddressSet = new Set(classification.excludedBots.map((b) => b.address));

      // Eligible non-bot traders with totalBuyCount > 0 get wallet/trades fetched;
      // traders with totalBuyCount === 0 are labeled "No entries in last 30d" with 0 wasted calls.
      const tradersToQuery = classification.eligibleTraders.filter(
        (t) => t.totalBuyCount > 0
      );

      // Kick off primaryOhlcv and liquidityEvents in background so they overlap with walletTrades.
      // Attach no-op rejection handlers so an early Phase B rejection never triggers Node UnhandledPromiseRejection.
      const primaryOhlcvPromise = primaryPool
        ? cg.getPoolOhlcvMinute(primaryPool.address, {
            limit: 1000,
            token: poolTokenSideMap.get(primaryPool.address) ?? normalizedMint,
          })
        : Promise.resolve([] as readonly OhlcvCandle[]);
      const liquidityEventsPromise = primaryPool
        ? cg.getPoolLiquidityEvents(primaryPool.address, nowSec)
        : Promise.resolve<LiquidityEventsResult>({
            supported: false,
            events: [],
            totalRemovedUsd: 0,
            totalAddedUsd: 0,
            recentRemovedUsd: 0,
            recentAddedUsd: 0,
            truncated: false,
            note: "No primary liquidity pool found for this mint.",
          });
      void primaryOhlcvPromise.catch(() => {});
      void liquidityEventsPromise.catch(() => {});
      void decimalsPromise.catch(() => {});

      // Phase B: Await ONLY walletTrades (<=5 parallel calls) before selecting anchor events
      const walletTradeEntries = await Promise.all(
        tradersToQuery.map(async (trader) => {
          const trades = await cg.getWalletTrades(
            trader.address,
            normalizedMint,
            from30d,
            nowSec,
            100
          );
          return [trader.address, trades] as const;
        })
      );

      const tradesByWallet = new Map<string, readonly RawWalletTrade[]>(walletTradeEntries);
      const primarySelection = selectQualifyingBuyEvents(
        classification.eligibleTraders,
        tradesByWallet,
        nowSec
      );

      let selectedEvents: readonly QualifyingBuyEvent[] = primarySelection.events;
      let anchorMode: AuditAnchorMode =
        selectedEvents.length > 0 ? "top_traders_30d" : "none";
      let anchorModeNote: string | null = null;
      let excludedAnomalousCount = primarySelection.excludedAnomalousCount;

      // Secondary anchor fallback lazily ONLY when all top-20 non-bot traders have 0 buys in 30d
      if (selectedEvents.length === 0 && primaryPool && cg.callsRemaining >= 2) {
        const poolLargeTrades = await cg.getPoolRecentLargeTrades(
          primaryPool.address,
          normalizedMint,
          250
        );
        const fallbackSel = selectPoolWhaleFallbackEvents(
          poolLargeTrades,
          botAddressSet,
          nowSec
        );
        excludedAnomalousCount += fallbackSel.excludedAnomalousCount;

        if (fallbackSel.events.length > 0) {
          selectedEvents = fallbackSel.events;
          anchorMode = "pool_whale_flow_24h";
          anchorModeNote = `All evaluated top non-bot traders had "${NO_ENTRIES_30D_LABEL}"; replaying ${selectedEvents.length} verified non-bot whale buys (>= $250) on ${primaryPool.name}.`;
        }
      }

      // Phase C: Parallel tick-level trades/range (<=6) overlapped with background primaryOhlcv & liquidityEvents
      const rangeBudgetEvents = selectedEvents.slice(
        0,
        Math.min(selectedEvents.length, cg.callsRemaining)
      );

      const [rangeResults, primaryOhlcv, liquidityEvents, decimals] =
        await Promise.all([
          Promise.all(
            rangeBudgetEvents.map(async (evt) => {
              const range = await cg.getPoolTradesRange(
                evt.poolAddress,
                normalizedMint,
                evt.blockTimestamp,
                evt.blockTimestamp + 75,
                300
              );
              return { evt, range };
            })
          ),
          primaryOhlcvPromise,
          liquidityEventsPromise,
          decimalsPromise,
        ]);

      // Deduplicate targeted OHLCV windows by (poolAddress, 12-hour bucket) with limit=1000
      // (720m bucket + 250m forward = 970m <= 1000m) while respecting the <=22 call cap.
      const TARGETED_BUCKET_SEC = 43_200;
      const targetedOhlcvKeys = new Map<
        string,
        { poolAddress: string; beforeTimestamp: number }
      >();
      for (const { evt } of rangeResults) {
        const coveredByPrimary =
          primaryPool !== null &&
          evt.poolAddress === primaryPool.address &&
          candlesCoverEvent(primaryOhlcv, evt.blockTimestamp, nowSec);
        if (coveredByPrimary) continue;

        const bucketKey = `${evt.poolAddress}:${Math.floor(evt.blockTimestamp / TARGETED_BUCKET_SEC)}`;
        const existing = targetedOhlcvKeys.get(bucketKey);
        const beforeTs = evt.blockTimestamp + 15_000;
        if (!existing || beforeTs > existing.beforeTimestamp) {
          targetedOhlcvKeys.set(bucketKey, {
            poolAddress: evt.poolAddress,
            beforeTimestamp: beforeTs,
          });
        }
      }

      const targetedEntries = Array.from(targetedOhlcvKeys.entries()).slice(
        0,
        cg.callsRemaining
      );
      const targetedOhlcvMap = new Map<string, readonly OhlcvCandle[]>();

      if (targetedEntries.length > 0) {
        const fetchedOhlcv = await Promise.all(
          targetedEntries.map(async ([bucketKey, spec]) => {
            const candles = await cg.getPoolOhlcvMinute(spec.poolAddress, {
              beforeTimestamp: spec.beforeTimestamp,
              limit: 1000,
              token: poolTokenSideMap.get(spec.poolAddress) ?? normalizedMint,
            });
            return [bucketKey, candles] as const;
          })
        );
        for (const [k, v] of fetchedOhlcv) {
          targetedOhlcvMap.set(k, v);
        }
      }

      const replayInputs: EventReplayInput[] = rangeResults.map(({ evt, range }) => {
        const coveredByPrimary =
          primaryPool !== null &&
          evt.poolAddress === primaryPool.address &&
          candlesCoverEvent(primaryOhlcv, evt.blockTimestamp, nowSec);
        const bucketKey = `${evt.poolAddress}:${Math.floor(evt.blockTimestamp / TARGETED_BUCKET_SEC)}`;
        const targeted = targetedOhlcvMap.get(bucketKey);
        const ohlcvCandles = coveredByPrimary
          ? primaryOhlcv
          : targeted && targeted.length > 0
            ? targeted
            : [];
        return {
          event: evt,
          rangeTrades: range.trades,
          rangeTruncated: range.truncated,
          ohlcvCandles,
        };
      });

      const curvesByHorizon = computeAllHorizonDecayCurves(replayInputs, nowSec);

      const top10HolderPct =
        topHolders.top10Percentage ?? tokenInfo?.infoTop10HolderPct ?? null;
      const reserveUsd = primaryPool?.reserveInUsd ?? null;
      const netRemovedUsd =
        liquidityEvents.recentRemovedUsd !== undefined &&
        liquidityEvents.recentAddedUsd !== undefined
          ? Math.max(0, liquidityEvents.recentRemovedUsd - liquidityEvents.recentAddedUsd)
          : Math.max(
              0,
              liquidityEvents.totalRemovedUsd - (liquidityEvents.totalAddedUsd ?? 0)
            );
      const lpDrainPct =
        liquidityEvents.supported &&
        !liquidityEvents.truncated &&
        reserveUsd !== null &&
        reserveUsd >= 0 &&
        netRemovedUsd > 0
          ? reserveUsd === 0
            ? 100
            : (netRemovedUsd / (reserveUsd + netRemovedUsd)) * 100
          : null;

      const topHoldersUpdatedSec = parseTimestampSec(topHolders.lastUpdatedAt);
      const staleData =
        topHoldersUpdatedSec !== null && nowSec - topHoldersUpdatedSec > 86_400;

      const risk: TokenRiskAssessment = {
        mintAuthorityActive: tokenInfo?.mintAuthorityActive ?? null,
        freezeAuthorityActive: tokenInfo?.freezeAuthorityActive ?? null,
        recentLpDrainDetected: lpDrainPct !== null && lpDrainPct >= 25,
        lpDrainPct,
        top10HolderPct,
        gtScore: tokenInfo?.gtScore ?? null,
        staleData,
      };

      const durationMs = Math.max(
        0,
        Math.round((performance.now() - batchStart) * 100) / 100
      );

      const payload: AuditResponse = {
        mint: normalizedMint,
        horizon,
        token: {
          address: normalizedMint,
          name: tokenInfo?.name ?? preset?.name ?? normalizedMint.slice(0, 8),
          symbol: tokenInfo?.symbol ?? preset?.symbol ?? "TOKEN",
          decimals,
          imageUrl: tokenInfo?.imageUrl ?? null,
          gtScore: tokenInfo?.gtScore ?? null,
          gtScoreDetails: tokenInfo?.gtScoreDetails ?? null,
          mintAuthorityActive: tokenInfo?.mintAuthorityActive ?? null,
          freezeAuthorityActive: tokenInfo?.freezeAuthorityActive ?? null,
          mintAuthorityRaw: tokenInfo?.mintAuthorityRaw ?? null,
          freezeAuthorityRaw: tokenInfo?.freezeAuthorityRaw ?? null,
          holderCount: tokenInfo?.holderCount ?? null,
        },
        primaryPool,
        ohlcvBackdrop: primaryOhlcv.slice(-240), // Latest 4h of 1m bars for lightweight UI rendering
        anchorMode,
        anchorModeNote,
        traderAudit: {
          totalTopTradersScanned: topTraders.length,
          excludedBotCount: classification.excludedBotCount,
          inactiveTraderCount: primarySelection.inactiveTraderCount,
          excludedAnomalousCount,
          excludedBots: classification.excludedBots,
          evaluatedTraders: primarySelection.traderStatuses,
        },
        risk,
        liquidityEvents,
        topHolders,
        activeCurve: curvesByHorizon[horizon],
        curvesByHorizon,
        attribution: {
          text: COINGECKO_ATTRIBUTION_TEXT,
          url: COINGECKO_ATTRIBUTION_URL,
          disclaimer: HALVERA_DISCLAIMER,
        },
        meta: {
          coingeckoCalls: cg.callsUsed,
          cached: false,
          coalesced: false,
          durationMs,
          generatedAt: new Date().toISOString(),
        },
      };

      auditResponseCache.set(
        cacheKey,
        payload,
        AUDIT_CACHE_TTL_MS,
        AUDIT_CACHE_SWR_MS
      );

      return payload;
    }
  );

  return {
    ...freshAudit,
    horizon,
    activeCurve: freshAudit.curvesByHorizon[horizon],
    meta: {
      ...freshAudit.meta,
      coalesced,
      coingeckoCalls: coalesced ? 0 : freshAudit.meta.coingeckoCalls,
    },
  };
}
