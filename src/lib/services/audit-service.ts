import {
  CoinGeckoClient,
  MAX_AUDIT_COINGECKO_CALLS,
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
  findPresetByMint,
  normalizeSolanaMint,
  type HoldHorizon,
} from "../presets";
import { fetchMintDecimalsFromRpc } from "../rpc";
import { globalCoalescer, TtlCache } from "../security/coalesce";

export const AUDIT_CACHE_TTL_MS = 60_000;
export const AUDIT_CACHE_SWR_MS = 300_000;

export const COINGECKO_ATTRIBUTION_TEXT = "Data by Coingecko API" as const;
export const COINGECKO_ATTRIBUTION_URL = "https://www.coingecko.com/en/api" as const;
export const HALVERA_DISCLAIMER =
  "Data by Coingecko API. Alpha-decay curves, MEV/bot exclusions, max profitable size (S_max), and Edge Gate states are deterministic computations by Halvera on CoinGecko API & Jupiter data — not CoinGecko API fields or financial advice." as const;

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
    readonly mintAuthorityActive: boolean;
    readonly freezeAuthorityActive: boolean;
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

  // Count frequency per wallet in this slice to exclude high-frequency pool bots
  const walletFreq = new Map<string, number>();
  for (const t of poolTrades) {
    walletFreq.set(t.walletAddress, (walletFreq.get(t.walletAddress) ?? 0) + 1);
  }

  const cleanBuys: QualifyingBuyEvent[] = [];
  for (const t of poolTrades) {
    if (t.isAnomalous || !Number.isFinite(t.priceUsd) || t.priceUsd <= 0) {
      excludedAnomalousCount += 1;
      continue;
    }
    if (t.kind !== "buy") continue;
    if (t.volumeUsd < 250) continue;
    if (botAddresses.has(t.walletAddress)) continue;
    if ((walletFreq.get(t.walletAddress) ?? 0) > 10) continue;

    cleanBuys.push({
      eventId: `${t.poolAddress}:${t.blockTimestamp}:${t.txHash.slice(0, 12)}`,
      walletAddress: t.walletAddress,
      txHash: t.txHash,
      blockTimestamp: t.blockTimestamp,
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
  return earliest <= eventTimestampSec + 120 && latest >= neededEnd - 180;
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

      // Kick off primaryOhlcv, liquidityEvents, and pool large-trade fallback in background
      // immediately so they overlap with walletTrades (saves an entire round-trip while staying <=22 calls).
      const primaryOhlcvPromise = primaryPool
        ? cg.getPoolOhlcvMinute(primaryPool.address, { limit: 1000 })
        : Promise.resolve([] as readonly OhlcvCandle[]);
      const liquidityEventsPromise = primaryPool
        ? cg.getPoolLiquidityEvents(primaryPool.address)
        : Promise.resolve<LiquidityEventsResult>({
            supported: false,
            events: [],
            totalRemovedUsd: 0,
            note: "No primary liquidity pool found for this mint.",
          });
      const poolFallbackTradesPromise =
        primaryPool && cg.callsRemaining >= 10
          ? cg.getPoolRecentLargeTrades(primaryPool.address, normalizedMint, 250)
          : Promise.resolve([] as readonly RawWalletTrade[]);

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

      // Secondary anchor fallback ONLY when all top-20 non-bot traders have 0 buys in 30d
      if (selectedEvents.length === 0 && primaryPool) {
        const poolLargeTrades = await poolFallbackTradesPromise;
        const fallbackSel = selectPoolWhaleFallbackEvents(
          poolLargeTrades,
          botAddressSet,
          nowSec
        );
        excludedAnomalousCount += fallbackSel.excludedAnomalousCount;

        if (fallbackSel.events.length > 0) {
          selectedEvents = fallbackSel.events;
          anchorMode = "pool_whale_flow_24h";
          anchorModeNote = `All non-bot top-20 traders had "${NO_ENTRIES_30D_LABEL}"; replaying ${selectedEvents.length} verified non-bot whale buys (>= $250) on ${primaryPool.name}.`;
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

      // Deduplicate targeted OHLCV windows by (poolAddress, 3-hour bucket) while respecting <=22 call cap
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

        const bucketKey = `${evt.poolAddress}:${Math.floor(evt.blockTimestamp / 10_800)}`;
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
              limit: 260,
            });
            return [bucketKey, candles] as const;
          })
        );
        for (const [k, v] of fetchedOhlcv) {
          targetedOhlcvMap.set(k, v);
        }
      }

      const replayInputs: EventReplayInput[] = rangeResults.map(({ evt, range }) => {
        const bucketKey = `${evt.poolAddress}:${Math.floor(evt.blockTimestamp / 10_800)}`;
        const targeted = targetedOhlcvMap.get(bucketKey);
        const ohlcvCandles =
          targeted && targeted.length > 0 ? targeted : primaryOhlcv;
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
      const lpDrainPct =
        liquidityEvents.supported &&
        reserveUsd !== null &&
        reserveUsd > 0 &&
        liquidityEvents.totalRemovedUsd > 0
          ? (liquidityEvents.totalRemovedUsd /
              (reserveUsd + liquidityEvents.totalRemovedUsd)) *
            100
          : null;

      const risk: TokenRiskAssessment = {
        mintAuthorityActive: tokenInfo?.mintAuthorityActive ?? false,
        freezeAuthorityActive: tokenInfo?.freezeAuthorityActive ?? false,
        recentLpDrainDetected: lpDrainPct !== null && lpDrainPct >= 25,
        lpDrainPct,
        top10HolderPct,
        gtScore: tokenInfo?.gtScore ?? null,
        staleData: false,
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
          mintAuthorityActive: tokenInfo?.mintAuthorityActive ?? false,
          freezeAuthorityActive: tokenInfo?.freezeAuthorityActive ?? false,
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
